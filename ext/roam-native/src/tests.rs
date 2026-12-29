use super::*;
use std::{fs, time::Duration};

async fn init() -> Result<Session> {
    let e = Session::new(true)?;
    let cfg = e.run(&json!({"op":"init"})).await?;
    assert_eq!(cfg["services"].as_array().unwrap().len(), 8);
    for id in ["home", "cloud", "archive"] {
        e.run(&json!({"op":"connect","id":id})).await?;
    }
    Ok(e)
}

async fn finish(e: &Session) -> Result<()> {
    tokio::time::timeout(Duration::from_secs(10), async {
        while e.transfers.is_active() {
            tokio::time::sleep(Duration::from_millis(10)).await
        }
    })
    .await?;
    for task in e.transfers.snapshot() {
        assert!(matches!(task.state, roam_core::TaskState::Done), "{task:?}");
    }
    Ok(())
}

#[tokio::test]
async fn previews_and_zip_extraction() -> Result<()> {
    let e = init().await?;
    let audio = e
        .run(&json!({"op":"preview","id":"cloud","path":"发布包/静音样本.wav"}))
        .await?;
    assert_eq!(audio["body"], "8000 Hz · 1 声道");
    let preview = |path: &str| json!({"op":"preview","id":"home","path":format!("下载/{path}")});
    let mut query = preview("项目清单.csv");
    let table = e.run(&query).await?;
    assert_eq!(table["columns"][0][0], "项目");
    query["column"] = json!(2);
    query["descending"] = json!(true);
    query["token"] = table["token"].clone();
    assert_eq!(e.run(&query).await?["data"][0][2], "24");
    let data = e.run(&preview("偏好设置.json")).await?;
    assert!(data["structured"] == true && data["rows"].as_array().unwrap().len() > 2);
    let tree = e.run(&preview("发布资源.zip")).await?;
    let member = "说明/版本记录.txt";
    assert!(
        tree["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["path"] == member),
        "{tree}"
    );
    let dest = tempfile::tempdir()?;
    e.run(&json!({"op":"zipDownload","id":"home","path":"下载/发布资源.zip","member":member,"directory":false,"destination":dest.path()})).await?;
    finish(&e).await?;
    assert_eq!(
        fs::read_to_string(dest.path().join("版本记录.txt"))?,
        "0.1.7"
    );
    Ok(())
}

#[tokio::test]
async fn profiles_use_original_store_and_keep_passwords_private() -> Result<()> {
    let e = init().await?;
    let mut req = json!({"op":"save","scheme":"webdav","name":"dav","values":{"endpoint":"https://example.invalid/","username":"person","password":"fixture-only"}});
    let reply = e.run(&req).await?;
    let id = reply["id"].clone();
    let mut profiles = e.store.load()?;
    profiles[0]
        .options
        .insert("provider_option".into(), "extra-private-value".into());
    e.store.save(&profiles)?;
    let form = e.run(&json!({"op":"edit","id":id})).await?;
    assert!(!form.to_string().contains("fixture-only"));
    assert!(!form.to_string().contains("extra-private-value"));
    assert_eq!(form["values"]["username"], "person");
    req["values"] = form["values"].clone();
    req["name"] = json!("renamed");
    req["id"] = id.clone();
    e.run(&req).await?;
    let profiles = e.store.load()?;
    assert_eq!(profiles.len(), 1);
    assert_eq!(
        profiles[0].options["provider_option"],
        "extra-private-value"
    );
    assert_eq!(profiles[0].options["password"], "fixture-only");
    assert!(e.run(&json!({"op":"remove","id":id})).await.is_err());
    e.run(&json!({"op":"remove","id":id,"confirmed":true}))
        .await?;
    assert!(e.store.load()?.is_empty());
    Ok(())
}

#[tokio::test]
async fn saved_connection_test_probes_the_store_without_changing_the_session() -> Result<()> {
    let e = init().await?;
    let root = e.temp.path().join("probe");
    fs::create_dir(&root)?;
    let saved = e
        .run(&json!({
            "op":"save","name":"test folder","scheme":"fs","values":{"root":root}
        }))
        .await?;
    let id = saved["id"].as_str().unwrap();
    let probe = json!({"op":"test","id":id});
    let config = fs::read(e.store.path())?;
    e.run(&probe).await?;
    assert!(e.session(id).is_err());
    e.run(&json!({"op":"connect","id":id})).await?;
    fs::remove_dir(&root)?;
    assert!(e.run(&probe).await.is_err());
    assert!(e.session(id).is_ok());
    assert_eq!(config, fs::read(e.store.path())?);
    assert!(e.run(&json!({"op":"test","id":"home"})).await.is_err());
    Ok(())
}

#[tokio::test]
async fn transfer_folder_upload_download_and_empty_directory_preservation() -> Result<()> {
    let e = init().await?;
    let source = e.home.join("下载/设计稿");
    fs::create_dir_all(source.join("空"))?;
    let result = e
        .run(&json!({"op":"rename","id":"home","path":"下载/设计稿/","name":"归档"}))
        .await?;
    finish(&e).await?;
    assert_eq!(result["move"]["to"], "下载/归档/");
    let id = &result["move"]["task"];
    let progress = e
        .run(&json!({"op":"tasks","detail":false,"watch":[id]}))
        .await?;
    assert_eq!(progress["rows"][0]["id"], *id);
    assert_eq!(progress["rows"][0]["succeeded"], true);
    let path = e
        .run(&json!({"op":"displayPath","id":"home","path":"下载/归档/"}))
        .await?;
    assert_eq!(path, json!(e.home.join("下载/归档/")));
    let moved = e.home.join("下载/归档");
    assert!(!source.exists() && moved.join("空").is_dir());
    e.run(&json!({"op":"upload","id":"cloud","path":"发布包/","files":[moved]}))
        .await?;
    finish(&e).await?;
    let dest = tempfile::tempdir()?;
    e.run(&json!({"op":"download","id":"cloud","path":"发布包/","entries":[{"path":"发布包/归档/"}],"destination":dest.path()})).await?;
    finish(&e).await?;
    assert_eq!(
        fs::read_to_string(dest.path().join("归档/版式说明.txt"))?,
        "主窗口布局与配色"
    );
    assert!(
        e.run(&json!({"op":"tasks","detail":true})).await?["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["files"] == 1)
    );
    Ok(())
}

#[tokio::test]
async fn protect_roots_and_keep_existing_files() -> Result<()> {
    let e = init().await?;
    for path in ["/", "../", "a/../b", "a\\b", "/absolute", ""] {
        assert!(e.run(&json!({"op":"delete","id":"home","path":"","confirmed":true,"entries":[{"path":path}]})).await.is_err());
    }
    let from = "下载/README.md";
    assert!(
        e.run(&json!({"op":"delete","id":"home","path":"下载/","entries":[{"path":from}]}))
            .await
            .is_err()
    );
    assert!(
        e.run(&json!({"op":"rename","id":"home","path":from,"name":"项目清单.csv"}))
            .await
            .is_err()
    );
    let original = fs::read(e.home.join(from))?;
    e.run(&json!({"op":"duplicate","id":"home","path":"下载/","entries":[{"path":from}]}))
        .await?;
    finish(&e).await?;
    assert_eq!(fs::read(e.home.join(from))?, original);
    assert_eq!(
        fs::read_dir(e.home.join("下载"))?
            .flatten()
            .filter(|f| f.path().extension().is_some_and(|v| v == "md"))
            .count(),
        2
    );
    Ok(())
}

// A local versioned bucket. Every request has to stay inside this fixture.
#[tokio::test]
async fn object_history_preview_restore_download_and_share() -> Result<()> {
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
    };
    let e = init().await?;
    let server = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = format!("http://{}", server.local_addr()?);
    let written = Arc::new(Mutex::new(Vec::new()));
    let write_log = written.clone();
    let handler = tokio::spawn(async move {
        while let Ok((stream, _)) = server.accept().await {
            let mut conn = BufReader::new(stream);
            let mut request = String::new();
            conn.read_line(&mut request).await.unwrap();
            let mut size = 0usize;
            loop {
                let mut line = String::new();
                conn.read_line(&mut line).await.unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    size = n.trim().parse().unwrap()
                }
            }
            let mut body = vec![0; size];
            conn.read_exact(&mut body).await.unwrap();
            let response = if request.contains("versions") {
                "<ListVersionsResult><Name>bucket</Name><IsTruncated>false</IsTruncated><Version><Key>v.txt</Key><VersionId>v1</VersionId><IsLatest>false</IsLatest><LastModified>2025-01-02T00:00:00.000Z</LastModified><ETag>&quot;fixture&quot;</ETag><Size>5</Size><StorageClass>STANDARD</StorageClass></Version></ListVersionsResult>"
            } else if request.starts_with("PUT /bucket/v.txt") {
                *write_log.lock().unwrap() = body;
                ""
            } else if request.contains("versionId=v1") {
                "early"
            } else {
                panic!("unexpected fixture request {request}")
            };
            let msg = format!(
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\nETag: \"fixture\"\r\n\r\n{response}",
                response.len()
            );
            conn.get_mut().write_all(msg.as_bytes()).await.unwrap();
        }
    });
    let result=e.run(&json!({"op":"save","scheme":"s3","name":"mock","values":{
        "endpoint":endpoint,"bucket":"bucket","region":"us-east-1","access_key_id":"fixture","secret_access_key":"fixture-secret"}})).await?;
    let id = &result["id"];
    e.run(&json!({"op":"connect","id":id})).await?;
    let path = e
        .run(&json!({"op":"displayPath","id":id,"path":"文档/归档/"}))
        .await?;
    assert_eq!(path, "文档/归档/");
    let op = |action: &str| json!({"op":action,"id":id,"path":"v.txt","version":"v1","size":5});
    let history = e.run(&op("versions")).await?;
    assert_eq!(history[0]["id"], "v1");
    assert_eq!(e.run(&op("preview")).await?["body"], "early");
    let url = e.run(&op("share")).await?;
    assert!(url.as_str().unwrap().starts_with(&endpoint));
    let dest = tempfile::tempdir()?;
    let mut download = op("downloadVersion");
    download["destination"] = json!(dest.path());
    e.run(&download).await?;
    assert_eq!(
        fs::read(fs::read_dir(dest.path())?.next().unwrap()?.path())?,
        b"early"
    );
    let mut restore = op("restore");
    assert!(e.run(&restore).await.is_err());
    restore["confirmed"] = json!(true);
    e.run(&restore).await?;
    assert_eq!(&*written.lock().unwrap(), b"early");
    handler.abort();
    Ok(())
}

