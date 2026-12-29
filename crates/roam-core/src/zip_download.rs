//! Extract a selected ZIP member using central metadata and ranged payload reads.
//! Output is streamed, CRC-checked and published without overwriting files.
use crate::{
    Error, Result, Vfs, path,
    preview::zip_directory,
    transfer::{TaskProgress, Transfer},
};
use futures::TryStreamExt;
use opendal::Operator;
use std::{
    collections::HashMap,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::mpsc;

const INDEX_LIMIT: u64 = 64 * 1024 * 1024;
const MEMBER_LIMIT: usize = 100_000;

/// A validated central-directory member; offsets are absolute in the source.
#[derive(Clone, Debug)]
pub struct ZipMember {
    pub path: Arc<str>,
    pub is_dir: bool,
    pub size: u64,
    compressed: u64,
    offset: u64,
    method: u16,
    crc: u32,
    raw_name: Arc<[u8]>,
}
/// Shared fingerprint and payload bounds for every job in one extraction plan.
#[derive(Debug)]
pub struct ZipSource {
    pub(crate) archive: Arc<str>,
    etag: Option<String>,
    directory: u64,
    size: u64,
}

fn invalid() -> Error {
    Error::Config("ZIP 目录或文件数据损坏".into())
}
fn local(error: impl std::fmt::Display) -> Error {
    Error::Config(format!("无法保存 ZIP 内容：{error}"))
}
fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap())
}
fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}
fn display_path(name: &str) -> Option<String> {
    if name.starts_with('/') || name.contains(['\\', '\0', ':']) {
        return None;
    }
    let mut parts = Vec::new();
    for part in name
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
    {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if part == ".."
            || part.ends_with([' ', '.'])
            || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && matches!(stem.as_bytes()[3], b'1'..=b'9'))
        {
            return None;
        }
        parts.push(
            part.chars()
                .map(|ch| if ch.is_control() { '�' } else { ch })
                .collect::<String>(),
        );
    }
    if parts.is_empty() || parts.len() > 128 {
        return None;
    }
    Some(parts.join("/"))
}
fn member(record: &[u8], base: u64) -> Result<ZipMember> {
    let names = usize::from(u16_at(record, 28));
    let extras = usize::from(u16_at(record, 30));
    let mut metadata = record.to_vec();
    metadata.extend_from_slice(b"PK\x05\x06\0\0\0\0\x01\0\x01\0");
    metadata.extend_from_slice(&(record.len() as u32).to_le_bytes());
    metadata.extend_from_slice(&[0; 6]);
    let archive = zip::ZipArchive::new(Cursor::new(metadata)).map_err(|_| invalid())?;
    let name = archive.file_names().next().ok_or_else(invalid)?;
    let decoded =
        display_path(name).ok_or_else(|| Error::Config("ZIP 含有不安全的文件路径".into()))?;
    if u16_at(record, 8) & 1 != 0 {
        return Err(Error::Unsupported("暂不支持下载加密 ZIP 中的内容".into()));
    }
    let method = u16_at(record, 10);
    if !matches!(method, 0 | 8) {
        return Err(Error::Unsupported(format!(
            "暂不支持此 ZIP 压缩方式：{method}"
        )));
    }
    if record[5] == 3 && (u32_at(record, 38) >> 16) & 0o170000 == 0o120000 {
        return Err(Error::Unsupported("暂不支持下载 ZIP 中的符号链接".into()));
    }
    let mut size = u64::from(u32_at(record, 24));
    let mut compressed = u64::from(u32_at(record, 20));
    let mut offset = u64::from(u32_at(record, 42));
    let mut disk = u32::from(u16_at(record, 34));
    let mut extra = &record[46 + names..46 + names + extras];
    let mut found64 = false;
    while extra.len() >= 4 {
        let length = usize::from(u16_at(extra, 2));
        let field = extra.get(4..4 + length).ok_or_else(invalid)?;
        if u16_at(extra, 0) == 1 {
            let mut at = 0;
            for value in [&mut size, &mut compressed, &mut offset] {
                if *value == u64::from(u32::MAX) {
                    *value = u64::from_le_bytes(
                        field
                            .get(at..at + 8)
                            .ok_or_else(invalid)?
                            .try_into()
                            .unwrap(),
                    );
                    at += 8;
                }
            }
            if disk == u32::from(u16::MAX) {
                disk = u32::from_le_bytes(
                    field
                        .get(at..at + 4)
                        .ok_or_else(invalid)?
                        .try_into()
                        .unwrap(),
                );
            }
            found64 = true;
        }
        extra = &extra[4 + length..];
    }
    if disk != 0 || (!found64 && [size, compressed, offset].contains(&u64::from(u32::MAX))) {
        return Err(invalid());
    }
    if method == 0 && compressed != size {
        return Err(invalid());
    }
    Ok(ZipMember {
        path: decoded.into(),
        is_dir: name.ends_with('/'),
        size,
        compressed,
        offset: offset.checked_add(base).ok_or_else(invalid)?,
        method,
        crc: u32_at(record, 16),
        raw_name: Arc::from(&record[46..46 + names]),
    })
}

