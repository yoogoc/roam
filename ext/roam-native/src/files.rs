use super::*;
use roam_core::{
    DirEntry, EntryKind, TaskSnapshot, TaskState, Transfer, fmt, path,
    transfer::{self, TransferListItem},
};
use std::{io::Write, time::Duration};

fn same_file(a: &std::path::Path, b: &std::path::Path) -> bool {
    if a == b {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(left), Ok(right)) = (a.metadata(), b.metadata()) {
            return left.dev() == right.dev() && left.ino() == right.ino();
        }
    }
    matches!((a.canonicalize(),b.canonicalize()),(Ok(left),Ok(right)) if left==right)
}
fn item(path: &str, size: Option<u64>) -> Result<DirEntry> {
    ensure!(!relative(path)?.is_empty(), "不能对存储根目录执行此操作");
    Ok(DirEntry {
        name: path::basename(path).into(),
        path: path.into(),
        kind: if path.ends_with('/') {
            EntryKind::Dir
        } else {
            EntryKind::File
        },
        size,
        modified: None,
        etag: None,
        meta_complete: false,
    })
}
fn selected(q: &Json) -> Result<Vec<DirEntry>> {
    let rows = q["entries"]
        .as_array()
        .ok_or_else(|| anyhow!("未选择文件"))?;
    ensure!(!rows.is_empty(), "未选择文件");
    rows.iter()
        .map(|r| item(field(r, "path")?, r["size"].as_u64()))
        .collect()
}
fn row(e: &DirEntry) -> Json {
    json!({"path":&*e.path,"name":&*e.name,"isDir":e.is_dir(),"isFile":!e.is_dir(),
        "mode":if e.is_dir(){"dir"}else{"file"},"contentLength":e.size.unwrap_or(0),"unknown":e.size.is_none(),
        "modified":fmt::modified(e.modified),"timestamp":e.modified.map(|t|t.as_millisecond()),"complete":e.meta_complete,
        "etag":e.etag.as_deref()})
}
fn task(s: TaskSnapshot) -> Json {
    json!({"id":s.id,"name":&*s.label,"action":s.operation.label(),"state":s.state.label(),"done":s.done,"total":s.total,
        "succeeded":matches!(s.state, TaskState::Done),
        "speed":s.bytes_per_sec,"active":!s.state.is_finished(),"fraction":s.fraction(),"retry":s.retryable,
        "error":if let TaskState::Failed(e)=&s.state{Some(e)}else{None}})
}
impl Session {
    pub fn tasks(&self, q: &Json, op: &str) -> Result<Json> {
        let t = &self.transfers;
        if op == "task" {
            let id = q["task"].as_u64().unwrap_or_default();
            match field(q, "action")? {
                "retry" => {
                    t.retry(id);
                }
                "cancel" => t.cancel(id),
                "retryGroup" => {
                    t.retry_group(id);
                }
                "cancelGroup" => t.cancel_group(id),
                "clear" => t.clear_finished(),
                "cancelAll" => t.cancel_all(),
                "retryAll" => {
                    t.retry_all_failed();
                }
                _ => bail!("未知任务"),
            }
        }
        let mut rows = vec![];
        let (mut count, mut speed, mut done, mut total, mut unknown) =
            (0usize, 0u64, 0u64, 0u64, false);
        let expanded = q["expanded"].as_array();
        let watched = q["watch"].as_array();
        for entry in t.list_items() {
            let (snapshot, group) = match entry {
                TransferListItem::Task(h) => (h.snapshot(), None),
                TransferListItem::Folder(h) => {
                    let g = h.snapshot();
                    (g.task, Some((h, g.completed, g.files)))
                }
            };
            if !snapshot.state.is_finished() {
                count += 1;
                speed += snapshot.bytes_per_sec.unwrap_or_default();
                done += snapshot.done;
                if let Some(bytes) = snapshot.total {
                    total += bytes
                } else {
                    unknown = true
                }
            }
            // The browser must still learn the outcome of directory renames
            // after the transfer window has been closed.
            if q["detail"] != true && !watched.is_some_and(|ids| ids.contains(&json!(snapshot.id)))
            {
                continue;
            }
            let mut value = task(snapshot);
            if let Some((h, completed, files)) = group {
                value["files"] = json!(files);
                value["completed"] = json!(completed);
                let open = expanded.is_some_and(|ids| ids.contains(&value["id"]));
                rows.push(value);
                if open {
                    for c in h.children {
                        let mut child = task(c.snapshot());
                        child["child"] = json!(true);
                        rows.push(child);
                    }
                }
            } else {
                rows.push(value)
            }
        }
        let fraction = if total > 0 && !unknown {
            Some((done as f64 / total as f64).min(1.0))
        } else {
            None
        };
        Ok(
            json!({"rows":rows,"count":count,"speed":speed,"fraction":fraction,"revision":t.revision()}),
        )
    }

