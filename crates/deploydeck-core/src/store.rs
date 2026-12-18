use chrono::Utc;
use regex::Regex;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use uuid::Uuid;

use crate::error::{CoreError, CoreResult};
use crate::models::{
    AppSettings, BackupBundle, CommandSnippet, Environment, HistoryEntry, RemoteApiSettings,
    Server, Service, StateSnapshot, Workflow, WorkflowStep, Workspace,
};
use crate::templates;
use crate::vault::{generate_token, Vault};

static VALID_ID_RE: OnceLock<Regex> = OnceLock::new();

pub fn validate_identifier(val: &str, label: &str) -> CoreResult<()> {
    let re = VALID_ID_RE.get_or_init(|| Regex::new(r"^[a-zA-Z0-9][a-zA-Z0-9._-]*$").unwrap());
    let trimmed = val.trim();
    if trimmed.is_empty() || !re.is_match(trimmed) {
        return Err(CoreError::BadRequest(format!(
            "{label} 非法（仅允许字母、数字、点、下划线、短横线且不能以符号开头）: {val:?}"
        )));
    }
    Ok(())
}

pub fn expand_home(path: &str) -> PathBuf {
    let trimmed = path.trim();
    if trimmed == "~" {
        if let Some(h) = dirs::home_dir() {
            return h;
        }
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(h) = dirs::home_dir() {
            return h.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

pub fn default_data_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("DEPLOYDECK_DATA_DIR") {
        let t = custom.trim();
        if !t.is_empty() {
            return expand_home(t);
        }
    }
    if let Some(home) = dirs::home_dir() {
        return home.join(".deploydeck");
    }
    PathBuf::from(".deploydeck")
}

struct Inner {
    state: StateSnapshot,
    settings: AppSettings,
    history: Vec<HistoryEntry>,
}

pub struct Store {
    data_dir: PathBuf,
    vault: Vault,
    inner: RwLock<Inner>,
}

impl Store {
    pub fn open(data_dir: Option<PathBuf>) -> CoreResult<Self> {
        let dir = data_dir.unwrap_or_else(default_data_dir);
        fs::create_dir_all(&dir)?;
        let vault = Vault::open(&dir)?;

        let mut state = read_json_or_default::<StateSnapshot>(&dir.join("state.json"))?;
        let mut seeded_now = false;
        if !state.snippets_seeded && state.snippets.is_empty() {
            state.snippets = default_command_snippets();
            state.snippets_seeded = true;
            seeded_now = true;
        }
        let settings = load_or_init_settings(&dir)?;
        let history = read_json_or_default::<Vec<HistoryEntry>>(&dir.join("history.json"))?;

        let pkg_dir = expand_home(&settings.packages_dir);
        fs::create_dir_all(&pkg_dir)?;

        let store = Self {
            data_dir: dir,
            vault,
            inner: RwLock::new(Inner {
                state,
                settings,
                history,
            }),
        };
        store.ensure_initial_files(seeded_now)?;
        Ok(store)
    }

    fn ensure_initial_files(&self, force_state_write: bool) -> CoreResult<()> {
        let guard = self.inner.read().unwrap();
        let state_path = self.data_dir.join("state.json");
        if force_state_write || !state_path.exists() {
            write_json_atomic(&state_path, &guard.state)?;
        }
        let settings_path = self.data_dir.join("settings.json");
        if !settings_path.exists() {
            write_json_atomic(&settings_path, &guard.settings)?;
        }
        Ok(())
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn packages_dir(&self) -> PathBuf {
        let guard = self.inner.read().unwrap();
        let raw = guard.settings.packages_dir.trim();
        if raw.is_empty() {
            self.data_dir.join("packages")
        } else {
            expand_home(raw)
        }
    }

    // ---------- Settings ----------

    pub fn get_settings(&self) -> AppSettings {
        self.inner.read().unwrap().settings.clone()
    }

    pub fn update_settings(&self, mut next: AppSettings) -> CoreResult<AppSettings> {
        let mut guard = self.inner.write().unwrap();
        if next.theme.is_empty() {
            next.theme = guard.settings.theme.clone();
        }
        if next.language.is_empty() {
            next.language = guard.settings.language.clone();
        }
        if next.data_dir.is_empty() {
            next.data_dir = self.data_dir.to_string_lossy().to_string();
        }
        if next.packages_dir.is_empty() {
            next.packages_dir = self.data_dir.join("packages").to_string_lossy().to_string();
        }
        if next.default_keep_local_packages == 0 {
            next.default_keep_local_packages = 2;
        }
        if next.default_keep_remote_releases == 0 {
            next.default_keep_remote_releases = 3;
        }
        if next.ssh_timeout_sec < 3 {
            next.ssh_timeout_sec = 15;
        }
        if next.ssh_keepalive_sec < 5 {
            next.ssh_keepalive_sec = 30;
        }
        if next.external_terminal.is_empty() {
            next.external_terminal = "auto".into();
        }
        if next.update_channel.is_empty() {
            next.update_channel = "stable".into();
        }
        if next.remote_api.bind_host.is_empty() {
            next.remote_api.bind_host = "127.0.0.1".into();
        }
        if next.remote_api.port < 1024 {
            next.remote_api.port = 19820;
        }
        if next.remote_api.token.is_empty() {
            next.remote_api.token = guard.settings.remote_api.token.clone();
        }
        if next.remote_api.device_name.is_empty() {
            next.remote_api.device_name = guard.settings.remote_api.device_name.clone();
        }

        fs::create_dir_all(expand_home(&next.packages_dir))?;
        guard.settings = next.clone();
        write_json_atomic(&self.data_dir.join("settings.json"), &guard.settings)?;
        Ok(next)
    }

    pub fn rotate_remote_token(&self) -> CoreResult<String> {
        let mut guard = self.inner.write().unwrap();
        let token = generate_token(24);
        guard.settings.remote_api.token = token.clone();
        write_json_atomic(&self.data_dir.join("settings.json"), &guard.settings)?;
        Ok(token)
    }

    // ---------- Workspaces ----------

    pub fn list_workspaces(&self) -> Vec<Workspace> {
        self.inner.read().unwrap().state.workspaces.clone()
    }

    pub fn get_workspace(&self, id: &str) -> Option<Workspace> {
        self.inner
            .read()
            .unwrap()
            .state
            .workspaces
            .iter()
            .find(|w| w.id == id)
            .cloned()
    }

    pub fn save_workspace(&self, mut input: Workspace) -> CoreResult<Workspace> {
        if input.name.trim().is_empty() {
            return Err(CoreError::BadRequest("工作空间名称不能为空".into()));
        }
        if input.id.trim().is_empty() {
            input.id = format!("ws-{}", &Uuid::new_v4().simple().to_string()[..8]);
        } else {
            validate_identifier(&input.id, "工作空间 ID")?;
        }
        let now = Utc::now();
        input.updated_at = now;

        let mut guard = self.inner.write().unwrap();
        if let Some(existing) = guard
            .state
            .workspaces
            .iter_mut()
            .find(|w| w.id == input.id)
        {
            input.created_at = existing.created_at;
            *existing = input.clone();
        } else {
            input.created_at = now;
            guard.state.workspaces.push(input.clone());
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(input)
    }

    pub fn delete_workspace(&self, id: &str) -> CoreResult<()> {
        let mut guard = self.inner.write().unwrap();
        let before = guard.state.workspaces.len();
        guard.state.workspaces.retain(|w| w.id != id);
        if guard.state.workspaces.len() == before {
            return Err(CoreError::NotFound(format!("未找到工作空间: {id}")));
        }
        guard.state.environments.retain(|e| e.workspace_id != id);
        guard.state.services.retain(|s| s.workspace_id != id);
        guard.state.workflows.retain(|wf| wf.workspace_id != id);
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(())
    }

    /// 一键导入 ProKeeper Platform 官方工作空间（12 个模块 + 测试/生产隔离环境 + 默认流程）
    pub fn import_prokeeper_preset(
        &self,
        repo_root: &str,
        workspace_name: Option<&str>,
    ) -> CoreResult<Workspace> {
        let services = templates::prokeeper_services()?;
        let wf_templates = templates::workflow_templates().unwrap_or_default();
        let now = Utc::now();

        let mut guard = self.inner.write().unwrap();
        let name = workspace_name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("ProKeeper Platform")
            .to_string();

        let mut ws_id = "prokeeper-platform".to_string();
        if guard.state.workspaces.iter().any(|w| w.id == ws_id) {
            ws_id = format!("prokeeper-{}", &Uuid::new_v4().simple().to_string()[..6]);
        }

        let ws = Workspace {
            id: ws_id.clone(),
            name,
            description: "ProKeeper 智能仓库产品工作空间（含 6 前端微应用 + 6 后端微服务、测试/生产强隔离与离线交付）".into(),
            repo_root: repo_root.trim().to_string(),
            preset: Some("prokeeper-platform".into()),
            created_at: now,
            updated_at: now,
        };
        guard.state.workspaces.push(ws.clone());

        let mut test_vars = HashMap::new();
        test_vars.insert("KEEP_RELEASES".into(), "3".into());
        let test_env = Environment {
            id: format!("{ws_id}-test"),
            workspace_id: ws_id.clone(),
            name: "测试环境".into(),
            code: "test".into(),
            env_type: "test".into(),
            color: "#10b981".into(),
            protected: false,
            require_confirm: false,
            deploy_root: "/opt/prokeeper".into(),
            gateway_port: 80,
            run_user: "root".into(),
            server_ids: vec![],
            variables: test_vars,
            notes: "日常联调与提测环境".into(),
            created_at: now,
            updated_at: now,
        };

        let mut prod_vars = HashMap::new();
        prod_vars.insert("KEEP_RELEASES".into(), "5".into());
        let prod_env = Environment {
            id: format!("{ws_id}-prod"),
            workspace_id: ws_id.clone(),
            name: "生产环境".into(),
            code: "prod".into(),
            env_type: "prod".into(),
            color: "#ef4444".into(),
            protected: true,
            require_confirm: true,
            deploy_root: "/opt/prokeeper".into(),
            gateway_port: 80,
            run_user: "root".into(),
            server_ids: vec![],
            variables: prod_vars,
            notes: "受保护生产环境，发布与回滚均需二次确认".into(),
            created_at: now,
            updated_at: now,
        };
        guard.state.environments.push(test_env);
        guard.state.environments.push(prod_env);

        let mut default_ids = Vec::new();
        for mut svc in services {
            svc.workspace_id = ws_id.clone();
            if !svc.optional {
                default_ids.push(svc.id.clone());
            }
            guard.state.services.push(svc);
        }

        if let Some(mut wf) = wf_templates.into_iter().next() {
            wf.id = format!("{ws_id}-native-release");
            wf.workspace_id = ws_id.clone();
            wf.name = "ProKeeper 默认全量发布流程".into();
            wf.created_at = now;
            wf.updated_at = now;
            for step in &mut wf.steps {
                if step.step_type == "native_host_deploy" {
                    if let Some(obj) = step.config.as_object_mut() {
                        obj.insert("service_ids".into(), serde_json::json!(default_ids));
                    }
                }
            }
            guard.state.workflows.push(wf);
        }

        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(ws)
    }

    /// 按通用案例模板一键创建发布空间（blank / frontend-static / java-spring / docker-compose / prokeeper）
    pub fn create_workspace_from_template(
        &self,
        template_id: &str,
        name: Option<&str>,
        repo_root: &str,
    ) -> CoreResult<Workspace> {
        if template_id == "prokeeper" || template_id == "prokeeper-platform" {
            return self.import_prokeeper_preset(repo_root, name);
        }

        let mk = |id: &str, name: &str, step_type: &str, timeout_sec: u64, config: serde_json::Value| {
            WorkflowStep {
                id: id.into(),
                name: name.into(),
                step_type: step_type.into(),
                enabled: true,
                timeout_sec,
                continue_on_error: false,
                on_failure_cmd: None,
                config,
            }
        };

        let now = Utc::now();
        let (default_name, desc, deploy_root, steps): (&str, &str, &str, Vec<WorkflowStep>) =
            match template_id {
                "frontend-static" => (
                    "前端站点发布空间",
                    "通用 Vite / React / Vue 静态前端发布案例：本地编译 → 打包归档 → SFTP 推送 → 远端解压原子切换 → HTTP 探活",
                    "/opt/apps/web",
                    vec![
                        mk(
                            "step-build",
                            "本地安装与编译前端",
                            "local_shell",
                            600,
                            serde_json::json!({
                                "cwd": "{{workspace.repo_root}}",
                                "command": "pnpm build"
                            }),
                        ),
                        mk(
                            "step-pack",
                            "打包 dist 产物 (.tar.gz)",
                            "archive_package",
                            180,
                            serde_json::json!({
                                "source_path": "{{workspace.repo_root}}/dist",
                                "package_name": "web-{{vars.version}}"
                            }),
                        ),
                        mk(
                            "step-upload",
                            "SFTP 上传发布包到服务器",
                            "sftp_upload",
                            300,
                            serde_json::json!({
                                "local_path": "{{steps.step-pack.archive_path}}",
                                "remote_path": "{{env.deploy_root}}/packages/web-{{vars.version}}.tar.gz"
                            }),
                        ),
                        mk(
                            "step-switch",
                            "远端解压并原子切换软链",
                            "ssh_exec",
                            120,
                            serde_json::json!({
                                "use_sudo": true,
                                "script": "set -e\nmkdir -p {{env.deploy_root}}/releases/{{vars.version}}\ntar -xzf {{env.deploy_root}}/packages/web-{{vars.version}}.tar.gz -C {{env.deploy_root}}/releases/{{vars.version}}\nln -sfn {{env.deploy_root}}/releases/{{vars.version}} {{env.deploy_root}}/current\nnginx -t && systemctl reload nginx || true\necho \"前端已切换至 {{vars.version}}\""
                            }),
                        ),
                        mk(
                            "step-health",
                            "访问探活校验",
                            "http_health_check",
                            45,
                            serde_json::json!({
                                "url": "http://{{server.host}}:{{env.gateway_port}}/",
                                "expect_status": 200,
                                "retries": 5,
                                "interval_sec": 2
                            }),
                        ),
                    ],
                ),
                "java-spring" => (
                    "Java / Spring Boot 发布空间",
                    "通用 Java JAR 后端发布案例：Maven 编译 → SFTP 上传 JAR → 远端备份与重启服务 → 接口健康检查",
                    "/opt/apps/backend",
                    vec![
                        mk(
                            "step-mvn",
                            "Maven 编译打包",
                            "local_shell",
                            900,
                            serde_json::json!({
                                "cwd": "{{workspace.repo_root}}",
                                "command": "mvn clean package -DskipTests"
                            }),
                        ),
                        mk(
                            "step-upload",
                            "SFTP 上传 JAR 包",
                            "sftp_upload",
                            300,
                            serde_json::json!({
                                "local_path": "{{workspace.repo_root}}/target/app.jar",
                                "remote_path": "{{env.deploy_root}}/releases/app-{{vars.version}}.jar"
                            }),
                        ),
                        mk(
                            "step-restart",
                            "切换软链并重启服务",
                            "ssh_exec",
                            120,
                            serde_json::json!({
                                "use_sudo": true,
                                "script": "set -e\nln -sfn {{env.deploy_root}}/releases/app-{{vars.version}}.jar {{env.deploy_root}}/current.jar\nsystemctl restart {{env.APP_SERVICE}}\nsystemctl status {{env.APP_SERVICE}} --no-pager | head -n 12"
                            }),
                        ),
                        mk(
                            "step-health",
                            "健康接口探活",
                            "http_health_check",
                            60,
                            serde_json::json!({
                                "url": "http://{{server.host}}:{{env.gateway_port}}/actuator/health",
                                "expect_status": 200,
                                "retries": 10,
                                "interval_sec": 3
                            }),
                        ),
                    ],
                ),
                "docker-compose" => (
                    "Docker Compose 发布空间",
                    "通用容器滚动发布案例：上传/同步编排配置 → 拉取镜像无感重建容器 → 接口探活",
                    "/opt/apps/stack",
                    vec![
                        mk(
                            "step-up",
                            "拉取镜像并滚动重启容器",
                            "ssh_exec",
                            600,
                            serde_json::json!({
                                "use_sudo": false,
                                "script": "set -e\ncd {{env.deploy_root}}\ndocker compose pull\ndocker compose up -d --remove-orphans\ndocker compose ps"
                            }),
                        ),
                        mk(
                            "step-health",
                            "服务探活校验",
                            "http_health_check",
                            60,
                            serde_json::json!({
                                "url": "http://{{server.host}}:{{env.gateway_port}}/health",
                                "expect_status": 200,
                                "retries": 8,
                                "interval_sec": 3
                            }),
                        ),
                    ],
                ),
                _ => (
                    "自定义通用发布空间",
                    "空白通用发布空间，可自由按需编排本地构建、打包、SFTP 上传、远端脚本与探活步骤",
                    "/opt/apps/demo",
                    vec![
                        mk(
                            "step-build",
                            "步骤 1：本地构建或准备产物",
                            "local_shell",
                            300,
                            serde_json::json!({
                                "cwd": "{{workspace.repo_root}}",
                                "command": "echo \"开始构建版本 {{vars.version}}\""
                            }),
                        ),
                        mk(
                            "step-remote",
                            "步骤 2：远端服务器执行发布命令",
                            "ssh_exec",
                            180,
                            serde_json::json!({
                                "use_sudo": false,
                                "script": "echo \"目标主机: $(hostname) | 环境: {{env.name}} | 目录: {{env.deploy_root}}\""
                            }),
                        ),
                    ],
                ),
            };

        let mut guard = self.inner.write().unwrap();
        let ws_id = format!("ws-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let ws_name = name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_name)
            .to_string();

        let ws = Workspace {
            id: ws_id.clone(),
            name: ws_name.clone(),
            description: desc.into(),
            repo_root: repo_root.trim().to_string(),
            preset: Some(template_id.to_string()),
            created_at: now,
            updated_at: now,
        };
        guard.state.workspaces.push(ws.clone());

        let mut test_vars = HashMap::new();
        test_vars.insert("APP_SERVICE".into(), "my-app".into());
        let mut prod_vars = HashMap::new();
        prod_vars.insert("APP_SERVICE".into(), "my-app".into());

        guard.state.environments.push(Environment {
            id: format!("{ws_id}-test"),
            workspace_id: ws_id.clone(),
            name: "测试环境".into(),
            code: "test".into(),
            env_type: "test".into(),
            color: "#10b981".into(),
            protected: false,
            require_confirm: false,
            deploy_root: deploy_root.into(),
            gateway_port: 80,
            run_user: "root".into(),
            server_ids: vec![],
            variables: test_vars,
            notes: "日常联调与测试验证环境".into(),
            created_at: now,
            updated_at: now,
        });

        guard.state.environments.push(Environment {
            id: format!("{ws_id}-prod"),
            workspace_id: ws_id.clone(),
            name: "生产环境".into(),
            code: "prod".into(),
            env_type: "prod".into(),
            color: "#ef4444".into(),
            protected: true,
            require_confirm: true,
            deploy_root: deploy_root.into(),
            gateway_port: 80,
            run_user: "root".into(),
            server_ids: vec![],
            variables: prod_vars,
            notes: "受保护生产环境（发布前需二次确认）".into(),
            created_at: now,
            updated_at: now,
        });

        guard.state.workflows.push(Workflow {
            id: format!("wf-{}", &Uuid::new_v4().simple().to_string()[..8]),
            workspace_id: ws_id.clone(),
            name: format!("{ws_name} · 默认发布流程"),
            description: desc.into(),
            steps,
            variables: HashMap::new(),
            created_at: now,
            updated_at: now,
        });

        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(ws)
    }

    // ---------- Environments ----------

    pub fn list_environments(&self, workspace_id: Option<&str>) -> Vec<Environment> {
        self.inner
            .read()
            .unwrap()
            .state
            .environments
            .iter()
            .filter(|e| workspace_id.map_or(true, |w| w.is_empty() || e.workspace_id == w))
            .cloned()
            .collect()
    }

    pub fn get_environment(&self, id: &str) -> Option<Environment> {
        self.inner
            .read()
            .unwrap()
            .state
            .environments
            .iter()
            .find(|e| e.id == id)
            .cloned()
    }

    pub fn save_environment(&self, mut input: Environment) -> CoreResult<Environment> {
        if input.workspace_id.trim().is_empty() {
            return Err(CoreError::BadRequest("缺少所属工作空间 ID".into()));
        }
        if input.name.trim().is_empty() {
            return Err(CoreError::BadRequest("环境名称不能为空".into()));
        }
        if input.id.trim().is_empty() {
            input.id = format!("env-{}", &Uuid::new_v4().simple().to_string()[..8]);
        } else {
            validate_identifier(&input.id, "环境 ID")?;
        }
        if input.env_type.is_empty() {
            input.env_type = "test".into();
        }
        if input.code.is_empty() {
            input.code = input.env_type.clone();
        }
        if input.deploy_root.is_empty() {
            input.deploy_root = "/opt/prokeeper".into();
        }
        if input.gateway_port == 0 {
            input.gateway_port = 80;
        }
        if input.run_user.is_empty() {
            input.run_user = "root".into();
        }
        if input.color.is_empty() {
            input.color = match input.env_type.as_str() {
                "prod" => "#ef4444",
                "staging" => "#f59e0b",
                "site" => "#8b5cf6",
                "dev" => "#3b82f6",
                _ => "#10b981",
            }
            .into();
        }
        let now = Utc::now();
        input.updated_at = now;

        let mut guard = self.inner.write().unwrap();
        if let Some(existing) = guard
            .state
            .environments
            .iter_mut()
            .find(|e| e.id == input.id)
        {
            input.created_at = existing.created_at;
            *existing = input.clone();
        } else {
            input.created_at = now;
            guard.state.environments.push(input.clone());
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(input)
    }

    pub fn delete_environment(&self, id: &str) -> CoreResult<()> {
        let mut guard = self.inner.write().unwrap();
        let before = guard.state.environments.len();
        guard.state.environments.retain(|e| e.id != id);
        if guard.state.environments.len() == before {
            return Err(CoreError::NotFound(format!("未找到环境: {id}")));
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(())
    }

    // ---------- Services ----------

    pub fn list_services(&self, workspace_id: Option<&str>) -> Vec<Service> {
        self.inner
            .read()
            .unwrap()
            .state
            .services
            .iter()
            .filter(|s| workspace_id.map_or(true, |w| w.is_empty() || s.workspace_id == w))
            .cloned()
            .collect()
    }

    pub fn get_service(&self, workspace_id: Option<&str>, id: &str) -> Option<Service> {
        self.inner
            .read()
            .unwrap()
            .state
            .services
            .iter()
            .find(|s| {
                s.id == id && workspace_id.map_or(true, |w| w.is_empty() || s.workspace_id == w)
            })
            .cloned()
    }

    pub fn save_service(&self, mut input: Service) -> CoreResult<Service> {
        if input.workspace_id.trim().is_empty() {
            return Err(CoreError::BadRequest("缺少所属工作空间 ID".into()));
        }
        validate_identifier(&input.id, "服务 ID")?;
        if input.name.trim().is_empty() {
            input.name = input.id.clone();
        }
        if input.category.is_empty() {
            input.category = "backend".into();
        }
        if input.service_type.is_empty() {
            input.service_type = if input.category == "frontend" {
                "frontend-static".into()
            } else {
                "java-jar".into()
            };
        }
        if input.service_name.is_empty() {
            input.service_name = input.id.clone();
        }
        if input.repo_dir.is_empty() {
            input.repo_dir = ".".into();
        }
        if input.category == "frontend" && input.mount_mode.is_none() {
            input.mount_mode = Some("subpath".into());
        }
        if input.category == "frontend"
            && input.mount_mode.as_deref() == Some("subpath")
            && input.mount_path.is_none()
        {
            input.mount_path = Some(format!("/{}/", input.id));
        }

        let mut guard = self.inner.write().unwrap();
        if let Some(existing) = guard
            .state
            .services
            .iter_mut()
            .find(|s| s.workspace_id == input.workspace_id && s.id == input.id)
        {
            *existing = input.clone();
        } else {
            guard.state.services.push(input.clone());
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(input)
    }

    pub fn delete_service(&self, workspace_id: Option<&str>, id: &str) -> CoreResult<()> {
        let mut guard = self.inner.write().unwrap();
        let before = guard.state.services.len();
        guard.state.services.retain(|s| {
            !(s.id == id && workspace_id.map_or(true, |w| w.is_empty() || s.workspace_id == w))
        });
        if guard.state.services.len() == before {
            return Err(CoreError::NotFound(format!("未找到服务: {id}")));
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(())
    }

    // ---------- Servers ----------

    pub fn list_servers(&self) -> Vec<Server> {
        self.inner
            .read()
            .unwrap()
            .state
            .servers
            .iter()
            .map(Server::sanitized)
            .collect()
    }

    pub fn get_server_sanitized(&self, id: &str) -> Option<Server> {
        self.inner
            .read()
            .unwrap()
            .state
            .servers
            .iter()
            .find(|s| s.id == id)
            .map(Server::sanitized)
    }

    pub fn get_server_decrypted(&self, id: &str) -> CoreResult<Server> {
        let guard = self.inner.read().unwrap();
        let srv = guard
            .state
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| CoreError::NotFound(format!("未找到服务器: {id}")))?;

        let mut cp = srv;
        if !cp.password_enc.is_empty() {
            cp.password = Some(self.vault.decrypt(&cp.password_enc)?);
            cp.has_password = true;
        }
        if !cp.key_passphrase_enc.is_empty() {
            cp.key_passphrase = Some(self.vault.decrypt(&cp.key_passphrase_enc)?);
            cp.has_passphrase = true;
        }
        Ok(cp)
    }

    pub fn save_server(&self, mut input: Server) -> CoreResult<Server> {
        if input.host.trim().is_empty() {
            return Err(CoreError::BadRequest("服务器地址（Host / IP）不能为空".into()));
        }
        if input.id.trim().is_empty() {
            input.id = format!("srv-{}", &Uuid::new_v4().simple().to_string()[..8]);
        } else {
            validate_identifier(&input.id, "服务器 ID")?;
        }
        if input.name.trim().is_empty() {
            input.name = input.host.clone();
        }
        if input.port == 0 {
            input.port = 22;
        }
        if input.user.trim().is_empty() {
            input.user = "root".into();
        }
        if input.auth_type.is_empty() {
            input.auth_type = if input.password.as_deref().map_or(false, |p| !p.is_empty()) {
                "password".into()
            } else {
                "key".into()
            };
        }
        if input.deploy_root.is_empty() {
            input.deploy_root = "/opt/prokeeper".into();
        }
        if input.gateway_port == 0 {
            input.gateway_port = 80;
        }
        if input.run_user.is_empty() {
            input.run_user = "root".into();
        }
        input.group = input.group.trim().to_string();
        input.color = input.color.trim().to_string();

        let mut guard = self.inner.write().unwrap();
        let existing_idx = guard.state.servers.iter().position(|s| s.id == input.id);

        if let Some(pw) = input.password.take().filter(|p| !p.is_empty()) {
            input.password_enc = self.vault.encrypt(&pw)?;
        } else if let Some(idx) = existing_idx {
            input.password_enc = guard.state.servers[idx].password_enc.clone();
        }

        if let Some(pp) = input.key_passphrase.take().filter(|p| !p.is_empty()) {
            input.key_passphrase_enc = self.vault.encrypt(&pp)?;
        } else if let Some(idx) = existing_idx {
            input.key_passphrase_enc = guard.state.servers[idx].key_passphrase_enc.clone();
        }

        input.has_password = !input.password_enc.is_empty();
        input.has_passphrase = !input.key_passphrase_enc.is_empty();

        let now = Utc::now();
        input.updated_at = now;
        if let Some(idx) = existing_idx {
            input.created_at = guard.state.servers[idx].created_at;
            guard.state.servers[idx] = input.clone();
        } else {
            input.created_at = now;
            guard.state.servers.push(input.clone());
        }

        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(input.sanitized())
    }

    pub fn delete_server(&self, id: &str) -> CoreResult<()> {
        let mut guard = self.inner.write().unwrap();
        let before = guard.state.servers.len();
        guard.state.servers.retain(|s| s.id != id);
        if guard.state.servers.len() == before {
            return Err(CoreError::NotFound(format!("未找到服务器: {id}")));
        }
        for env in &mut guard.state.environments {
            env.server_ids.retain(|sid| sid != id);
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(())
    }

    // ---------- Workflows ----------

    pub fn list_workflows(&self, workspace_id: Option<&str>) -> Vec<Workflow> {
        self.inner
            .read()
            .unwrap()
            .state
            .workflows
            .iter()
            .filter(|wf| workspace_id.map_or(true, |w| w.is_empty() || wf.workspace_id == w))
            .cloned()
            .collect()
    }

    pub fn get_workflow(&self, id: &str) -> Option<Workflow> {
        self.inner
            .read()
            .unwrap()
            .state
            .workflows
            .iter()
            .find(|wf| wf.id == id)
            .cloned()
    }

    pub fn save_workflow(&self, mut input: Workflow) -> CoreResult<Workflow> {
        if input.workspace_id.trim().is_empty() {
            return Err(CoreError::BadRequest("缺少所属工作空间 ID".into()));
        }
        if input.name.trim().is_empty() {
            return Err(CoreError::BadRequest("流程名称不能为空".into()));
        }
        if input.id.trim().is_empty() {
            input.id = format!("wf-{}", &Uuid::new_v4().simple().to_string()[..8]);
        } else {
            validate_identifier(&input.id, "流程 ID")?;
        }
        for (idx, step) in input.steps.iter_mut().enumerate() {
            if step.id.trim().is_empty() {
                step.id = format!("step-{}", idx + 1);
            }
            if step.config.is_null() {
                step.config = serde_json::json!({});
            }
        }

        let now = Utc::now();
        input.updated_at = now;
        let mut guard = self.inner.write().unwrap();
        if let Some(existing) = guard
            .state
            .workflows
            .iter_mut()
            .find(|wf| wf.id == input.id)
        {
            input.created_at = existing.created_at;
            *existing = input.clone();
        } else {
            input.created_at = now;
            guard.state.workflows.push(input.clone());
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(input)
    }

    pub fn delete_workflow(&self, id: &str) -> CoreResult<()> {
        let mut guard = self.inner.write().unwrap();
        let before = guard.state.workflows.len();
        guard.state.workflows.retain(|wf| wf.id != id);
        if guard.state.workflows.len() == before {
            return Err(CoreError::NotFound(format!("未找到发布流程: {id}")));
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(())
    }

    // ---------- Command Snippets ----------

    pub fn list_snippets(&self) -> Vec<CommandSnippet> {
        self.inner.read().unwrap().state.snippets.clone()
    }

    pub fn save_snippet(&self, mut input: CommandSnippet) -> CoreResult<CommandSnippet> {
        input.name = input.name.trim().to_string();
        if input.name.is_empty() {
            return Err(CoreError::BadRequest("命令片段名称不能为空".into()));
        }
        if input.command.trim().is_empty() {
            return Err(CoreError::BadRequest("命令内容不能为空".into()));
        }
        if input.id.trim().is_empty() {
            input.id = format!("snp-{}", &Uuid::new_v4().simple().to_string()[..8]);
        } else {
            validate_identifier(&input.id, "命令片段 ID")?;
        }
        input.group = input.group.trim().to_string();
        input.description = input.description.trim().to_string();

        let now = Utc::now();
        input.updated_at = now;

        let mut guard = self.inner.write().unwrap();
        guard.state.snippets_seeded = true;
        if let Some(existing) = guard
            .state
            .snippets
            .iter_mut()
            .find(|s| s.id == input.id)
        {
            input.created_at = existing.created_at;
            *existing = input.clone();
        } else {
            input.created_at = now;
            guard.state.snippets.push(input.clone());
        }
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(input)
    }

    pub fn delete_snippet(&self, id: &str) -> CoreResult<()> {
        let mut guard = self.inner.write().unwrap();
        let before = guard.state.snippets.len();
        guard.state.snippets.retain(|s| s.id != id);
        if guard.state.snippets.len() == before {
            return Err(CoreError::NotFound(format!("未找到命令片段: {id}")));
        }
        guard.state.snippets_seeded = true;
        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        Ok(())
    }

    // ---------- History ----------

    pub fn append_history(&self, mut entry: HistoryEntry) -> CoreResult<()> {
        if entry.id.is_empty() {
            entry.id = format!("his-{}", &Uuid::new_v4().simple().to_string()[..8]);
        }
        let mut guard = self.inner.write().unwrap();
        guard.history.insert(0, entry);
        if guard.history.len() > 500 {
            guard.history.truncate(500);
        }
        write_json_atomic(&self.data_dir.join("history.json"), &guard.history)?;
        Ok(())
    }

    pub fn list_history(&self, limit: usize, workspace_id: Option<&str>) -> Vec<HistoryEntry> {
        let max = if limit == 0 { 50 } else { limit };
        self.inner
            .read()
            .unwrap()
            .history
            .iter()
            .filter(|h| workspace_id.map_or(true, |w| w.is_empty() || h.workspace_id == w))
            .take(max)
            .cloned()
            .collect()
    }

    // ---------- Backup Export / Import ----------

    pub fn export_backup(&self, include_secrets: bool) -> BackupBundle {
        let guard = self.inner.read().unwrap();
        let mut state = guard.state.clone();
        if !include_secrets {
            state.servers = state.servers.iter().map(Server::sanitized).collect();
        }
        let mut settings = guard.settings.clone();
        if !include_secrets {
            settings.remote_api.token.clear();
        }
        BackupBundle {
            exported_at: Utc::now(),
            redacted: !include_secrets,
            state,
            settings,
        }
    }

    pub fn import_backup(&self, mut bundle: BackupBundle) -> CoreResult<()> {
        let mut guard = self.inner.write().unwrap();
        let existing_secrets: HashMap<String, (String, String)> = guard
            .state
            .servers
            .iter()
            .map(|s| {
                (
                    s.id.clone(),
                    (s.password_enc.clone(), s.key_passphrase_enc.clone()),
                )
            })
            .collect();

        for srv in &mut bundle.state.servers {
            if let Some((pw, pp)) = existing_secrets.get(&srv.id) {
                if srv.password_enc.is_empty() {
                    srv.password_enc = pw.clone();
                }
                if srv.key_passphrase_enc.is_empty() {
                    srv.key_passphrase_enc = pp.clone();
                }
            }
            srv.has_password = !srv.password_enc.is_empty();
            srv.has_passphrase = !srv.key_passphrase_enc.is_empty();
        }

        let old_token = guard.settings.remote_api.token.clone();
        guard.state = bundle.state;
        guard.settings = bundle.settings;
        if guard.settings.remote_api.token.is_empty() {
            guard.settings.remote_api.token = old_token;
        }
        if guard.settings.data_dir.is_empty() {
            guard.settings.data_dir = self.data_dir.to_string_lossy().to_string();
        }
        if guard.settings.packages_dir.is_empty() {
            guard.settings.packages_dir =
                self.data_dir.join("packages").to_string_lossy().to_string();
        }

        write_json_atomic(&self.data_dir.join("state.json"), &guard.state)?;
        write_json_atomic(&self.data_dir.join("settings.json"), &guard.settings)?;
        Ok(())
    }
}

pub fn default_command_snippets() -> Vec<CommandSnippet> {
    let now = Utc::now();
    let mk = |id: &str, name: &str, group: &str, command: &str, description: &str, auto_enter: bool| {
        CommandSnippet {
            id: id.to_string(),
            name: name.to_string(),
            group: group.to_string(),
            command: command.to_string(),
            description: description.to_string(),
            auto_enter,
            created_at: now,
            updated_at: now,
        }
    };
    vec![
        mk(
            "snp-sys-overview",
            "系统资源概览",
            "Linux",
            "uname -a && uptime && free -h && df -hT",
            "一键查看内核版本、负载、内存与磁盘占用",
            true,
        ),
        mk(
            "snp-top-mem",
            "内存占用 Top 10",
            "Linux",
            "ps aux --sort=-%mem | head -n 11",
            "排查内存消耗最高的前 10 个进程",
            true,
        ),
        mk(
            "snp-listen-ports",
            "查看监听端口",
            "Linux",
            "ss -tulnp",
            "列出本机 TCP/UDP 监听端口及对应进程",
            true,
        ),
        mk(
            "snp-disk-du",
            "当前目录体积排行",
            "Linux",
            "du -h --max-depth=1 | sort -hr | head -n 15",
            "定位磁盘空间占用最大的一级子目录",
            true,
        ),
        mk(
            "snp-journal-tail",
            "查看 Systemd 实时日志",
            "Systemd",
            "journalctl -f -n 100 -u ",
            "输入服务名后回车即可追踪实时日志",
            false,
        ),
        mk(
            "snp-docker-ps",
            "Docker 容器状态",
            "Docker",
            "docker ps -a --format \"table {{.Names}}\\t{{.Status}}\\t{{.Ports}}\"",
            "清晰查看所有容器的运行状态与端口映射",
            true,
        ),
        mk(
            "snp-docker-stats",
            "Docker 资源占用",
            "Docker",
            "docker stats --no-stream",
            "即时采集所有运行中容器的 CPU 与内存占用",
            true,
        ),
        mk(
            "snp-nginx-reload",
            "校验并重载 Nginx",
            "Nginx",
            "nginx -t && systemctl reload nginx",
            "先检查语法无误后再平滑重载配置",
            true,
        ),
        mk(
            "snp-nginx-errlog",
            "Nginx 错误日志",
            "Nginx",
            "tail -n 100 -f /var/log/nginx/error.log",
            "实时追踪 Nginx 错误日志输出",
            true,
        ),
    ]
}

fn default_settings(data_dir: &Path) -> AppSettings {
    let device_name = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "DeployDeck-Desktop".into());
    AppSettings {
        theme: "dark".into(),
        language: "zh-CN".into(),
        data_dir: data_dir.to_string_lossy().to_string(),
        packages_dir: data_dir.join("packages").to_string_lossy().to_string(),
        default_keep_local_packages: 3,
        default_keep_remote_releases: 5,
        ssh_timeout_sec: 15,
        ssh_keepalive_sec: 30,
        external_terminal: "auto".into(),
        external_terminal_cmd: String::new(),
        proxy_enabled: false,
        proxy_url: String::new(),
        auto_check_updates: true,
        update_channel: "stable".into(),
        minimize_to_tray: true,
        launch_at_login: false,
        remote_api: RemoteApiSettings {
            enabled: false,
            bind_host: "127.0.0.1".into(),
            port: 19820,
            token: generate_token(24),
            device_name,
        },
        enabled_extensions: vec!["config-converter".into(), "cron-inspector".into()],
    }
}

fn load_or_init_settings(data_dir: &Path) -> CoreResult<AppSettings> {
    let path = data_dir.join("settings.json");
    if path.exists() {
        let raw = fs::read_to_string(&path)?;
        let mut settings: AppSettings = serde_json::from_str(&raw)?;
        if settings.remote_api.token.is_empty() {
            settings.remote_api.token = generate_token(24);
        }
        if settings.remote_api.port < 1024 {
            settings.remote_api.port = 19820;
        }
        if settings.data_dir.is_empty() {
            settings.data_dir = data_dir.to_string_lossy().to_string();
        }
        if settings.packages_dir.is_empty() {
            settings.packages_dir = data_dir.join("packages").to_string_lossy().to_string();
        }
        return Ok(settings);
    }
    Ok(default_settings(data_dir))
}

fn read_json_or_default<T: serde::de::DeserializeOwned + Default>(path: &Path) -> CoreResult<T> {
    if !path.exists() {
        return Ok(T::default());
    }
    let raw = fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok(T::default());
    }
    Ok(serde_json::from_str(&raw)?)
}

fn write_json_atomic<T: serde::Serialize>(path: &Path, payload: &T) -> CoreResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut data = serde_json::to_vec_pretty(payload)?;
    data.push(b'\n');
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, data)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn prokeeper_preset_and_server_encryption() {
        let dir = tempdir().unwrap();
        let store = Store::open(Some(dir.path().to_path_buf())).unwrap();

        let ws = store
            .import_prokeeper_preset("/tmp/fake-prokeeper", None)
            .unwrap();
        assert_eq!(ws.id, "prokeeper-platform");
        assert_eq!(store.list_environments(Some(&ws.id)).len(), 2);
        assert_eq!(store.list_services(Some(&ws.id)).len(), 12);
        assert_eq!(store.list_workflows(Some(&ws.id)).len(), 1);

        let saved = store
            .save_server(Server {
                id: "test-host".into(),
                name: "测试机".into(),
                host: "10.0.0.10".into(),
                port: 22,
                user: "ops".into(),
                auth_type: "password".into(),
                key_path: String::new(),
                password: Some("s3cr3t!".into()),
                key_passphrase: None,
                password_enc: String::new(),
                key_passphrase_enc: String::new(),
                has_password: false,
                has_passphrase: false,
                use_sudo: true,
                jump_host_id: None,
                deploy_root: "/opt/prokeeper".into(),
                gateway_port: 80,
                run_user: "root".into(),
                group: "测试集群".into(),
                favorite: true,
                color: "#3b82f6".into(),
                tags: vec!["test".into()],
                notes: String::new(),
                created_at: Utc::now(),
                updated_at: Utc::now(),
            })
            .unwrap();
        assert!(saved.has_password);
        assert!(saved.password.is_none());

        let dec = store.get_server_decrypted("test-host").unwrap();
        assert_eq!(dec.password.as_deref(), Some("s3cr3t!"));
    }

    #[test]
    fn generic_workspace_templates_work_independently() {
        let dir = tempdir().unwrap();
        let store = Store::open(Some(dir.path().to_path_buf())).unwrap();

        for tpl in ["blank", "frontend-static", "java-spring", "docker-compose"] {
            let ws = store
                .create_workspace_from_template(tpl, Some(&format!("ws-{tpl}")), "/tmp/repo")
                .unwrap();
            assert_eq!(ws.name, format!("ws-{tpl}"));
            assert_eq!(store.list_environments(Some(&ws.id)).len(), 2);
            let wfs = store.list_workflows(Some(&ws.id));
            assert_eq!(wfs.len(), 1);
            assert!(!wfs[0].steps.is_empty());
            assert_eq!(store.list_services(Some(&ws.id)).len(), 0);
        }
    }

    #[test]
    fn legacy_state_backward_compat_and_server_grouping() {
        let dir = tempdir().unwrap();
        let legacy_json = r#"{
            "schema_version": 1,
            "workspaces": [],
            "environments": [],
            "services": [],
            "servers": [
                {
                    "id": "legacy-1",
                    "name": "旧版服务器",
                    "host": "192.168.1.50",
                    "port": 22,
                    "user": "root",
                    "auth_type": "key"
                }
            ],
            "workflows": []
        }"#;
        fs::write(dir.path().join("state.json"), legacy_json).unwrap();

        let store = Store::open(Some(dir.path().to_path_buf())).unwrap();
        let servers = store.list_servers();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].id, "legacy-1");
        assert_eq!(servers[0].group, "");
        assert!(!servers[0].favorite);
        assert_eq!(servers[0].color, "");

        // 应自动填充默认命令片段
        assert!(!store.list_snippets().is_empty());

        // 更新分组、收藏、颜色并校验持久化
        let mut updated = servers[0].clone();
        updated.group = "生产集群".into();
        updated.favorite = true;
        updated.color = "#3b82f6".into();
        let saved = store.save_server(updated).unwrap();
        assert_eq!(saved.group, "生产集群");
        assert!(saved.favorite);
        assert_eq!(saved.color, "#3b82f6");

        let reopened = Store::open(Some(dir.path().to_path_buf())).unwrap();
        let reloaded = reopened.get_server_sanitized("legacy-1").unwrap();
        assert_eq!(reloaded.group, "生产集群");
        assert!(reloaded.favorite);
        assert_eq!(reloaded.color, "#3b82f6");
    }

    #[test]
    fn command_snippets_crud_and_seed_once() {
        let dir = tempdir().unwrap();
        let store = Store::open(Some(dir.path().to_path_buf())).unwrap();

        let initial = store.list_snippets();
        assert!(initial.len() >= 5);

        let created = store
            .save_snippet(CommandSnippet {
                id: String::new(),
                name: "查看磁盘 IO".into(),
                group: "性能排查".into(),
                command: "iostat -xz 1 3".into(),
                description: "排查磁盘 I/O 瓶颈".into(),
                auto_enter: true,
                created_at: Utc::now(),
                updated_at: Utc::now(),
            })
            .unwrap();
        assert!(created.id.starts_with("snp-"));
        assert_eq!(store.list_snippets().len(), initial.len() + 1);

        let mut edited = created.clone();
        edited.name = "查看磁盘 IO 详情".into();
        edited.auto_enter = false;
        let updated = store.save_snippet(edited).unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.created_at, created.created_at);
        assert!(!updated.auto_enter);

        // 删除全部片段后，重新打开 Store 不应再次灌入默认片段
        for item in store.list_snippets() {
            store.delete_snippet(&item.id).unwrap();
        }
        assert!(store.list_snippets().is_empty());

        let reopened = Store::open(Some(dir.path().to_path_buf())).unwrap();
        assert!(reopened.list_snippets().is_empty());
    }

    #[test]
    fn server_metrics_backward_compat_deserialization() {
        let legacy_metrics_json = r#"{
            "server_id": "srv-1",
            "online": true,
            "hostname": "prod-01",
            "uptime": "up 5 days",
            "cpu_cores": 4,
            "cpu_percent": 12.5,
            "load_1": 0.4,
            "load_5": 0.3,
            "load_15": 0.2,
            "mem_total_mb": 8192,
            "mem_used_mb": 2048,
            "mem_percent": 25.0,
            "disk_mount": "/",
            "disk_total_gb": 100.0,
            "disk_used_gb": 30.0,
            "disk_avail_gb": 70.0,
            "disk_percent": 30.0,
            "listening_ports": 8,
            "collected_at": "2026-01-01T00:00:00Z"
        }"#;
        let parsed: crate::models::ServerMetrics =
            serde_json::from_str(legacy_metrics_json).unwrap();
        assert_eq!(parsed.os_name, "");
        assert_eq!(parsed.ip_addr, "");
        assert_eq!(parsed.net_rx_kbps, 0.0);
        assert_eq!(parsed.net_tx_kbps, 0.0);
    }
}