fn selected_members(
    bytes: &[u8],
    entries: u64,
    base: u64,
    selection: &str,
    directory: bool,
) -> Result<Vec<ZipMember>> {
    let mut at = 0;
    let mut selected = Vec::new();
    let mut paths: HashMap<String, bool> = HashMap::new();
    for _ in 0..entries {
        let header = bytes.get(at..at + 46).ok_or_else(invalid)?;
        if !header.starts_with(b"PK\x01\x02") {
            return Err(invalid());
        }
        let end = at
            + 46
            + usize::from(u16_at(header, 28))
            + usize::from(u16_at(header, 30))
            + usize::from(u16_at(header, 32));
        let record = bytes.get(at..end).ok_or_else(invalid)?;
        // Decode names independently so unrelated encrypted/unsupported members
        // do not prevent downloading a supported selection.
        let mut metadata = record.to_vec();
        metadata.extend_from_slice(b"PK\x05\x06\0\0\0\0\x01\0\x01\0");
        metadata.extend_from_slice(&(record.len() as u32).to_le_bytes());
        metadata.extend_from_slice(&[0; 6]);
        let archive = zip::ZipArchive::new(Cursor::new(metadata)).map_err(|_| invalid())?;
        let raw = archive.file_names().next().ok_or_else(invalid)?;
        let candidate = display_path(raw);
        let matches = candidate.as_deref().is_some_and(|p| {
            p == selection
                || (directory
                    && p.strip_prefix(selection)
                        .is_some_and(|rest| rest.starts_with('/')))
        });
        if matches {
            let m = member(record, base)?;
            if !directory && m.is_dir {
                return Err(invalid());
            }
            let key = m.path.to_lowercase();
            if let Some(previous_dir) = paths.insert(key.clone(), m.is_dir) {
                if !previous_dir || !m.is_dir {
                    return Err(Error::Config(
                        "ZIP 存在重名路径，无法安全下载所选内容".into(),
                    ));
                }
            } else {
                selected.push(m);
            }
            if selected.len() > MEMBER_LIMIT {
                return Err(Error::Unsupported(
                    "所选 ZIP 目录超过 100,000 项，暂不支持下载".into(),
                ));
            }
        } else if candidate.is_none()
            && (raw == selection || raw.starts_with(&format!("{selection}/")))
        {
            return Err(Error::Config("所选 ZIP 目录含有不安全的文件路径".into()));
        }
        at = end;
    }
    let mut spellings: HashMap<String, String> = HashMap::new();
    for entry in &selected {
        let mut prefix = String::new();
        for component in entry.path.split('/') {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(component);
            if let Some(previous) = spellings.insert(prefix.to_lowercase(), prefix.clone())
                && previous != prefix
            {
                return Err(Error::Config("ZIP 存在大小写冲突的目录或文件名".into()));
            }
        }
        let mut parent = path::parent(&entry.path);
        while let Some(value) = parent.filter(|s| !s.is_empty()) {
            if paths.get(&value.trim_end_matches('/').to_lowercase()) == Some(&false) {
                return Err(invalid());
            }
            parent = path::parent(value.trim_end_matches('/'));
        }
    }
    if selected.is_empty() {
        return Err(Error::Config("ZIP 中已找不到所选内容，请刷新预览".into()));
    }
    Ok(selected)
}

