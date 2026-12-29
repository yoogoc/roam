use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use roam_core::{
    ImageKind, PreviewKind as Kind, path,
    preview::{self, documents, structured, tables},
};

fn decode<T>(v: Result<T, String>) -> Result<T> {
    v.map_err(|e| anyhow!(e))
}
fn image(bytes: &[u8], mime: &str) -> String {
    format!("data:image/{mime};base64,{}", STANDARD.encode(bytes))
}
fn audio_metadata(file: &std::path::Path) -> Option<String> {
    use symphonia::core::{io::MediaSourceStream, probe::Hint};
    let stream = MediaSourceStream::new(
        Box::new(std::fs::File::open(file).ok()?),
        Default::default(),
    );
    let mut hint = Hint::new();
    hint.with_extension(file.extension()?.to_str()?);
    let source = symphonia::default::get_probe()
        .format(&hint, stream, &Default::default(), &Default::default())
        .ok()?;
    let info = &source.format.default_track()?.codec_params;
    Some(format!(
        "{} Hz · {} 声道",
        info.sample_rate?,
        info.channels?.count()
    ))
}
fn tree(t: preview::TreePreview, zip: bool) -> Json {
    let mut parts: Vec<String> = vec![];
    let rows = t
        .entries
        .iter()
        .map(|entry| {
            parts.truncate(entry.depth);
            parts.push(entry.name.clone());
            json!({"name":entry.name,"depth":entry.depth,"dir":entry.is_dir,"path":parts.join("/")})
        })
        .collect::<Vec<_>>();
    json!({"kind":"tree","rows":rows,"body":t.body,"zip":zip,"truncated":t.truncated})
}
fn flatten(node: &structured::Node, depth: usize, out: &mut Vec<Json>) {
    if out.len() >= preview::TREE_ENTRY_LIMIT {
        return;
    }
    out.push(json!({"name":node.label,"dir":!node.children.is_empty(),"depth":depth}));
    for child in &node.children {
        flatten(child, depth + 1, out)
    }
}
pub enum Reader {
    Table(tables::SharedTable),
    Book(documents::DocumentPreview),
    Pages(documents::PagedImage),
}
impl Reader {
    fn render(&self, q: &Json) -> Result<Json> {
        let index = q["page"].as_u64().unwrap_or_default() as usize;
        match self {
            Self::Pages(p) => {
                let zoom = q["zoom"].as_f64().unwrap_or(1.).clamp(0.5, 3.) as f32;
                let png = decode(p.render(index, zoom))?;
                Ok(
                    json!({"kind":"pages","image":image(&png,"png"),"pages":p.count,"truncated":p.truncated}),
                )
            }
            Self::Book(d) => {
                let page = d
                    .pages
                    .get(index)
                    .ok_or_else(|| anyhow!("找不到所选页面"))?;
                let images = page
                    .images
                    .iter()
                    .filter_map(|b| documents::thumbnail(b).ok())
                    .map(|b| image(&b, "png"))
                    .collect::<Vec<_>>();
                Ok(
                    json!({"kind":"document","body":page.markdown,"images":images,"pages":d.pages.len(),"truncated":d.truncated}),
                )
            }
            Self::Table(t) => {
                let t = t.lock().map_err(|_| anyhow!("无法打开数据表"))?;
                let sort = q["column"]
                    .as_u64()
                    .map(|v| (v as usize, q["descending"] != true));
                let source = q["source"].as_u64().unwrap_or_default() as usize;
                let page = decode(t.page(source, index * tables::PAGE_SIZE, sort))?;
                Ok(
                    json!({"kind":"table","sources":t.sources,"columns":page.columns,"data":page.rows,"more":page.more,
                    "offset":page.offset,"truncated":page.sampled}),
                )
            }
        }
    }
}

