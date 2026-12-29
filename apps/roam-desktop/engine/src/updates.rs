use super::*;
use roam_updater::{Client, Downloaded, Installation, PUBLIC_KEY, Preferences, Proxy, Release};
use std::path::Path;

pub struct Updates {
    directory: PathBuf,
    release: AsyncMutex<Option<Release>>,
    download: Mutex<Option<Arc<Downloaded>>>,
    progress: AtomicU64,
    install: Mutex<Option<roam_updater::PreparedInstall>>,
}
impl Updates {
    pub fn new(dir: &Path) -> Self {
        Self {
            directory: dir.into(),
            release: AsyncMutex::new(None),
            download: Mutex::default(),
            progress: AtomicU64::new(0),
            install: Mutex::default(),
        }
    }
    pub fn preferences(&self) -> Preferences {
        Preferences::load(&self.directory.join("updates.toml")).unwrap_or_default()
    }
    pub async fn action(&self, q: &Json, t: &TransferEngine) -> Result<Json> {
        let target = Installation::detect();
        match field(q, "action")? {
            "save" => {
                let prefs: Preferences = serde_json::from_value(q["prefs"].clone())?;
                prefs.save(&self.directory.join("updates.toml"))?;
                Ok(json!(prefs))
            }
            "progress" => Ok(json!(self.progress.load(Ordering::Relaxed))),
            "check" => {
                let mut latest = self.release.lock().await;
                let client = Client::new(Proxy::System, PUBLIC_KEY)?;
                let release = client
                    .check(
                        env!("CARGO_PKG_VERSION"),
                        self.preferences().channel,
                        &target,
                    )
                    .await?;
                let result = release.as_ref().map(|r| {
                    json!({"version":r.version.to_string(),"page":r.page.as_str(),
                    "notes":r.notes,"size":r.asset.size,"installable":target.can_install()})
                });
                *latest = release;
                self.download.lock().unwrap().take();
                Ok(json!(result))
            }
            "download" => {
                let latest = self.release.lock().await;
                let release = latest
                    .as_ref()
                    .ok_or_else(|| anyhow!("请先检查更新"))?
                    .clone();
                self.progress.store(0, Ordering::Relaxed);
                let file = Client::new(Proxy::System, PUBLIC_KEY)?
                    .download(release, self.directory.join("updates"), |n, _| {
                        self.progress.store(n, Ordering::Relaxed)
                    })
                    .await?;
                self.download.lock().unwrap().replace(Arc::new(file));
                Ok(Json::Null)
            }
            "install" => {
                ensure!(
                    q["confirmed"] == true && !t.is_active(),
                    "需要确认，且必须等待传输结束"
                );
                let download = self
                    .download
                    .lock()
                    .unwrap()
                    .clone()
                    .ok_or_else(|| anyhow!("请先下载更新"))?;
                let plan = roam_updater::prepare_install(download, target)?;
                plan.launch()?;
                self.install.lock().unwrap().replace(plan);
                Ok(Json::Null)
            }
            _ => bail!("无效更新指令"),
        }
    }
}