pub(crate) async fn plan(
    vfs: Vfs,
    op: Operator,
    archive: String,
    selection: String,
    directory: bool,
    destination: PathBuf,
) -> Result<Vec<Transfer>> {
    if display_path(&selection).as_deref() != Some(selection.as_str()) {
        return Err(invalid());
    }
    let index = zip_directory::index(&op, &archive).await?;
    if index.directory.size > INDEX_LIMIT {
        return Err(Error::Unsupported(
            "ZIP 目录索引超过 64 MiB，无法完整下载所选内容".into(),
        ));
    }
    let bytes = zip_directory::read_range(
        &op,
        &archive,
        index.directory.offset..index.directory.offset + index.directory.size,
        index.etag.as_deref(),
    )
    .await?;
    let count = index.directory.entries;
    let base = index.directory.base;
    let source = Arc::new(ZipSource {
        archive: archive.into(),
        etag: index.etag,
        directory: index.directory.offset,
        size: index.size,
    });
    tokio::task::spawn_blocking(move || {
        let members = selected_members(&bytes, count, base, &selection, directory)?;
        members.iter().try_fold(0u64, |sum, member| {
            sum.checked_add(member.size).ok_or_else(invalid)
        })?;
        let root = std::fs::canonicalize(destination).map_err(local)?;
        let name = path::basename(&selection);
        let exists = |name: &str| std::fs::symlink_metadata(root.join(name)).is_ok();
        let chosen = if exists(name) {
            path::duplicate_name_with(name, exists)
        } else {
            name.to_owned()
        };
        let target = root.join(chosen);
        Ok(members
            .into_iter()
            .map(|member| {
                let local = if directory {
                    let suffix = member
                        .path
                        .strip_prefix(selection.as_str())
                        .unwrap()
                        .trim_start_matches('/');
                    if suffix.is_empty() {
                        target.clone()
                    } else {
                        target.join(suffix)
                    }
                } else {
                    target.clone()
                };
                Transfer::ZipDownload {
                    vfs: vfs.clone(),
                    source: source.clone(),
                    member: Arc::new(member),
                    root: root.clone(),
                    local,
                }
            })
            .collect())
    })
    .await?
}

fn ensure_directory(root: &Path, directory: &Path) -> Result<()> {
    let relative = directory.strip_prefix(root).map_err(local)?;
    let mut current = root.to_path_buf();
    for part in relative.components() {
        if !matches!(part, std::path::Component::Normal(_)) {
            return Err(invalid());
        }
        current.push(part);
        match std::fs::create_dir(&current) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let meta = std::fs::symlink_metadata(&current).map_err(local)?;
                if !meta.is_dir() || meta.file_type().is_symlink() {
                    return Err(Error::Config(
                        "下载路径包含符号链接或非目录，已停止解压".into(),
                    ));
                }
            }
            Err(error) => return Err(local(error)),
        }
    }
    Ok(())
}

struct CompressedInput {
    rx: mpsc::Receiver<Vec<u8>>,
    buffer: Cursor<Vec<u8>>,
    progress: Arc<TaskProgress>,
}
impl Read for CompressedInput {
    fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
        self.progress.check().map_err(std::io::Error::other)?;
        if output.is_empty() {
            return Ok(0);
        }
        loop {
            let count = self.buffer.read(output)?;
            if count > 0 {
                return Ok(count);
            }
            match self.rx.blocking_recv() {
                Some(bytes) => self.buffer = Cursor::new(bytes),
                None => return Ok(0),
            }
        }
    }
}

