//! File operations stay on Roam's Tokio runtime, independently of NSH's UI thread.
mod files;
mod previews;
mod profiles;
mod sample;
mod updates;
use anyhow::{Result, anyhow, bail, ensure};
use roam_core::{Listing, ProfileStore, Rt, TransferEngine, Vfs};
use serde_json::{Value as Json, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::{
    collections::HashMap,
    io::{BufRead, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::sync::Mutex as AsyncMutex;

struct Engine {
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
    updates: updates::Updates,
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
impl Engine {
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
        let updates = updates::Updates::new(store.path().parent().unwrap_or(temp.path()));
        Ok(Self {
            transfers: TransferEngine::new(rt.clone(), 4),
            rt,
            store,
            home,
            temp,
            demo,
            updates,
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
            "tasks" | "task" => self.tasks(q, op),
            "update" => self.updates.action(q, &self.transfers).await,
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

#[tokio::main(worker_threads = 4)]
async fn main() -> Result<()> {
    if let Some(result) = roam_updater::helper_main() {
        return result;
    }
    let mut state = None;
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        let Some((id, body)) = line.split_once('\t') else {
            continue;
        };
        let id = id.parse::<u64>()?;
        let q: Json = serde_json::from_str(body)?;
        if state.is_none() {
            ensure!(q["op"] == "init", "请先初始化");
            state = Some(Arc::new(Engine::new(q["demo"] == true)?));
        }
        let app = state.clone().unwrap();
        tokio::spawn(async move {
            let response = match tokio::spawn(async move { app.run(&q).await }).await {
                Ok(Ok(value)) => json!({"value":value}),
                Ok(Err(e)) => {
                    json!({"error":e.downcast_ref::<roam_core::Error>().map(|e|e.user_message().to_string()).unwrap_or_else(||e.to_string())})
                }
                Err(_) => json!({"error":"后台任务中断"}),
            };
            let output = response.to_string();
            let mut stdout = std::io::stdout().lock();
            let _ = writeln!(stdout, "{id}\t{output}");
            let _ = stdout.flush();
        });
    }
    if let Some(app) = state {
        app.transfers.cancel_all();
        for _ in 0..100 {
            if !app.transfers.is_active() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
