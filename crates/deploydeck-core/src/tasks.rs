use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::error::{CoreError, CoreResult};
use crate::models::{HistoryEntry, TaskSummary};
use crate::ssh::LogCallback;
use crate::store::Store;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TaskEvent {
    Progress { task: TaskSummary },
    Log { line: String },
    Done {
        status: String,
        error: Option<String>,
        task: TaskSummary,
    },
}

struct TaskEntry {
    summary: TaskSummary,
    logs: Vec<String>,
    tx: broadcast::Sender<TaskEvent>,
    cancel: CancellationToken,
}

pub struct TaskHandle {
    id: String,
    manager: Arc<TaskManager>,
    pub cancel: CancellationToken,
}

impl TaskHandle {
    pub fn log_callback(&self) -> LogCallback {
        let id = self.id.clone();
        let mgr = self.manager.clone();
        Arc::new(move |line: &str| {
            mgr.append_log(&id, line);
        })
    }

    pub fn progress_callback(&self) -> crate::nativehost::ProgressCallback {
        let id = self.id.clone();
        let mgr = self.manager.clone();
        Arc::new(move |stage: &str, current: &str, completed: usize, total: usize| {
            mgr.update_progress(&id, stage, current, completed, total);
        })
    }
}

pub struct LaunchMeta {
    pub title: String,
    pub action: String,
    pub workspace_id: String,
    pub env_id: String,
    pub server_id: String,
    pub server_name: String,
    pub service_ids: Vec<String>,
    pub version: String,
}

pub struct TaskManager {
    store: Arc<Store>,
    tasks: Mutex<HashMap<String, TaskEntry>>,
    order: Mutex<Vec<String>>,
}

impl TaskManager {
    pub fn new(store: Arc<Store>) -> Arc<Self> {
        Arc::new(Self {
            store,
            tasks: Mutex::new(HashMap::new()),
            order: Mutex::new(Vec::new()),
        })
    }

    fn ops_conflict(
        a_action: &str,
        a_server: &str,
        a_services: &[String],
        b_action: &str,
        b_server: &str,
        b_services: &[String],
    ) -> bool {
        if a_server != b_server {
            return false;
        }
        if a_server == "local" {
            let set_a: HashSet<&str> = a_services.iter().map(String::as_str).collect();
            return b_services.iter().any(|s| set_a.contains(s.as_str()));
        }
        let whole_host = |act: &str, svcs: &[String]| {
            matches!(act, "init" | "workflow" | "nginx-reload")
                || svcs.is_empty()
                || svcs.iter().any(|s| s == "all")
        };
        if whole_host(a_action, a_services) || whole_host(b_action, b_services) {
            return true;
        }
        let set_a: HashSet<&str> = a_services.iter().map(String::as_str).collect();
        b_services.iter().any(|s| set_a.contains(s.as_str()))
    }