pub(crate) async fn download(
    op: Operator,
    source: Arc<ZipSource>,
    member: Arc<ZipMember>,
    root: PathBuf,
    output: PathBuf,
    progress: Arc<TaskProgress>,
) -> Result<()> {
    progress.check()?;
    if member.is_dir {
        return tokio::task::spawn_blocking(move || {
            progress.check()?;
            ensure_directory(&root, &output)
        })
        .await?;
    }
    let fixed_end = member
        .offset
        .checked_add(30)
        .filter(|end| *end <= source.directory)
        .ok_or_else(invalid)?;
    let header = zip_directory::read_range(
        &op,
        &source.archive,
        member.offset..fixed_end,
        source.etag.as_deref(),
    )
    .await?;
    if !header.starts_with(b"PK\x03\x04")
        || u16_at(&header, 6) & 1 != 0
        || u16_at(&header, 8) != member.method
    {
        return Err(invalid());
    }
    let name_end = fixed_end
        .checked_add(u64::from(u16_at(&header, 26)))
        .ok_or_else(invalid)?;
    let start = name_end
        .checked_add(u64::from(u16_at(&header, 28)))
        .ok_or_else(invalid)?;
    let end = start
        .checked_add(member.compressed)
        .filter(|end| *end <= source.directory && *end <= source.size)
        .ok_or_else(invalid)?;
    let local_name = zip_directory::read_range(
        &op,
        &source.archive,
        fixed_end..name_end,
        source.etag.as_deref(),
    )
    .await?;
    if local_name.as_slice() != member.raw_name.as_ref() {
        return Err(invalid());
    }
    let (tx, rx) = mpsc::channel(2);
    let decode_member = member.clone();
    let decode_progress = progress.clone();
    let final_output = output.clone();
    let decoder = tokio::task::spawn_blocking(move || {
        ensure_directory(&root, output.parent().ok_or_else(invalid)?)?;
        let mut temporary = tempfile::Builder::new()
            .prefix(".roam-zip-")
            .tempfile_in(output.parent().unwrap())
            .map_err(local)?;
        let input = CompressedInput {
            rx,
            buffer: Cursor::new(Vec::new()),
            progress: decode_progress.clone(),
        };
        let mut reader: Box<dyn Read> = if decode_member.method == 8 {
            Box::new(flate2::read::DeflateDecoder::new(input))
        } else {
            Box::new(input)
        };
        let mut checksum = flate2::Crc::new();
        let mut done = 0u64;
        let mut buffer = vec![0; 64 * 1024];
        loop {
            decode_progress.check()?;
            let count = reader.read(&mut buffer).map_err(local)?;
            if count == 0 {
                break;
            }
            done = done
                .checked_add(count as u64)
                .filter(|size| *size <= decode_member.size)
                .ok_or_else(invalid)?;
            temporary.write_all(&buffer[..count]).map_err(local)?;
            checksum.update(&buffer[..count]);
            decode_progress.advance(count as u64);
        }
        if done != decode_member.size || checksum.sum() != decode_member.crc {
            return Err(Error::Config(
                "ZIP 文件大小或 CRC 校验失败，未保存损坏内容".into(),
            ));
        }
        decode_progress.check()?;
        temporary.as_file_mut().sync_all().map_err(local)?;
        Ok(temporary)
    });
    let network: Result<()> = async {
        if start == end {
            return Ok(());
        }
        let mut request = op.reader_with(&source.archive);
        if let Some(etag) = source.etag.as_deref() {
            request = request.if_match(etag);
        }
        let mut stream = request.await?.into_bytes_stream(start..end).await?;
        let mut read = 0;
        while let Some(chunk) = stream.try_next().await.map_err(crate::vfs::stream_err)? {
            progress.check()?;
            read += chunk.len() as u64;
            if read > member.compressed {
                return Err(invalid());
            }
            if tx.send(chunk.to_vec()).await.is_err() {
                break;
            }
        }
        if read != member.compressed {
            return Err(invalid());
        }
        Ok(())
    }
    .await;
    drop(tx);
    let decoded = decoder.await?;
    if progress.is_cancelled() {
        return Err(Error::Cancelled);
    }
    if let Err(error) = network {
        if error.kind().is_some() {
            return Err(error);
        }
        decoded?;
        return Err(error);
    }
    let temporary = decoded?;
    progress.check()?;
    tokio::task::spawn_blocking(move || {
        progress.check()?;
        temporary.persist_noclobber(final_output).map_err(local)?;
        Ok(())
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Rt, TaskState, TransferEngine};
    fn fixture(files: &[(&str, &[u8])]) -> (tempfile::TempDir, Vfs) {
        let dir = tempfile::tempdir().unwrap();
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (index, (name, body)) in files.iter().enumerate() {
            let options =
                zip::write::SimpleFileOptions::default().compression_method(if index % 2 == 0 {
                    zip::CompressionMethod::Stored
                } else {
                    zip::CompressionMethod::Deflated
                });
            if name.ends_with('/') {
                zip.add_directory(*name, options).unwrap();
            } else {
                zip.start_file(*name, options).unwrap();
                zip.write_all(body).unwrap();
            }
        }
        std::fs::write(
            dir.path().join("test.zip"),
            zip.finish().unwrap().into_inner(),
        )
        .unwrap();
        let vfs = Vfs::local(Rt::from_current().unwrap(), dir.path().to_str().unwrap()).unwrap();
        (dir, vfs)
    }
    async fn run(plans: Vec<Transfer>, group: Option<&str>) -> TransferEngine {
        let engine = TransferEngine::new(Rt::from_current().unwrap(), 4);
        if let Some(folder) = group {
            engine.enqueue_download_group(folder, plans);
        } else {
            engine.enqueue_all(plans);
        }
        tokio::time::timeout(std::time::Duration::from_secs(15), async {
            loop {
                if engine
                    .snapshot()
                    .iter()
                    .all(|task| task.state.is_finished())
                {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(2)).await;
            }
        })
        .await
        .unwrap();
        engine
    }
    #[tokio::test]
    async fn single_stored_and_deflated_members_download_without_other_entries() {
        let (_guard, vfs) = fixture(&[
            ("folder/stored.txt", b"stored"),
            ("folder/deflated.txt", b"compressed"),
            ("outside.txt", b"outside"),
        ]);
        let out = tempfile::tempdir().unwrap();
        for name in ["stored.txt", "deflated.txt"] {
            let plan = vfs
                .plan_zip_download(
                    "test.zip",
                    &format!("folder/{name}"),
                    false,
                    out.path().into(),
                )
                .await
                .unwrap();
            assert_eq!(plan.len(), 1);
            let engine = run(plan, None).await;
            assert_eq!(
                engine.snapshot()[0].state,
                TaskState::Done,
                "{:?}",
                engine.snapshot()
            );
        }
        assert_eq!(
            std::fs::read(out.path().join("stored.txt")).unwrap(),
            b"stored"
        );
        assert_eq!(
            std::fs::read(out.path().join("deflated.txt")).unwrap(),
            b"compressed"
        );
        assert!(!out.path().join("outside.txt").exists());
    }
    #[tokio::test]
    async fn folder_download_preserves_nested_paths_and_empty_directories_in_one_group() {
        let (_guard, vfs) = fixture(&[
            ("folder/a.txt", b"aaa"),
            ("folder/nested/b.txt", b"bbbb"),
            ("folder/empty/", b""),
            ("outside.txt", b"no"),
        ]);
        let out = tempfile::tempdir().unwrap();
        let plan = vfs
            .plan_zip_download("test.zip", "folder", true, out.path().into())
            .await
            .unwrap();
        let engine = run(plan, Some("folder")).await;
        assert!(
            engine
                .snapshot()
                .iter()
                .all(|task| task.state == TaskState::Done),
            "{:?}",
            engine.snapshot()
        );
        assert_eq!(
            std::fs::read(out.path().join("folder/nested/b.txt")).unwrap(),
            b"bbbb"
        );
        assert!(out.path().join("folder/empty").is_dir());
        assert!(!out.path().join("outside.txt").exists());
        assert_eq!(engine.list_items().len(), 1);
        assert_eq!(
            engine.snapshot().iter().map(|task| task.done).sum::<u64>(),
            7
        );
    }
    #[tokio::test]
    async fn full_folder_plan_includes_members_beyond_the_preview_limit() {
        let names: Vec<_> = (0..2100)
            .map(|index| format!("folder/{index:04}.txt"))
            .collect();
        let files: Vec<_> = names
            .iter()
            .map(|name| (name.as_str(), b"x".as_slice()))
            .collect();
        let (_guard, vfs) = fixture(&files);
        let preview = vfs.read_zip_tree("test.zip").await.unwrap();
        assert!(preview.truncated);
        let out = tempfile::tempdir().unwrap();
        let plan = vfs
            .plan_zip_download("test.zip", "folder", true, out.path().into())
            .await
            .unwrap();
        assert_eq!(plan.len(), 2100);
        assert!(plan.iter().any(|job| job.label().as_ref() == "2099.txt"));
    }
    #[tokio::test]
    async fn crc_failure_does_not_publish_a_file_or_leave_temporary_output() {
        let (guard, vfs) = fixture(&[("bad.txt", b"original")]);
        let path = guard.path().join("test.zip");
        let mut bytes = std::fs::read(&path).unwrap();
        let central = bytes
            .windows(4)
            .position(|bytes| bytes == b"PK\x01\x02")
            .unwrap();
        bytes[central + 16] ^= 1;
        std::fs::write(path, bytes).unwrap();
        let out = tempfile::tempdir().unwrap();
        let plan = vfs
            .plan_zip_download("test.zip", "bad.txt", false, out.path().into())
            .await
            .unwrap();
        let engine = run(plan, None).await;
        assert!(matches!(engine.snapshot()[0].state, TaskState::Failed(_)));
        assert_eq!(std::fs::read_dir(out.path()).unwrap().count(), 0);
    }
    #[tokio::test]
    async fn existing_files_are_preserved_and_a_free_name_is_used() {
        let (_guard, vfs) = fixture(&[("file.txt", b"new")]);
        let out = tempfile::tempdir().unwrap();
        std::fs::write(out.path().join("file.txt"), b"original").unwrap();
        let plan = vfs
            .plan_zip_download("test.zip", "file.txt", false, out.path().into())
            .await
            .unwrap();
        let Transfer::ZipDownload { local, .. } = &plan[0] else {
            panic!()
        };
        let target = local.clone();
        assert_ne!(target, out.path().join("file.txt"));
        assert_eq!(run(plan, None).await.snapshot()[0].state, TaskState::Done);
        assert_eq!(std::fs::read(target).unwrap(), b"new");
        assert_eq!(
            std::fs::read(out.path().join("file.txt")).unwrap(),
            b"original"
        );
    }
    #[tokio::test]
    async fn unsafe_paths_and_case_collisions_fail_before_writing() {
        for files in [
            vec![
                ("folder/a.txt", b"a".as_slice()),
                ("folder/../../evil", b"b"),
            ],
            vec![("folder/a.txt", b"a"), ("folder/A.txt", b"b")],
            vec![("folder/A/a.txt", b"a"), ("folder/a/b.txt", b"b")],
        ] {
            let (_guard, vfs) = fixture(&files);
            let out = tempfile::tempdir().unwrap();
            assert!(
                vfs.plan_zip_download("test.zip", "folder", true, out.path().into())
                    .await
                    .is_err()
            );
            assert_eq!(std::fs::read_dir(out.path()).unwrap().count(), 0);
        }
    }
    #[test]
    fn portable_paths_reject_windows_traversal_and_device_names() {
        for name in [
            "folder/.. /outside",
            "folder/../outside",
            "C:/outside",
            "folder/CON.txt",
            "folder/LPT1",
            "folder/name.",
        ] {
            assert!(display_path(name).is_none(), "{name}");
        }
        assert_eq!(display_path("folder/safe.txt").unwrap(), "folder/safe.txt");
    }

    #[test]
    fn zip64_member_sizes_and_offsets_use_all_eight_bytes() {
        let name = b"file.txt";
        let mut record = vec![0; 46];
        record[..4].copy_from_slice(b"PK\x01\x02");
        record[6..8].copy_from_slice(&45u16.to_le_bytes());
        record[20..28].fill(0xff);
        record[42..46].fill(0xff);
        record[28..30].copy_from_slice(&(name.len() as u16).to_le_bytes());
        record[30..32].copy_from_slice(&28u16.to_le_bytes());
        record.extend_from_slice(name);
        record.extend_from_slice(&[1, 0, 24, 0]);
        record.extend_from_slice(&3u64.to_le_bytes());
        record.extend_from_slice(&3u64.to_le_bytes());
        let offset = 5u64 * 1024 * 1024 * 1024;
        record.extend_from_slice(&offset.to_le_bytes());
        let member = member(&record, 17).unwrap();
        assert_eq!(member.offset, offset + 17);
        assert_eq!(member.size, 3);
        assert_eq!(member.compressed, 3);
    }
    #[tokio::test]
    async fn prepended_archives_download_using_adjusted_local_header_offsets() {
        let (guard, vfs) = fixture(&[("file.txt", b"preamble test")]);
        let file = guard.path().join("test.zip");
        let bytes = std::fs::read(&file).unwrap();
        std::fs::write(
            file,
            [b"some executable prefix".as_slice(), &bytes].concat(),
        )
        .unwrap();
        let out = tempfile::tempdir().unwrap();
        let plan = vfs
            .plan_zip_download("test.zip", "file.txt", false, out.path().into())
            .await
            .unwrap();
        assert_eq!(run(plan, None).await.snapshot()[0].state, TaskState::Done);
        assert_eq!(
            std::fs::read(out.path().join("file.txt")).unwrap(),
            b"preamble test"
        );
    }
    #[tokio::test]
    async fn encrypted_or_unsupported_members_fail_during_planning() {
        for (field, value) in [(8, 1u16), (10, 9u16)] {
            let (guard, vfs) = fixture(&[("file.txt", b"content")]);
            let file = guard.path().join("test.zip");
            let mut bytes = std::fs::read(&file).unwrap();
            let index = bytes
                .windows(4)
                .position(|bytes| bytes == b"PK\x01\x02")
                .unwrap();
            bytes[index + field..index + field + 2].copy_from_slice(&value.to_le_bytes());
            std::fs::write(file, bytes).unwrap();
            let out = tempfile::tempdir().unwrap();
            assert!(
                vfs.plan_zip_download("test.zip", "file.txt", false, out.path().into())
                    .await
                    .is_err()
            );
            assert_eq!(std::fs::read_dir(out.path()).unwrap().count(), 0);
        }
    }

    #[tokio::test]
    async fn cancelled_member_never_creates_output() {
        let (_guard, vfs) = fixture(&[("file.txt", b"body")]);
        let out = tempfile::tempdir().unwrap();
        let mut plan = vfs
            .plan_zip_download("test.zip", "file.txt", false, out.path().into())
            .await
            .unwrap();
        let Transfer::ZipDownload {
            vfs,
            source,
            member,
            root,
            local,
        } = plan.remove(0)
        else {
            panic!()
        };
        let progress = Arc::new(TaskProgress::new());
        progress.cancel();
        assert!(
            vfs.download_zip_member(source, member, root, local, progress)
                .await
                .unwrap_err()
                .is_cancelled()
        );
        assert_eq!(std::fs::read_dir(out.path()).unwrap().count(), 0);
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn a_symlink_inserted_at_the_target_is_rejected() {
        let (_guard, vfs) = fixture(&[("folder/file.txt", b"body")]);
        let out = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let plan = vfs
            .plan_zip_download("test.zip", "folder", true, out.path().into())
            .await
            .unwrap();
        std::os::unix::fs::symlink(outside.path(), out.path().join("folder")).unwrap();
        assert!(matches!(
            run(plan, None).await.snapshot()[0].state,
            TaskState::Failed(_)
        ));
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
    }
}
