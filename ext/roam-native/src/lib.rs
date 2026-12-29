//! One NSH workspace owns the connections, previews and transfers for all its windows.
mod files;
mod previews;
mod profiles;
mod sample;
use anyhow::{Result, anyhow, bail, ensure};
use nsh_core::prelude::{Later, Registry, class, native_module};
use roam_core::{Listing, ProfileStore, Rt, TransferEngine, Vfs};
use serde_json::{Value as Json, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::sync::{Mutex as AsyncMutex, OnceCell};

struct Session {
    rt: Rt,
    transfers: TransferEngine,
    store: ProfileStore,
    temp: tempfile::TempDir,
    home: PathBuf,
    demo: bool,
    sessions: Mutex<HashMap<String, Vfs>>,
    local_roots: Mutex<HashMap<String, PathBuf>>,
    listings: Mutex<HashMap<u64, Listing>>,
    serial: AtomicU64,
    edit: AsyncMutex<()>,
    page: Mutex<Option<(u64, Arc<previews::Reader>)>>,
}

fn field<'a>(q: &'a Json, key: &str) -> Result<&'a str> {
    q[key].as_str().ok_or_else(|| anyhow!("缺少参数 {key}"))
}
fn relative(path: &str) -> Result<&str> {
    ensure!(
        path.is_empty()
            || (!path.starts_with('/')
                && !path.contains(['\\', '\0'])
                && path
                    .trim_end_matches('/')
                    .split('/')
                    .all(|p| !matches!(p, "" | "." | "..") && !p.ends_with(':'))),
        "无效相对路径"
    );
    Ok(path)
}
impl Session {
    fn new(demo: bool) -> Result<Self> {
        let temp = tempfile::Builder::new().prefix("roam-").tempdir()?;
        let rt = Rt::from_current()?;
        let (store, home) = if demo {
            let path = temp.path();
            sample::populate(path)?;
            (
                ProfileStore::at(path.join("profiles.toml")),
                path.join("mac"),
            )
        } else {
            let store = match std::env::var_os("ROAM_CONFIG") {
                Some(path) => ProfileStore::at(path),
                None => ProfileStore::default_store()?,
            };
            let home = std::env::var_os("ROAM_ROOT")
                .map(PathBuf::from)
                .or_else(roam_core::dirs::home)
                .ok_or_else(|| anyhow!("找不到用户目录"))?
                .canonicalize()?;
            (store, home)
        };
        Ok(Self {
            transfers: TransferEngine::new(rt.clone(), 4),
            rt,
            store,
            home,
            temp,
            demo,
            page: Mutex::default(),
            sessions: Mutex::default(),
            local_roots: Mutex::default(),
            listings: Mutex::default(),
            serial: AtomicU64::new(1),
            edit: AsyncMutex::new(()),
        })
    }
    fn serial(&self) -> u64 {
        self.serial.fetch_add(1, Ordering::Relaxed)
    }
    fn session(&self, id: &str) -> Result<Vfs> {
        self.sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow!("请重新连接存储位置"))
    }
    async fn run(&self, q: &Json) -> Result<Json> {
        let op = field(q, "op")?;
        match op {
            "init" | "connections" | "save" | "remove" | "connect" | "test" | "edit" => {
                self.profile(q, op).await
            }
            "shutdown" => {
                self.transfers.cancel_all();
                for _ in 0..100 {
                    if !self.transfers.is_active() {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
                Ok(Json::Null)
            }
            "tasks" | "task" => self.tasks(q, op),
            "more" | "stop" => self.batch(q, op).await,
            _ => {
                let fs = self.session(field(q, "id")?)?;
                let path = relative(field(q, "path")?)?;
                if op == "preview" {
                    self.preview(&fs, path, q).await
                } else {
                    self.files(fs, path, op, q).await
                }
            }
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // Also cover host reloads that dispose the workspace without a quit request.
        self.transfers.cancel_all();
    }
}

#[native_module("roam-native")]
fn desktop(registry: &mut Registry) {
    registry.class::<Workspace>();
}

/// A single session shared by the file browser and the transfer window.
#[class]
#[derive(Default)]
pub struct Workspace {
    session: Arc<OnceCell<Session>>,
}

#[class]
impl Workspace {
    /// Create a workspace. The first request initializes its storage session.
    pub fn new() -> Self {
        Self::default()
    }

    /// Run file operations on Roam's Tokio pool, never on the UI thread.
    pub fn request(&self, input: Json) -> Later<Json> {
        let session = self.session.clone();
        Later::new(async move {
            dispatch(session, input).await.map_err(|err| {
                err.downcast_ref::<roam_core::Error>()
                    .map(|e| e.user_message().to_string())
                    .unwrap_or_else(|| err.to_string())
            })
        })
    }
}

async fn dispatch(session: Arc<OnceCell<Session>>, input: Json) -> Result<Json> {
    Rt::new()?
        .handle()
        .spawn(async move {
            let workspace = session
                .get_or_try_init(|| async {
                    ensure!(input["op"] == "init", "请先初始化");
                    Session::new(input["demo"] == true)
                })
                .await?;
            workspace.run(&input).await
        })
        .await
        .map_err(|_| anyhow!("后台任务中断"))?
}

#[cfg(test)]
mod tests;
