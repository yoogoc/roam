//! One private child per desktop workspace. No TCP listener or credentials in argv.
use nsh_core::prelude::*;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
    sync::{Arc, Mutex, mpsc},
    thread,
};
use tokio::sync::oneshot;

#[native_module("roam/desktop")]
fn desktop(registry: &mut Registry) {
    registry.class::<Workspace>();
}

type Reply = oneshot::Sender<String>;
struct Pipe {
    next: u64,
    input: mpsc::Sender<(u64, String, Reply)>,
}
impl Pipe {
    fn start() -> Result<Self, String> {
        let file = if cfg!(windows) {
            "roam-engine.exe"
        } else {
            "roam-engine"
        };
        let sibling = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name(file);
        let path = if cfg!(debug_assertions) && !sibling.is_file() {
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../engine/target/debug")
                .join(file)
        } else {
            sibling
        };
        let mut cmd = Command::new(path);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("无法启动 Roam 文件服务，请先运行 ./desktop build。{e}"))?;
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel::<(u64, String, Reply)>();
        let pending = Arc::new(Mutex::new(HashMap::<u64, Reply>::new()));
        let writer = pending.clone();
        thread::spawn(move || {
            for (id, data, reply) in rx {
                writer.lock().unwrap().insert(id, reply);
                if writeln!(stdin, "{id}\t{data}").is_err() {
                    writer.lock().unwrap().clear();
                    break;
                }
            }
        });
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Some((id, body)) = line.split_once('\t') else {
                    continue;
                };
                let Ok(id) = id.parse::<u64>() else { continue };
                if let Some(reply) = pending.lock().unwrap().remove(&id) {
                    let _ = reply.send(body.to_string());
                }
            }
            pending.lock().unwrap().clear();
            let _ = child.wait();
        });
        Ok(Self { next: 0, input: tx })
    }
}
/// Owns the local file service for the main window and transfer window.
#[class]
#[derive(Default)]
pub struct Workspace {
    pipe: Option<Pipe>,
}
#[class]
impl Workspace {
    /// Create a workspace. Its first request starts the engine.
    pub fn new() -> Self {
        Self::default()
    }
    /// Send one JSON request and resolve only the response with the same ID.
    pub async fn request(this: Instance<Self>, data: String) -> Result<String, String> {
        if data.contains(['\r', '\n']) {
            return Err("无效请求".into());
        }
        let (tx, rx) = oneshot::channel();
        this.with_mut(|app| -> Result<(), String> {
            if app.pipe.is_none() {
                app.pipe = Some(Pipe::start()?);
            }
            let p = app.pipe.as_mut().unwrap();
            p.next += 1;
            p.input
                .send((p.next, data, tx))
                .map_err(|_| "文件服务已退出".to_string())
        })?;
        rx.await
            .map_err(|_| "文件服务意外退出，请重启 Roam".to_string())
    }
}