    pub fn launch<F, Fut>(
        self: &Arc<Self>,
        meta: LaunchMeta,
        job: F,
    ) -> CoreResult<TaskSummary>
    where
        F: FnOnce(TaskHandle) -> Fut + Send + 'static,
        Fut: Future<Output = CoreResult<()>> + Send + 'static,
    {
        let mut tasks = self.tasks.lock().unwrap();
        for existing in tasks.values() {
            if existing.summary.status == "running"
                && Self::ops_conflict(
                    &existing.summary.action,
                    &existing.summary.server_id,
                    &existing.summary.service_ids,
                    &meta.action,
                    &meta.server_id,
                    &meta.service_ids,
                )
            {
                return Err(CoreError::Conflict {
                    message: format!(
                        "目标服务器已有冲突任务正在执行：{}（请等待完成后重试）",
                        existing.summary.title
                    ),
                    running_task: Box::new(existing.summary.clone()),
                });
            }
        }

        let id = format!("task-{}", &Uuid::new_v4().simple().to_string()[..10]);
        let started_at = Utc::now();
        let summary = TaskSummary {
            id: id.clone(),
            title: meta.title.clone(),
            action: meta.action.clone(),
            workspace_id: meta.workspace_id.clone(),
            env_id: meta.env_id.clone(),
            server_id: meta.server_id.clone(),
            service_ids: meta.service_ids.clone(),
            version: meta.version.clone(),
            status: "running".into(),
            stage: "准备执行".into(),
            current_service: String::new(),
            completed: 0,
            total: meta.service_ids.len().max(1),
            percent: 0,
            error: None,
            started_at,
            finished_at: None,
            log_count: 0,
        };

        let (tx, _) = broadcast::channel(512);
        let cancel = CancellationToken::new();
        tasks.insert(
            id.clone(),
            TaskEntry {
                summary: summary.clone(),
                logs: Vec::with_capacity(128),
                tx,
                cancel: cancel.clone(),
            },
        );
        drop(tasks);

        {
            let mut ord = self.order.lock().unwrap();
            ord.push(id.clone());
            if ord.len() > 200 {
                let remove_id = ord.remove(0);
                let mut t = self.tasks.lock().unwrap();
                if t.get(&remove_id).map(|e| e.summary.status.as_str()) != Some("running") {
                    t.remove(&remove_id);
                }
            }
        }

        let mgr = self.clone();
        let handle = TaskHandle {
            id: id.clone(),
            manager: mgr.clone(),
            cancel: cancel.clone(),
        };

        tokio::spawn(async move {
            let res = job(handle).await;
            let finished_at = Utc::now();
            let (status, err_msg) = match res {
                Ok(()) => ("success".to_string(), None),
                Err(e) => {
                    if cancel.is_cancelled() {
                        ("cancelled".to_string(), Some("任务已被用户取消".into()))
                    } else {
                        ("failed".to_string(), Some(e.to_string()))
                    }
                }
            };

            let final_summary = {
                let mut map = mgr.tasks.lock().unwrap();
                if let Some(entry) = map.get_mut(&id) {
                    entry.summary.status = status.clone();
                    entry.summary.error = err_msg.clone();
                    entry.summary.finished_at = Some(finished_at);
                    if status == "success" {
                        entry.summary.stage = "执行完成".into();
                        entry.summary.percent = 100;
                        entry.summary.completed = entry.summary.total;
                    } else {
                        entry.summary.stage = if status == "cancelled" {
                            "已取消".into()
                        } else {
                            "执行失败".into()
                        };
                    }
                    if let Some(ref em) = err_msg {
                        let line = format!("[ERROR] {em}");
                        entry.logs.push(line.clone());
                        entry.summary.log_count = entry.logs.len();
                        let _ = entry.tx.send(TaskEvent::Log { line });
                    }
                    let snap = entry.summary.clone();
                    let _ = entry.tx.send(TaskEvent::Done {
                        status: status.clone(),
                        error: err_msg.clone(),
                        task: snap.clone(),
                    });
                    Some(snap)
                } else {
                    None
                }
            };

            if let Some(snap) = final_summary {
                let _ = mgr.store.append_history(HistoryEntry {
                    id: String::new(),
                    task_id: snap.id,
                    workspace_id: meta.workspace_id,
                    env_id: meta.env_id,
                    server_id: meta.server_id,
                    server_name: meta.server_name,
                    action: meta.action,
                    title: meta.title,
                    service_ids: meta.service_ids,
                    version: meta.version,
                    status,
                    error: err_msg,
                    started_at,
                    finished_at,
                    duration_ms: (finished_at - started_at).num_milliseconds(),
                });
            }
        });

        Ok(summary)
    }

    pub fn append_log(&self, task_id: &str, line: &str) {
        let mut map = self.tasks.lock().unwrap();
        if let Some(entry) = map.get_mut(task_id) {
            let text = line.to_string();
            entry.logs.push(text.clone());
            if entry.logs.len() > 10_000 {
                entry.logs.drain(..2_000);
            }
            entry.summary.log_count = entry.logs.len();
            let _ = entry.tx.send(TaskEvent::Log { line: text });
        }
    }

    pub fn update_progress(
        &self,
        task_id: &str,
        stage: &str,
        current: &str,
        completed: usize,
        total: usize,
    ) {
        let mut map = self.tasks.lock().unwrap();
        if let Some(entry) = map.get_mut(task_id) {
            entry.summary.stage = stage.to_string();
            entry.summary.current_service = current.to_string();
            entry.summary.completed = completed;
            entry.summary.total = total.max(1);
            entry.summary.percent = ((completed * 100) / total.max(1)).min(100);
            let _ = entry.tx.send(TaskEvent::Progress {
                task: entry.summary.clone(),
            });
        }
    }

    pub fn cancel_task(&self, task_id: &str) -> CoreResult<TaskSummary> {
        let map = self.tasks.lock().unwrap();
        let entry = map
            .get(task_id)
            .ok_or_else(|| CoreError::NotFound(format!("任务不存在: {task_id}")))?;
        entry.cancel.cancel();
        Ok(entry.summary.clone())
    }

    pub fn list_recent(&self, limit: usize) -> Vec<TaskSummary> {
        let ord = self.order.lock().unwrap();
        let map = self.tasks.lock().unwrap();
        let max = if limit == 0 { 40 } else { limit };
        let mut out = Vec::new();
        for id in ord.iter().rev() {
            if let Some(entry) = map.get(id) {
                out.push(entry.summary.clone());
                if out.len() >= max {
                    break;
                }
            }
        }
        out
    }

    pub fn get_snapshot(&self, task_id: &str) -> CoreResult<(TaskSummary, Vec<String>)> {
        let map = self.tasks.lock().unwrap();
        let entry = map
            .get(task_id)
            .ok_or_else(|| CoreError::NotFound(format!("任务不存在: {task_id}")))?;
        Ok((entry.summary.clone(), entry.logs.clone()))
    }

    pub fn subscribe(
        &self,
        task_id: &str,
    ) -> CoreResult<(TaskSummary, Vec<String>, broadcast::Receiver<TaskEvent>)> {
        let map = self.tasks.lock().unwrap();
        let entry = map
            .get(task_id)
            .ok_or_else(|| CoreError::NotFound(format!("任务不存在: {task_id}")))?;
        Ok((
            entry.summary.clone(),
            entry.logs.clone(),
            entry.tx.subscribe(),
        ))
    }
}
