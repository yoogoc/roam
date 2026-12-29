//! Local S3 range fixture. Keep the two ends of the object in memory and
//! reject reads through the gap, so a full download cannot pass as a preview.
use roam_core::{Profile, Rt, Vfs};
use std::{
    collections::HashMap,
    io::{Cursor, Write},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

const ETAG: &str = "\"roam-zip-fixture\"";

struct Object {
    payload: Vec<u8>,
    offset: u64,
    directory: Vec<u8>,
}

fn archive(members: bool, zip64: bool, extra: usize) -> Object {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    if members {
        zip.start_file("folder/stored.txt", stored).unwrap();
        zip.write_all(b"stored content").unwrap();
        zip.start_file(
            "folder/nested/deflated.txt",
            stored.compression_method(CompressionMethod::Deflated),
        )
        .unwrap();
        zip.write_all(&b"deflated content\n".repeat(100)).unwrap();
        zip.add_directory("folder/empty/", stored).unwrap();
        zip.start_file("outside.txt", stored).unwrap();
        zip.write_all(b"unselected content").unwrap();
    } else {
        for i in 0..2001 {
            zip.start_file(format!("docs/file-{i:04}.txt"), stored)
                .unwrap();
        }
    }
    let mut payload = zip.finish().unwrap().into_inner();
    let mut end = payload.split_off(payload.len() - 22);
    assert!(end.starts_with(b"PK\x05\x06"));
    let start = u32::from_le_bytes(end[16..20].try_into().unwrap()) as usize;
    let mut directory = payload.split_off(start);
    if !members {
        payload.clear();
    }
    let offset: u64 = if zip64 { 5 << 30 } else { 64 << 20 };
    if zip64 {
        let count = u16::from_le_bytes(end[10..12].try_into().unwrap()) as u64;
        let size = directory.len() as u64;
        directory.extend(b"PK\x06\x06");
        directory.extend((44 + extra as u64).to_le_bytes());
        directory.extend([45, 0, 45, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        for value in [count, count, size, offset] {
            directory.extend(value.to_le_bytes());
        }
        directory.resize(directory.len() + extra, 0);
        directory.extend(b"PK\x06\x07\0\0\0\0");
        directory.extend((offset + size).to_le_bytes());
        directory.extend(1u32.to_le_bytes());
        end[8..20].fill(0xff);
    } else {
        end[16..20].copy_from_slice(&(offset as u32).to_le_bytes());
    }
    // A maximal comment forces a separate central-directory request.
    end[20..22].copy_from_slice(&u16::MAX.to_le_bytes());
    directory.extend(end);
    directory.resize(directory.len() + u16::MAX as usize, b'x');
    Object {
        payload,
        offset,
        directory,
    }
}

async fn serve(stream: TcpStream, objects: &HashMap<&str, Object>) -> std::io::Result<()> {
    let mut io = BufReader::new(stream);
    let mut line = String::new();
    io.read_line(&mut line).await?;
    let mut fields = line.split_whitespace();
    let method = fields.next().unwrap_or_default().to_owned();
    let name = fields
        .next()
        .unwrap_or_default()
        .rsplit('/')
        .next()
        .unwrap()
        .to_owned();
    let mut range = None;
    let mut matched = false;
    loop {
        line.clear();
        if io.read_line(&mut line).await? == 0 || line.trim().is_empty() {
            break;
        }
        if let Some((header, value)) = line.split_once(':') {
            if header.eq_ignore_ascii_case("if-match") {
                matched = value.trim() == ETAG;
            } else if header.eq_ignore_ascii_case("range") {
                range = value
                    .trim()
                    .strip_prefix("bytes=")
                    .and_then(|s| s.split_once('-'))
                    .and_then(|(a, b)| Some((a.parse::<u64>().ok()?, b.parse::<u64>().ok()?)));
            }
        }
    }
    let key = match name.as_str() {
        "changed.zip" | "short.zip" => "large.zip",
        "members-changed.zip" => "members.zip",
        other => other,
    };
    let io = io.get_mut();
    let Some(object) = objects.get(key) else {
        return io
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
            .await;
    };
    let size = object.offset + object.directory.len() as u64;
    let headers = format!(
        "Connection: close\r\nETag: {ETAG}\r\nAccept-Ranges: bytes\r\nContent-Type: application/zip\r\n"
    );
    if method == "HEAD" {
        return io
            .write_all(
                format!("HTTP/1.1 200 OK\r\n{headers}Content-Length: {size}\r\n\r\n").as_bytes(),
            )
            .await;
    }
    let Some((start, end)) = range.filter(|&(a, b)| a <= b && b < size && b - a < 8 << 20) else {
        return io
            .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
            .await;
    };
    if !matched || name == "changed.zip" || (name == "members-changed.zip" && start < object.offset)
    {
        return io.write_all(b"HTTP/1.1 412 Precondition Failed\r\nConnection: close\r\n\r\n<Error><Code>PreconditionFailed</Code></Error>").await;
    }
    let (base, bytes) = if start < object.offset {
        (0, &object.payload)
    } else {
        (object.offset, &object.directory)
    };
    let Some(mut data) = bytes.get((start - base) as usize..=(end - base) as usize) else {
        return io
            .write_all(b"HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\n\r\n")
            .await;
    };
    if name == "short.zip" {
        data = &data[..data.len() - 1];
    }
    let response = format!(
        "HTTP/1.1 206 Partial Content\r\n{headers}Content-Length: {}\r\n\
         Content-Range: bytes {start}-{end}/{size}\r\n\r\n",
        data.len()
    );
    io.write_all(response.as_bytes()).await?;
    io.write_all(data).await
}

pub async fn vfs() -> Vfs {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let mut bad = archive(true, false, 0);
    bad.directory[16] ^= 1; // CRC-32 of the first central directory entry.
    let objects = HashMap::from([
        ("large.zip", archive(false, false, 0)),
        ("zip64.zip", archive(false, true, 0)),
        ("zip64-extra.zip", archive(false, true, 70_000)),
        ("members64.zip", archive(true, true, 0)),
        ("members-badcrc.zip", bad),
        ("members.zip", archive(true, false, 0)),
    ]);
    // Each test owns its Tokio runtime, including the lifetime of this listener.
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let _ = serve(stream, &objects).await;
        }
    });
    let mut profile = Profile::new("zip-fixture", "S3 ZIP fixture", "s3://bucket/");
    for (key, value) in [
        ("endpoint", endpoint.as_str()),
        ("region", "us-east-1"),
        ("access_key_id", "fixture"),
        ("secret_access_key", "fixture-secret"),
        ("enable_virtual_host_style", "false"),
    ] {
        profile.options.insert(key.into(), value.into());
    }
    Vfs::from_profile(Rt::from_current().unwrap(), &profile).unwrap()
}
