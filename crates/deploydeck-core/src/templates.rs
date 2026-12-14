use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::error::CoreResult;
use crate::models::{Service, Workflow};

pub const PKCTL_SCRIPT: &str = include_str!("../assets/pkctl");
pub const GLOBAL_ENV_EXAMPLE: &str = include_str!("../assets/global.env.example");
pub const NGINX_GATEWAY_TPL: &str = include_str!("../assets/nginx/prokeeper-gateway.conf.tpl");
pub const NGINX_PROXY_COMMON: &str = include_str!("../assets/nginx/proxy-common.conf");
const PROKEEPER_PRESET_JSON: &str = include_str!("../assets/presets/prokeeper-platform.json");
const WORKFLOW_TEMPLATES_JSON: &str = include_str!("../assets/presets/workflow-templates.json");

#[derive(Deserialize)]
struct ProKeeperPresetDoc {
    projects: Vec<Service>,
}

pub fn pkctl_sha256() -> String {
    let mut hasher = Sha256::new();
    hasher.update(PKCTL_SCRIPT.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn prokeeper_services() -> CoreResult<Vec<Service>> {
    let doc: ProKeeperPresetDoc = serde_json::from_str(PROKEEPER_PRESET_JSON)?;
    Ok(doc.projects)
}

pub fn workflow_templates() -> CoreResult<Vec<Workflow>> {
    let list: Vec<Workflow> = serde_json::from_str(WORKFLOW_TEMPLATES_JSON)?;
    Ok(list)
}