impl Session {
    pub async fn preview(&self, fs: &Vfs, path: &str, q: &Json) -> Result<Json> {
        if let Some(token) = q["token"].as_u64() {
            let page = self
                .page
                .lock()
                .unwrap()
                .as_ref()
                .filter(|(t, _)| *t == token)
                .map(|(_, p)| p.clone());
            if let Some(page) = page {
                let request = q.clone();
                let mut output =
                    tokio::task::spawn_blocking(move || page.render(&request)).await??;
                output["token"] = json!(token);
                return Ok(output);
            }
        }
        let name = path::basename(path);
        if path.ends_with('/') {
            let (rows, short) = fs
                .list_recursive_limited(path, preview::TREE_ENTRY_LIMIT)
                .await?;
            return Ok(tree(
                preview::directory_tree(name, path, rows, short),
                false,
            ));
        }
        let version = q["version"].as_str();
        let size = if version.is_some() {
            q["size"].as_u64()
        } else {
            Some(fs.stat(path).await?.content_length())
        };
        let kind = preview::classify(name, size);
        if let Kind::None(reason) = kind {
            bail!("{reason}")
        }
        if kind == Kind::Zip && version.is_none() {
            return Ok(tree(fs.read_zip_tree(path).await?, true));
        }
        let limit = if kind == Kind::Zip {
            preview::FILE_LIMIT + 1
        } else {
            preview::read_limit(&kind)
        };
        let bytes = if let Some(v) = version {
            ensure!(
                size.is_some_and(|s| s <= preview::FILE_LIMIT),
                "此历史版本过大或大小未知，请下载后查看"
            );
            fs.read_version(path, v, limit).await?
        } else {
            fs.read_prefix(path, limit).await?
        };
        let truncated = bytes.len() as u64 >= limit;
        ensure!(
            !truncated || matches!(kind, Kind::Text | Kind::Markdown),
            "文件超出预览读取上限"
        );
        let serial = self.serial();
        let audio = self.temp.path().join(format!(
            "audio-{serial}.{}",
            name.rsplit('.').next().unwrap_or("bin")
        ));
        let name = name.to_string();
        let request = q.clone();
        let (mut value, reader) = tokio::task::spawn_blocking(move || -> Result<(Json, Option<Reader>)> {
            let mut reader = None;
            let v = match kind {
                Kind::Text | Kind::Markdown => {
                    ensure!(!preview::looks_binary(&bytes), "二进制文件，暂不预览");
                    json!({"kind":if kind==Kind::Markdown{"markdown"}else{"text"},"body":String::from_utf8_lossy(&bytes),"truncated":truncated})
                }
                Kind::Image(ImageKind::Tiff) | Kind::Pdf => {
                    reader = Some(Reader::Pages(decode(documents::PagedImage::open(bytes, kind != Kind::Pdf))?));
                    Json::Null
                }
                Kind::Image(i) => {
                    let url = match i {
                        ImageKind::Ico => image(&decode(documents::raster(&bytes))?, "png"),
                        ImageKind::Svg => image(&decode(documents::svg(&bytes))?, "png"),
                        _ => image(&bytes, &format!("{i:?}").to_lowercase()),
                    };
                    json!({"kind":"image","image":url})
                }
                Kind::Archive => tree(decode(preview::archives::tree(&name, &bytes))?, false),
                Kind::Zip => tree(decode(preview::zip_tree(&name, &bytes))?, false),
                Kind::Structured if !name.to_lowercase().ends_with(".json") || !serde_json::from_slice::<Json>(&bytes).ok().is_some_and(|v| v.as_array().is_some_and(|a| a.first().is_some_and(Json::is_object))) => {
                    let data = decode(structured::parse(&name, &bytes))?;
                    let mut rows = vec![];
                    flatten(&data.root, 0, &mut rows);
                    json!({"kind":"tree","structured":true,"rows":rows,"body":data.formatted,"truncated":data.truncated})
                }
                Kind::Table | Kind::Structured => {
                    reader = Some(Reader::Table(decode(tables::TablePreview::open(&name, &bytes))?));
                    Json::Null
                }
                Kind::Document => {
                    reader = Some(Reader::Book(decode(documents::open(&name, &bytes))?));
                    Json::Null
                }
                Kind::Audio => {
                    std::fs::write(&audio, &bytes)?;
                    json!({"kind":"audio","audio":audio,"body":audio_metadata(&audio)})
                }
                Kind::Video => {
                    let video = decode(preview::media::video(&name, &bytes))?;
                    json!({"kind":"image","image":image(&video.image,"png"),"body":video.metadata})
                }
                Kind::None(reason) => bail!("{reason}"),
            };
            let result = if let Some(r) = &reader { r.render(&request)? } else { v };
            Ok((result, reader))
        })
        .await??;
        if let Some(reader) = reader {
            value["token"] = json!(serial);
            self.page
                .lock()
                .unwrap()
                .replace((serial, Arc::new(reader)));
        }
        Ok(value)
    }
}