#[tokio::test]
async fn selecting_the_source_as_destination_is_not_a_transfer() -> Result<()> {
    let e = init().await?;
    let dir = e.home.join("下载");
    let file = dir.join("README.md");
    let data = fs::read(&file)?;
    assert!(
        e.run(&json!({"op":"upload","id":"home","path":"下载/","files":[file]}))
            .await
            .is_err()
    );
    assert!(e.run(&json!({"op":"download","id":"home","path":"下载/","entries":[{"path":"下载/README.md"}],"destination":dir})).await.is_err());
    assert!(e.transfers.is_empty());
    assert_eq!(fs::read(file)?, data);
    Ok(())
}

#[tokio::test]
async fn native_requests_share_one_workspace_and_release_demo_files() -> Result<()> {
    let workspace = Workspace::new();
    let call = |input| dispatch(workspace.session.clone(), input);
    assert!(call(json!({"op":"connections"})).await.is_err());
    let init = call(json!({"op":"init","demo":true})).await?;
    let root = PathBuf::from(init["connections"][0]["local"].as_str().unwrap());
    assert!(root.is_dir());
    let (home, cloud) = tokio::join!(
        call(json!({"op":"connect","id":"home"})),
        call(json!({"op":"connect","id":"cloud"}))
    );
    home?;
    cloud?;
    let (list, preview, invalid) = tokio::join!(
        call(json!({"op":"list","id":"cloud","path":""})),
        call(json!({"op":"preview","id":"home","path":"下载/README.md"})),
        call(json!({"op":"list","id":"home","path":"../"}))
    );
    assert!(!list?["rows"].as_array().unwrap().is_empty());
    assert!(
        preview?["body"]
            .as_str()
            .is_some_and(|body| !body.is_empty())
    );
    assert!(invalid.is_err());
    assert_eq!(call(json!({"op":"tasks"})).await?["count"], 0);
    call(json!({"op":"shutdown"})).await?;
    drop(workspace);
    assert!(!root.exists());
    Ok(())
}
