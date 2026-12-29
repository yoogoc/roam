//! Exercise the OpenDAL S3 client over HTTP without external services.
#[path = "fixtures/zip_http.rs"]
mod zip_http;
use roam_core::Rt;

#[tokio::test]
async fn s3_zip_preview_uses_only_conditional_metadata_ranges() {
    let vfs = zip_http::vfs().await;
    // The mock rejects full GETs, missing If-Match and payload reads, and uses
    // a directory larger than the tail so a second ranged GET is mandatory.
    for name in ["large.zip", "zip64.zip", "zip64-extra.zip"] {
        let tree = vfs.read_zip_tree(name).await.unwrap();
        assert!(tree.body.contains("docs/"));
        assert!(tree.body.contains("file-0000.txt"));
        assert!(tree.body.contains("file-1999.txt"));
        assert!(!tree.body.contains("file-2000.txt"));
        assert!(tree.truncated);
    }
    let changed = vfs.read_zip_tree("changed.zip").await.unwrap_err();
    assert_eq!(changed.kind(), Some(opendal::ErrorKind::ConditionNotMatch));
    assert!(vfs.read_zip_tree("short.zip").await.is_err());
}

#[tokio::test]
async fn s3_selected_zip_content_downloads_use_payload_ranges_and_etag_guards() {
    use roam_core::{TaskState, TransferEngine};
    use std::time::Duration;
    let vfs = zip_http::vfs().await;
    async fn wait(engine: &TransferEngine) {
        tokio::time::timeout(Duration::from_secs(10), async {
            while engine.is_active() {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .unwrap();
    }
    for archive in ["members.zip", "members64.zip"] {
        let out = tempfile::tempdir().unwrap();
        let plans = vfs
            .plan_zip_download(archive, "folder", true, out.path().into())
            .await
            .unwrap();
        let engine = TransferEngine::new(Rt::from_current().unwrap(), 4);
        engine.enqueue_download_group("folder", plans);
        wait(&engine).await;
        assert!(
            engine
                .snapshot()
                .iter()
                .all(|task| task.state == TaskState::Done),
            "{:?}",
            engine.snapshot()
        );
        assert_eq!(
            std::fs::read(out.path().join("folder/stored.txt")).unwrap(),
            b"stored content"
        );
        assert_eq!(
            std::fs::read(out.path().join("folder/nested/deflated.txt")).unwrap(),
            b"deflated content\n".repeat(100)
        );
        assert!(out.path().join("folder/empty").is_dir());
        assert!(!out.path().join("outside.txt").exists());
    }
    for archive in ["members-changed.zip", "members-badcrc.zip"] {
        let failed = tempfile::tempdir().unwrap();
        let plans = vfs
            .plan_zip_download(archive, "folder/stored.txt", false, failed.path().into())
            .await
            .unwrap();
        let engine = TransferEngine::new(Rt::from_current().unwrap(), 4);
        engine.enqueue_all(plans);
        wait(&engine).await;
        assert!(matches!(engine.snapshot()[0].state, TaskState::Failed(_)));
        assert_eq!(std::fs::read_dir(failed.path()).unwrap().count(), 0);
    }
}
