pub mod error;
pub mod models;
pub mod monitor;
pub mod nativehost;
pub mod packages;
pub mod sftp_ops;
pub mod ssh;
pub mod store;
pub mod tasks;
pub mod templates;
pub mod vault;
pub mod workflow;

use std::path::PathBuf;
use std::sync::Arc;

use crate::error::CoreResult;
use crate::ssh::SshRunner;
use crate::store::Store;
use crate::tasks::TaskManager;

/// DeployDeck 核心引擎统一门面（桌面端与独立服务端共用）
#[derive(Clone)]
pub struct DeployEngine {
    pub store: Arc<Store>,
    pub tasks: Arc<TaskManager>,
}

impl DeployEngine {
    pub fn open(data_dir: Option<PathBuf>) -> CoreResult<Self> {
        let store = Arc::new(Store::open(data_dir)?);
        let tasks = TaskManager::new(store.clone());
        Ok(Self { store, tasks })
    }

    pub fn ssh_runner(&self, server_id: &str) -> CoreResult<SshRunner> {
        let srv = self.store.get_server_decrypted(server_id)?;
        let timeout = self.store.get_settings().ssh_timeout_sec;
        Ok(SshRunner::new(srv, timeout, self.store.clone()))
    }
}