    async fn read_batch(&self, mut list: Listing) -> Result<Json> {
        let mut rows = vec![];
        let mut cursor = None;
        while let Some(batch) = list.next_batch().await {
            rows.extend(batch?.iter().filter(|e| relative(&e.path).is_ok()).map(row));
            if !rows.is_empty() {
                let token = self.serial();
                self.listings.lock().unwrap().insert(token, list);
                cursor = Some(token);
                break;
            }
        }
        Ok(json!({"rows":rows,"cursor":cursor}))
    }
    pub async fn batch(&self, q: &Json, op: &str) -> Result<Json> {
        let cursor = q["cursor"]
            .as_u64()
            .ok_or_else(|| anyhow!("缺少目录游标"))?;
        let next = self.listings.lock().unwrap().remove(&cursor);
        if op == "stop" {
            return Ok(Json::Null);
        }
        self.read_batch(next.ok_or_else(|| anyhow!("目录读取已取消"))?)
            .await
    }
    pub async fn files(&self, fs: Vfs, path: &str, op: &str, q: &Json) -> Result<Json> {
        let t = &self.transfers;
        let destination = || -> Result<PathBuf> {
            let p = PathBuf::from(field(q, "destination")?);
            ensure!(p.is_absolute() && p.is_dir(), "请选择本地目录");
            Ok(p)
        };
        match op {
            "list" => return self.read_batch(fs.list(path)).await,
            "displayPath" => {
                let roots = self.local_roots.lock().unwrap();
                return Ok(match roots.get(field(q, "id")?) {
                    Some(root) => json!(root.join(path)),
                    None => json!(path),
                });
            }
            "metadata" => {
                return Ok(Json::Array(
                    fs.fill_metadata(selected(q)?)
                        .await?
                        .iter()
                        .map(row)
                        .collect(),
                ));
            }
            "menu" => {
                return Ok(Json::Array(
                    fs.entry_menu(&item(path, None)?)
                        .iter()
                        .map(|m| {
                            json!({
                                "action":format!("{:?}",m.action),"name":m.label,"enabled":m.enabled,"reason":m.disabled_reason
                            })
                        })
                        .collect(),
                ));
            }
            "mkdir" | "rename" => {
                let name = field(q, "name")?.trim();
                path::validate_name(name).map_err(|e| anyhow!(e))?;
                let parent = if op == "mkdir" {
                    path.to_string()
                } else {
                    path::parent(path).ok_or_else(|| anyhow!("无法重命名根目录"))?
                };
                ensure!(
                    !fs.list_all(&parent).await?.iter().any(|e| &*e.name == name),
                    "目标位置已有同名项目"
                );
                if op == "mkdir" {
                    fs.create_dir(&path::join_dir(&parent, name)).await?
                } else if path.ends_with('/') {
                    let target = path::join_dir(&parent, name);
                    let job = if fs.capability().create_dir {
                        // MoveDir copies files only. Preserve empty subdirectories before the
                        // engine is allowed to remove the source, including an empty root.
                        let mut files = Vec::new();
                        let mut directories = vec![target.clone()];
                        for entry in fs.list_recursive(path).await? {
                            let suffix = relative(
                                entry
                                    .path
                                    .strip_prefix(path)
                                    .ok_or_else(|| anyhow!("目录项超出源路径"))?,
                            )?;
                            if entry.is_dir() {
                                directories.push(format!("{target}{suffix}"));
                            } else {
                                files.push(entry);
                            }
                        }
                        directories.sort();
                        for dir in directories {
                            fs.create_dir(&dir).await?;
                        }
                        Transfer::MoveDir {
                            vfs: fs,
                            from: path.into(),
                            to: target.clone().into(),
                            files: Arc::new(files),
                        }
                    } else {
                        let job = transfer::plan_move_dir(&fs, path, &target).await?;
                        ensure!(
                            !matches!(&job,Transfer::MoveDir{files,..} if files.is_empty()),
                            "此存储不支持移动空目录"
                        );
                        job
                    };
                    return Ok(
                        json!({"queued":true,"move":{"task":t.enqueue(job),"from":path,"to":target}}),
                    );
                } else {
                    fs.rename(path, &path::join_file(&parent, name)).await?
                }
            }
            "delete" => {
                ensure!(q["confirmed"] == true, "请确认删除");
                for entry in selected(q)? {
                    fs.delete(&entry).await?;
                }
            }
            "paste" | "duplicate" => {
                let from = if op == "paste" {
                    self.session(field(q, "source")?)?
                } else {
                    fs.clone()
                };
                let transfers =
                    transfer::plan_copy_entries(&from, &selected(q)?, &fs, path).await?;
                t.enqueue_all(transfers);
                return Ok(json!({"queued":true}));
            }
            "download" => {
                let dest = destination()?;
                let root = self
                    .local_roots
                    .lock()
                    .unwrap()
                    .get(field(q, "id")?)
                    .cloned();
                let mut groups = vec![];
                for entry in selected(q)? {
                    let jobs = transfer::plan_download(&fs, &entry, &dest).await?;
                    for j in &jobs {
                        if let Transfer::Download { local, remote, .. } = j {
                            relative(remote)?;
                            ensure!(local.starts_with(&dest), "无效下载目标");
                            if let Some(root) = &root {
                                ensure!(
                                    !same_file(&root.join(remote.as_ref()), local),
                                    "下载目标与源文件相同"
                                );
                            }
                        }
                    }
                    groups.push((entry, jobs));
                }
                for (entry, jobs) in groups {
                    if entry.is_dir() {
                        if jobs.is_empty() {
                            std::fs::create_dir_all(dest.join(&*entry.name))?;
                        }
                        t.enqueue_download_group(&entry.name, jobs);
                    } else {
                        t.enqueue_all(jobs);
                    }
                }
                return Ok(json!({"queued":true}));
            }
            "upload" => {
                ensure!(fs.capability().write, "此连接不支持上传");
                let paths: Vec<PathBuf> = serde_json::from_value(q["files"].clone())?;
                ensure!(paths.iter().all(|p| p.is_absolute()), "请选择本地文件");
                let vfs = fs.clone();
                let dir = path.to_string();
                let jobs =
                    tokio::task::spawn_blocking(move || transfer::plan_upload(&vfs, &paths, &dir))
                        .await?;
                ensure!(!jobs.is_empty(), "没有可上传的文件");
                if let Some(root) = self.local_roots.lock().unwrap().get(field(q, "id")?) {
                    for job in &jobs {
                        if let Transfer::Upload { local, remote, .. } = job {
                            ensure!(
                                !same_file(local, &root.join(relative(remote)?)),
                                "上传目标与源文件相同"
                            );
                        }
                    }
                }
                t.enqueue_all(jobs);
                return Ok(json!({"queued":true}));
            }
            "share" => {
                return Ok(json!(
                    fs.presign_read(path, Duration::from_secs(3600))
                        .await?
                        .ok_or_else(|| anyhow!("不支持分享"))?
                ));
            }
            "versions" => {
                return Ok(Json::Array(
                    fs.list_versions(path)
                        .await?
                        .iter()
                        .map(|v| {
                            json!({
                                "id":v.id.as_deref(),"name":v.short_id(),"deleted":v.is_delete_marker,"current":v.is_current,
                                "size":v.size,"modified":fmt::modified(v.modified)
                            })
                        })
                        .collect(),
                ));
            }
            "restore" => {
                ensure!(q["confirmed"] == true, "请确认恢复版本");
                fs.restore_version(path, field(q, "version")?).await?;
            }
            "downloadVersion" => {
                let dir = destination()?;
                let v = field(q, "version")?;
                let name = path::basename(path);
                let bytes = fs.read_version(path, v, usize::MAX as u64).await?;
                let mut out = std::fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(dir.join(format!("{name}.{}", self.serial())))?;
                out.write_all(&bytes)?;
            }
            "zipDownload" => {
                let name = field(q, "member")?;
                let jobs = fs
                    .plan_zip_download(path, name, q["directory"] == true, destination()?)
                    .await?;
                if q["directory"] == true {
                    t.enqueue_download_group(name, jobs);
                } else {
                    t.enqueue_all(jobs);
                }
                return Ok(json!({"queued":true}));
            }
            _ => bail!("未知文件操作"),
        }
        Ok(Json::Null)
    }
}
