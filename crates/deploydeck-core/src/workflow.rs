use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use crate::error::{CoreError, CoreResult};
use crate::models::{Environment, Server, Workflow, Workspace};
use crate::nativehost::{
    default_version, deploy_services, effective_deploy_root, effective_gateway_port,
    package_services_only, run_local_shell, DeployOptions, ProgressCallback,
};
use crate::packages::archive_path;
use crate::ssh::{LogCallback, SshRunner};
use crate::store::{expand_home, Store};

/// 将 Workflow 导出为干净的声明式 YAML（用于 YAML 编辑器双向同步）
pub fn export_yaml(wf: &Workflow) -> CoreResult<String> {
    Ok(serde_yaml::to_string(wf)?)
}

/// 从 YAML 文本反序列化 Workflow 并校验基础结构
pub fn parse_yaml(yaml_text: &str, workspace_id: &str) -> CoreResult<Workflow> {
    let mut wf: Workflow = serde_yaml::from_str(yaml_text)?;
    if wf.workspace_id.trim().is_empty() {
        wf.workspace_id = workspace_id.to_string();
    }
    if wf.name.trim().is_empty() {
        return Err(CoreError::BadRequest("YAML 中的流程名称 name 不能为空".into()));
    }
    Ok(wf)
}

/// 解析 {{key}} 模板变量占位符
pub fn interpolate(input: &str, vars: &HashMap<String, String>) -> String {
    let mut out = input.to_string();
    for (k, v) in vars {
        let needle = format!("{{{{{k}}}}}");
        if out.contains(&needle) {
            out = out.replace(&needle, v);
        }
    }
    out
}

pub struct WorkflowRunParams {
    pub workflow: Workflow,
    pub workspace: Option<Workspace>,
    pub env: Option<Environment>,
    pub server: Option<Server>,
    pub version: Option<String>,
    pub override_vars: HashMap<String, String>,
    pub service_ids_override: Option<Vec<String>>,
}

