use super::*;
use roam_core::{FieldKind, Profile, SharePointAuthMethod as Auth, profile, service};
use std::collections::BTreeMap;

// Import only the two preferences that still apply. NSH owns all future writes.
fn legacy_update_preferences(store: &ProfileStore) -> Json {
    #[derive(serde::Deserialize, serde::Serialize)]
    struct Legacy {
        auto_check: bool,
        auto_download: bool,
    }
    std::fs::read_to_string(store.path().with_file_name("updates.toml"))
        .ok()
        .and_then(|s| toml::from_str::<Legacy>(&s).ok())
        .map(|prefs| json!(prefs))
        .unwrap_or_else(|| json!({"auto_check":true,"auto_download":false}))
}

fn shortcuts(store: &ProfileStore) -> BTreeMap<String, String> {
    #[derive(serde::Deserialize)]
    struct Legacy {
        shortcuts: BTreeMap<String, String>,
    }
    std::fs::read_to_string(store.path().with_file_name("shortcuts.toml"))
        .ok()
        .and_then(|s| toml::from_str::<Legacy>(&s).ok())
        .map(|f| f.shortcuts)
        .unwrap_or_default()
}
fn services() -> Json {
    Json::Array(
        service::SERVICES
            .iter()
            .map(|s| {
                let fields = s
                    .fields
                    .iter()
                    .map(|f| {
                        let mut value = json!({"key":f.key,"name":f.label,"secret":f.is_secret(),"hint":f.hint,
                "required":f.required,"path":matches!(f.kind,FieldKind::Path),"default":f.default_value()});
                        if let FieldKind::Toggle { on, off } = f.kind {
                            value["on"] = json!(on);
                            value["off"] = json!(off)
                        }
                        if s.scheme == "sharepoint" {
                            value["methods"] = json!(Auth::ALL.iter().filter(|a| a.includes_field(f.key)).map(|a| a.as_str()).collect::<Vec<_>>());
                        }
                        value
                    })
                    .collect::<Vec<_>>();
                json!({"scheme":s.scheme,"name":s.label,"fields":fields})
            })
            .collect(),
    )
}
fn build(q: &Json, profiles: &[Profile]) -> Result<Profile> {
    let name = field(q, "name")?.trim();
    ensure!(!name.is_empty(), "请填写连接名称");
    let scheme = field(q, "scheme")?;
    let mut values: BTreeMap<String, String> = serde_json::from_value(q["values"].clone())?;
    let old = if let Some(id) = q["id"].as_str() {
        Some(
            profiles
                .iter()
                .find(|p| format!("saved:{}", p.id) == id)
                .ok_or_else(|| anyhow!("连接已移除"))?,
        )
    } else {
        None
    };
    if let Some(p) = old.filter(|p| p.scheme() == scheme) {
        for key in p.secret_keys() {
            if values.get(key).is_none_or(|v| v.is_empty())
                && let Some(v) = p.options.get(key)
            {
                values.insert(key.into(), v.clone());
            }
        }
    }
    if scheme == "sharepoint"
        && let Some(method) = Auth::ALL
            .iter()
            .find(|m| Some(m.as_str()) == values.get("auth_method").map(String::as_str))
    {
        values.retain(|key, _| key == "auth_method" || method.includes_field(key));
    }
    let id = old.map(|p| p.id.clone()).unwrap_or_else(|| {
        profile::unique_id(
            name,
            &profiles.iter().map(|p| p.id.clone()).collect::<Vec<_>>(),
        )
    });
    let mut profile = service::build_profile(id, name.into(), scheme, &values)?;
    if let Some(old) = old.filter(|p| p.scheme() == scheme) {
        for (k, v) in &old.options {
            if service::for_scheme(scheme).unwrap().field(k).is_none()
                && !k.starts_with("certificate_")
            {
                profile.options.insert(k.clone(), v.clone());
            }
        }
    }
    Ok(profile)
}
impl Session {
    pub fn catalog(&self) -> Result<Json> {
        let mut rows = vec![json!({"id":"home","kind":"fs","name":"本机","local":self.home})];
        if self.demo {
            rows.push(json!({"id":"cloud","kind":"s3","name":"工作存储","local":self.temp.path().join("cloud")}));
            rows.push(json!({"id":"archive","kind":"webdav","name":"项目归档","local":self.temp.path().join("archive")}));
        }
        for p in self.store.load()? {
            rows.push(json!({"id":format!("saved:{}",p.id),"kind":p.scheme(),"name":p.name}));
        }
        Ok(Json::Array(rows))
    }
    pub async fn profile(&self, q: &Json, op: &str) -> Result<Json> {
        if op == "init" {
            let (connections, warning) = match self.catalog() {
                Ok(v) => (v, None),
                Err(_) => (
                    json!([{"id":"home","kind":"fs","name":"本机","local":self.home}]),
                    Some("连接配置读取失败，请检查 profiles.toml"),
                ),
            };
            return Ok(
                json!({"connections":connections,"services":services(),"warning":warning,"version":env!("CARGO_PKG_VERSION"),
                "shortcuts":shortcuts(&self.store),"updates":legacy_update_preferences(&self.store),"demo":self.demo}),
            );
        }
        if op == "connections" {
            return self.catalog();
        }
        let id = q["id"].as_str().unwrap_or("");
        if op == "connect" {
            if self.sessions.lock().unwrap().contains_key(id) {
                return Ok(json!({}));
            }
            let root = if id == "home" {
                Some(self.home.clone())
            } else if self.demo && matches!(id, "archive" | "cloud") {
                Some(self.temp.path().join(id))
            } else {
                None
            };
            if let Some(root) = root {
                let fs = Vfs::local(self.rt.clone(), root.to_string_lossy())?;
                self.local_roots.lock().unwrap().insert(id.into(), root);
                self.sessions.lock().unwrap().insert(id.into(), fs);
                return Ok(json!({}));
            }
        }
        let _guard = self.edit.lock().await;
        let mut profiles = self.store.load()?;
        let find = |p: &Profile| format!("saved:{}", p.id) == id;
        // The editor tests a draft. The sidebar sends only an ID so a new
        // operator can probe the stored configuration without exporting secrets.
        let mut p = if op == "save" || (op == "test" && q.get("values").is_some()) {
            build(q, &profiles)?
        } else {
            profiles
                .iter()
                .find(|p| find(p))
                .cloned()
                .ok_or_else(|| anyhow!("连接不存在"))?
        };
        if op == "edit" {
            let mut values = service::field_values(&p);
            // Profiles can contain provider options the desktop form doesn't own.
            // Preserve them on the Rust side, even if their sensitivity is unknown.
            let schema = service::for_scheme(p.scheme()).ok_or_else(|| anyhow!("未知连接类型"))?;
            values.retain(|k, _| schema.field(k).is_some_and(|f| !f.is_secret()));
            let secrets: Vec<_> = p
                .secret_keys()
                .into_iter()
                .filter(|k| p.options.contains_key(*k))
                .collect();
            if p.scheme() == "sharepoint" {
                values.insert(
                    "auth_method".into(),
                    Auth::from_profile(&p)?.as_str().into(),
                );
            }
            return Ok(json!({"values":values,"secrets":secrets}));
        }
        if op == "remove" {
            ensure!(q["confirmed"] == true, "请确认移除连接");
            profiles.retain(|p| !find(p));
            self.store.save(&profiles)?;
            self.sessions.lock().unwrap().remove(id);
            self.local_roots.lock().unwrap().remove(id);
            return self.catalog();
        }
        if op == "save" {
            let changed = p.id.clone();
            let import = p.scheme() == "sharepoint" && Auth::from_profile(&p)? == Auth::Certificate;
            if let Some(old) = profiles.iter_mut().find(|old| old.id == changed) {
                *old = p
            } else {
                profiles.push(p)
            }
            if import {
                self.store
                    .save_importing_certificate(profiles, &changed, None)?;
            } else {
                self.store.save(&profiles)?;
            }
            self.sessions.lock().unwrap().remove(id);
            self.local_roots.lock().unwrap().remove(id);
            return Ok(json!({"id":format!("saved:{changed}"),"connections":self.catalog()?}));
        }
        drop(_guard);
        if p.scheme() == "sftp"
            && let Some(key) = Vfs::check_sftp_host(self.rt.clone(), p.clone()).await?
        {
            if q["trust"] != key.fingerprint {
                return Ok(
                    json!({"fingerprint":key.fingerprint,"server":format!("{}:{}",key.server,key.port)}),
                );
            }
            p.options.insert("host_key".into(), key.fingerprint);
            if op == "connect" {
                let _guard = self.edit.lock().await;
                ensure!(profiles == self.store.load()?, "连接已修改，请重试");
                *profiles.iter_mut().find(|x| find(x)).unwrap() = p.clone();
                self.store.save(&profiles)?;
            }
        }
        let root = if p.scheme() == "fs" {
            let root = PathBuf::from(&service::field_values(&p)["root"]);
            ensure!(root.is_dir(), "找不到已保存的本地目录");
            Some(root)
        } else {
            None
        };
        let fs = Vfs::from_profile(self.rt.clone(), &p)?;
        if op == "test" {
            fs.list("").next_batch().await.transpose()?;
        } else {
            let _guard = self.edit.lock().await;
            ensure!(self.store.load()?.contains(&p), "连接已修改，请重新打开");
            if let Some(root) = root {
                self.local_roots.lock().unwrap().insert(id.into(), root);
            }
            self.sessions.lock().unwrap().insert(id.into(), fs);
        }
        Ok(json!({}))
    }
}