/// 执行通用自定义发布流程（依次运行启用的步骤，支持步骤输出传递与失败回滚命令）
pub async fn run_workflow(
    store: Arc<Store>,
    params: WorkflowRunParams,
    cancel: Option<&CancellationToken>,
    log_cb: Option<LogCallback>,
    progress_cb: Option<ProgressCallback>,
) -> CoreResult<Value> {
    let emit = |msg: &str| {
        if let Some(cb) = &log_cb {
            cb(msg);
        }
    };

    let version = params
        .version
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(default_version);

    let mut vars: HashMap<String, String> = HashMap::new();
    vars.insert("vars.version".into(), version.clone());

    if let Some(ws) = &params.workspace {
        vars.insert("workspace.id".into(), ws.id.clone());
        vars.insert("workspace.name".into(), ws.name.clone());
        vars.insert(
            "workspace.repo_root".into(),
            expand_home(&ws.repo_root).to_string_lossy().to_string(),
        );
    }
    if let Some(env) = &params.env {
        vars.insert("env.id".into(), env.id.clone());
        vars.insert("env.name".into(), env.name.clone());
        vars.insert("env.code".into(), env.code.clone());
        vars.insert("env.deploy_root".into(), env.deploy_root.clone());
        vars.insert("env.gateway_port".into(), env.gateway_port.to_string());
        vars.insert("env.run_user".into(), env.run_user.clone());
        for (k, v) in &env.variables {
            vars.insert(format!("env.{k}"), v.clone());
            vars.insert(format!("vars.{k}"), v.clone());
        }
    }
    if let Some(srv) = &params.server {
        vars.insert("server.id".into(), srv.id.clone());
        vars.insert("server.name".into(), srv.name.clone());
        vars.insert("server.host".into(), srv.host.clone());
        vars.insert("server.port".into(), srv.port.to_string());
        vars.insert("server.user".into(), srv.user.clone());
        vars.entry("env.deploy_root".into())
            .or_insert_with(|| effective_deploy_root(params.env.as_ref(), srv));
        vars.entry("env.gateway_port".into())
            .or_insert_with(|| effective_gateway_port(params.env.as_ref(), srv).to_string());
    }
    for (k, v) in &params.workflow.variables {
        vars.insert(format!("vars.{k}"), v.clone());
    }
    for (k, v) in &params.override_vars {
        vars.insert(format!("vars.{k}"), v.clone());
    }

    let enabled_steps: Vec<_> = params
        .workflow
        .steps
        .iter()
        .filter(|s| s.enabled)
        .cloned()
        .collect();
    let total = enabled_steps.len();
    if total == 0 {
        return Err(CoreError::BadRequest("当前流程没有启用的执行步骤".into()));
    }

    emit(&format!(
        "=== 开始执行自定义流程：{}（共 {total} 步，版本 {version}） ===",
        params.workflow.name
    ));

    let settings = store.get_settings();
    let ssh_runner = params
        .server
        .clone()
        .map(|s| SshRunner::new(s, settings.ssh_timeout_sec, store.clone()));

    let mut step_results = Vec::with_capacity(total);

    for (idx, step) in enabled_steps.iter().enumerate() {
        let step_num = idx + 1;
        if let Some(tok) = cancel {
            if tok.is_cancelled() {
                return Err(CoreError::BadRequest("流程已被用户取消".into()));
            }
        }
        emit(&format!(
            "\n>>> [步骤 {step_num}/{total}] {} ({})",
            step.name, step.step_type
        ));
        if let Some(pcb) = &progress_cb {
            pcb(
                &format!("[{step_num}/{total}] {}", step.name),
                &step.id,
                idx,
                total,
            );
        }

        let step_res: CoreResult<()> = async {
            match step.step_type.as_str() {
                "local_shell" => {
                    let cmd_raw = step.config["command"].as_str().unwrap_or("");
                    if cmd_raw.trim().is_empty() {
                        return Err(CoreError::BadRequest("local_shell 步骤缺少 command".into()));
                    }
                    let cmd = interpolate(cmd_raw, &vars);
                    let cwd_raw = step.config["cwd"]
                        .as_str()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or("{{workspace.repo_root}}");
                    let cwd_str = interpolate(cwd_raw, &vars);
                    let cwd = if cwd_str.trim().is_empty() || cwd_str.contains("{{") {
                        std::env::current_dir()?
                    } else {
                        expand_home(&cwd_str)
                    };
                    emit(&format!("[local_shell] ({}) $ {cmd}", cwd.display()));
                    run_local_shell(&cmd, &cwd, &HashMap::new(), cancel, log_cb.clone()).await
                }

                "archive_package" => {
                    let src_raw = step.config["source_path"].as_str().unwrap_or("");
                    let src = expand_home(&interpolate(src_raw, &vars));
                    let pkg_name_raw = step.config["package_name"]
                        .as_str()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or("artifact-{{vars.version}}");
                    let pkg_name = interpolate(pkg_name_raw, &vars);
                    let pkg_dir = store.packages_dir();
                    emit(&format!(
                        "[archive_package] 打包 {} -> {pkg_name}.tar.gz",
                        src.display()
                    ));
                    let src_clone = src.clone();
                    let pkg_name_clone = pkg_name.clone();
                    let (tarball, sha, digest) = tokio::task::spawn_blocking(move || {
                        archive_path(&pkg_dir, &pkg_name_clone, &src_clone, None)
                    })
                    .await
                    .map_err(|e| CoreError::Internal(e.to_string()))??;
                    vars.insert(
                        format!("steps.{}.archive_path", step.id),
                        tarball.to_string_lossy().to_string(),
                    );
                    vars.insert(
                        format!("steps.{}.sha_path", step.id),
                        sha.to_string_lossy().to_string(),
                    );
                    vars.insert(format!("steps.{}.sha256", step.id), digest.clone());
                    emit(&format!(
                        "[archive_package] 打包完成: {} (SHA-256: {}...)",
                        tarball.display(),
                        &digest[..16.min(digest.len())]
                    ));
                    Ok(())
                }

                "sftp_upload" => {
                    let runner = ssh_runner.as_ref().ok_or_else(|| {
                        CoreError::BadRequest("sftp_upload 步骤需要先选择目标服务器".into())
                    })?;
                    let local_raw = step.config["local_path"].as_str().unwrap_or("");
                    let remote_raw = step.config["remote_path"].as_str().unwrap_or("");
                    let local_path = PathBuf::from(interpolate(local_raw, &vars));
                    let remote_path = interpolate(remote_raw, &vars);
                    let mode = step.config["mode"].as_u64().unwrap_or(0o644) as u32;
                    runner
                        .upload_file(&local_path, &remote_path, mode, cancel, log_cb.clone())
                        .await
                }

                "ssh_exec" => {
                    let runner = ssh_runner.as_ref().ok_or_else(|| {
                        CoreError::BadRequest("ssh_exec 步骤需要先选择目标服务器".into())
                    })?;
                    let script_raw = step.config["script"].as_str().unwrap_or("");
                    if script_raw.trim().is_empty() {
                        return Err(CoreError::BadRequest("ssh_exec 步骤缺少 script".into()));
                    }
                    let use_sudo = step.config["use_sudo"].as_bool().unwrap_or(false);
                    let script = interpolate(script_raw, &vars);
                    let out = runner
                        .run_script(&script, use_sudo, cancel, log_cb.clone())
                        .await?;
                    if out.exit_code != 0 {
                        return Err(CoreError::Ssh(format!(
                            "远端脚本退出码非零 ({}): {}",
                            out.exit_code,
                            out.stderr.trim()
                        )));
                    }
                    Ok(())
                }

                "native_host_deploy" => {
                    let mut svc_ids: Vec<String> = params
                        .service_ids_override
                        .clone()
                        .unwrap_or_else(|| {
                            step.config["service_ids"]
                                .as_array()
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|v| v.as_str().map(str::to_string))
                                        .collect()
                                })
                                .unwrap_or_default()
                        });
                    if svc_ids.is_empty() {
                        svc_ids = store
                            .list_services(Some(&params.workflow.workspace_id))
                            .into_iter()
                            .filter(|s| !s.optional)
                            .map(|s| s.id)
                            .collect();
                    }
                    let package_only = step.config["package_only"].as_bool().unwrap_or(false);
                    let opts = DeployOptions {
                        workspace_id: params.workflow.workspace_id.clone(),
                        env_id: params.env.as_ref().map(|e| e.id.clone()),
                        server_id: params.server.as_ref().map(|s| s.id.clone()),
                        service_ids: svc_ids,
                        version: Some(version.clone()),
                        skip_build: step.config["skip_build"].as_bool().unwrap_or(false),
                        sync_config: step.config["sync_config"].as_bool().unwrap_or(true),
                        update_nginx: step.config["update_nginx"].as_bool().unwrap_or(true),
                        allow_placeholder: step.config["allow_placeholder"]
                            .as_bool()
                            .unwrap_or(false),
                        package_only,
                    };
                    if package_only {
                        let _ = package_services_only(
                            store.clone(),
                            &opts,
                            cancel,
                            log_cb.clone(),
                            None,
                        )
                        .await?;
                        Ok(())
                    } else {
                        let runner = ssh_runner.as_ref().ok_or_else(|| {
                            CoreError::BadRequest(
                                "native_host_deploy 步骤需要先选择目标服务器".into(),
                            )
                        })?;
                        let _ = deploy_services(
                            store.clone(),
                            runner,
                            &opts,
                            cancel,
                            log_cb.clone(),
                            None,
                        )
                        .await?;
                        Ok(())
                    }
                }

                "http_health_check" => {
                    let url_raw = step.config["url"].as_str().unwrap_or("");
                    let url = interpolate(url_raw, &vars);
                    let expect = step.config["expect_status"].as_u64().unwrap_or(200) as u16;
                    let retries = step.config["retries"].as_u64().unwrap_or(5).max(1);
                    let interval = step.config["interval_sec"].as_u64().unwrap_or(3).max(1);
                    let client = reqwest::Client::builder()
                        .timeout(Duration::from_secs(10))
                        .build()
                        .map_err(|e| CoreError::Internal(e.to_string()))?;

                    let mut last_err = String::new();
                    for attempt in 1..=retries {
                        if let Some(tok) = cancel {
                            if tok.is_cancelled() {
                                return Err(CoreError::BadRequest("健康检查已取消".into()));
                            }
                        }
                        emit(&format!(
                            "[health_check] 第 {attempt}/{retries} 次探测 {url} (期望 HTTP {expect}) ..."
                        ));
                        match client.get(&url).send().await {
                            Ok(resp) if resp.status().as_u16() == expect => {
                                emit(&format!("[health_check] 探测通过 (HTTP {expect})"));
                                return Ok(());
                            }
                            Ok(resp) => {
                                last_err = format!("收到 HTTP {}", resp.status().as_u16());
                            }
                            Err(e) => {
                                last_err = e.to_string();
                            }
                        }
                        if attempt < retries {
                            tokio::time::sleep(Duration::from_secs(interval)).await;
                        }
                    }
                    Err(CoreError::BadRequest(format!(
                        "HTTP 健康检查失败 ({url}): {last_err}"
                    )))
                }

                "sleep" => {
                    let secs = step.config["seconds"].as_u64().unwrap_or(3);
                    emit(&format!("[sleep] 等待 {secs} 秒..."));
                    tokio::time::sleep(Duration::from_secs(secs)).await;
                    Ok(())
                }

                other => Err(CoreError::BadRequest(format!("未知步骤类型: {other}"))),
            }
        }
        .await;

        match step_res {
            Ok(()) => {
                step_results.push(json!({ "id": step.id, "name": step.name, "status": "ok" }));
                if let Some(pcb) = &progress_cb {
                    pcb(
                        &format!("[{step_num}/{total}] 已完成 {}", step.name),
                        &step.id,
                        step_num,
                        total,
                    );
                }
            }
            Err(err) => {
                emit(&format!("[错误] 步骤 {} 失败: {err}", step.name));
                if let (Some(fail_cmd), Some(runner)) = (
                    step.on_failure_cmd.as_deref().filter(|s| !s.trim().is_empty()),
                    ssh_runner.as_ref(),
                ) {
                    emit(&format!("[补偿] 触发失败钩子命令: {fail_cmd}"));
                    let _ = runner
                        .run_script(&interpolate(fail_cmd, &vars), true, None, log_cb.clone())
                        .await;
                }
                if step.continue_on_error {
                    emit(&format!("[警告] 步骤 {} 允许失败继续执行", step.name));
                    step_results.push(json!({
                        "id": step.id,
                        "name": step.name,
                        "status": "ignored_error",
                        "error": err.to_string()
                    }));
                } else {
                    return Err(err);
                }
            }
        }
    }

    emit(&format!(
        "\n=== 自定义流程「{}」全部 {total} 步执行完成 ===",
        params.workflow.name
    ));
    Ok(json!({
        "workflow_id": params.workflow.id,
        "version": version,
        "steps": step_results,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interpolate_replaces_placeholders() {
        let mut vars = HashMap::new();
        vars.insert("server.host".into(), "10.0.0.10".into());
        vars.insert("env.gateway_port".into(), "8080".into());
        assert_eq!(
            interpolate("http://{{server.host}}:{{env.gateway_port}}/health", &vars),
            "http://10.0.0.10:8080/health"
        );
    }
}
