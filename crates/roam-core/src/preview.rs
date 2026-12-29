//! Deciding what, if anything, can be previewed.
//!
//! Kept out of the view layer so the rules are testable and so the size limits
//! live next to the reason for them: a preview must never pull a multi-gigabyte
//! object over the network just because someone tapped Space.

use std::collections::BTreeMap;

use crate::{DirEntry, path};

#[cfg(feature = "full-preview")]
pub mod archives;
#[cfg(feature = "full-preview")]
pub mod documents;
#[cfg(feature = "full-preview")]
pub mod media;
#[cfg(feature = "full-preview")]
mod rtf;
#[cfg(feature = "full-preview")]
pub mod structured;
#[cfg(feature = "full-preview")]
pub mod tables;
pub(crate) mod zip_directory;

/// Whole-file previews use a private staging file and never exceed this size.
pub const FILE_LIMIT: u64 = 64 * 1024 * 1024;

/// Bytes read for a text preview. Enough to see what a file is; small enough
/// that it costs one ranged request.
pub const TEXT_LIMIT: u64 = 128 * 1024;

/// Images have to be fetched whole to decode, so the ceiling is higher but
/// still bounded.
pub const IMAGE_LIMIT: u64 = 8 * 1024 * 1024;

/// Directory and archive trees stop here so a selection cannot allocate or
/// render hundreds of thousands of rows.
pub const TREE_ENTRY_LIMIT: usize = 2_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageKind {
    Png,
    Jpeg,
    Gif,
    Webp,
    Bmp,
    Svg,
    Tiff,
    Ico,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreviewKind {
    /// Plain text, rendered as-is.
    Text,
    /// Markdown, rendered with formatting.
    Markdown,
    Image(ImageKind),
    /// ZIP archive, rendered as a tree of central-directory entries.
    Zip,
    Archive,
    Table,
    Structured,
    Pdf,
    Document,
    Audio,
    Video,
    /// Nothing useful to show. Carries the reason, which is displayed.
    None(&'static str),
}

const IMAGE_EXTENSIONS: &[(&str, ImageKind)] = &[
    ("png", ImageKind::Png),
    ("jpg", ImageKind::Jpeg),
    ("jpeg", ImageKind::Jpeg),
    ("gif", ImageKind::Gif),
    ("webp", ImageKind::Webp),
    ("bmp", ImageKind::Bmp),
    ("svg", ImageKind::Svg),
    ("tif", ImageKind::Tiff),
    ("tiff", ImageKind::Tiff),
    ("ico", ImageKind::Ico),
];

/// Extensions worth reading as text. Anything not listed and not a known binary
/// is still attempted as text, with a NUL-byte check as the backstop.
const TEXT_EXTENSIONS: &[&str] = &[
    "txt",
    "log",
    "json",
    "yaml",
    "yml",
    "toml",
    "ini",
    "conf",
    "cfg",
    "csv",
    "tsv",
    "xml",
    "html",
    "htm",
    "css",
    "js",
    "ts",
    "jsx",
    "tsx",
    "rs",
    "go",
    "py",
    "rb",
    "java",
    "kt",
    "swift",
    "c",
    "h",
    "cpp",
    "hpp",
    "cs",
    "sh",
    "bash",
    "zsh",
    "fish",
    "sql",
    "graphql",
    "proto",
    "lock",
    "gitignore",
    "dockerfile",
    "makefile",
    "env",
];

/// Extensions that are definitely not worth rendering as text.
const BINARY_EXTENSIONS: &[&str] = &[
    "gz", "bz2", "xz", "zst", "7z", "rar", "tar", "pdf", "mp3", "mp4", "mov", "avi", "mkv", "flac",
    "wav", "ogg", "webm", "so", "dylib", "dll", "exe", "bin", "dmg", "iso", "parquet", "sqlite",
    "db", "woff", "woff2", "ttf", "otf", "psd", "sketch", "class", "pyc", "o", "a",
];

fn extension(name: &str) -> String {
    match name.rfind('.') {
        // A leading dot is part of the name, not an extension separator, so
        // `.gitignore` has no extension — it is matched by name below instead.
        Some(0) | None => String::new(),
        Some(ix) => name[ix + 1..].to_lowercase(),
    }
}

/// What to show for `name`, given its size when known.
pub fn classify(name: &str, size: Option<u64>) -> PreviewKind {
    let ext = extension(name);
    let lower = name.to_lowercase();

    if let Some((_, kind)) = IMAGE_EXTENSIONS.iter().find(|(e, _)| *e == ext) {
        return match size {
            Some(bytes) if bytes > IMAGE_LIMIT => PreviewKind::None("图片过大，暂不预览"),
            _ => PreviewKind::Image(*kind),
        };
    }

    if ext == "md" || ext == "markdown" {
        return PreviewKind::Markdown;
    }

    if ext == "zip" {
        return PreviewKind::Zip;
    }

    let kind = if [
        "csv", "tsv", "parquet", "parq", "xlsx", "xls", "xlsb", "ods", "jsonl", "ndjson", "sqlite",
        "sqlite3", "db", "duckdb", "ddb", "avro", "arrow", "arrows", "feather",
    ]
    .contains(&ext.as_str())
    {
        Some(PreviewKind::Table)
    } else if ["json", "xml", "yaml", "yml", "toml"].contains(&ext.as_str()) {
        Some(PreviewKind::Structured)
    } else if ext == "pdf" {
        Some(PreviewKind::Pdf)
    } else if ["docx", "odt", "rtf", "pptx"].contains(&ext.as_str()) {
        Some(PreviewKind::Document)
    } else if ["mp3", "wav", "flac", "ogg", "m4a"].contains(&ext.as_str()) {
        Some(PreviewKind::Audio)
    } else if ["mp4", "mov", "webm", "mkv"].contains(&ext.as_str()) {
        Some(PreviewKind::Video)
    } else if ["tar", "tgz", "7z"].contains(&ext.as_str())
        || [".tar.gz", ".tar.bz2", ".tar.xz"]
            .iter()
            .any(|suffix| lower.ends_with(suffix))
    {
        Some(PreviewKind::Archive)
    } else {
        None
    };
    if let Some(kind) = kind {
        return if size.is_some_and(|size| size > FILE_LIMIT) {
            PreviewKind::None("文件超过 64 MiB，暂不预览")
        } else {
            kind
        };
    }

    if BINARY_EXTENSIONS.contains(&ext.as_str()) {
        return PreviewKind::None("二进制文件，暂不预览");
    }

    // Dotfiles and extensionless names like `Makefile` are text in practice.
    if ext.is_empty() {
        let stem = lower.trim_start_matches('.');
        if TEXT_EXTENSIONS.contains(&stem) || lower.starts_with('.') {
            return PreviewKind::Text;
        }
    }

    if ext.is_empty() || TEXT_EXTENSIONS.contains(&ext.as_str()) {
        return PreviewKind::Text;
    }

    // Unknown extension: try it as text. `looks_binary` catches the mistake once
    // the bytes arrive, which beats refusing to preview anything unfamiliar.
    PreviewKind::Text
}

/// A NUL byte in the first block is the classic "this is not text" signal.
///
/// The backstop for `classify` guessing Text on an unknown extension: better to
/// say "binary" after looking than to render a screen of mojibake.
pub fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8192).any(|&b| b == 0)
}

/// How many prefix bytes to request for `kind`; zero means metadata ranges.
pub fn read_limit(kind: &PreviewKind) -> u64 {
    match kind {
        PreviewKind::Image(_) => IMAGE_LIMIT + 1,
        // ZIP has a dedicated metadata-range path, never a prefix download.
        PreviewKind::Zip => 0,
        PreviewKind::Table
        | PreviewKind::Structured
        | PreviewKind::Pdf
        | PreviewKind::Document
        | PreviewKind::Audio
        | PreviewKind::Video
        | PreviewKind::Archive => FILE_LIMIT + 1,
        _ => TEXT_LIMIT,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreePreview {
    /// Text export, also useful for copying a directory structure.
    pub body: String,
    /// Preorder rows for a native tree view, excluding the selected root.
    pub entries: Vec<TreePreviewEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreePreviewEntry {
    pub name: String,
    pub depth: usize,
    pub is_dir: bool,
}

#[derive(Default)]
struct TreeNode {
    directory: bool,
    children: BTreeMap<String, TreeNode>,
}

impl TreeNode {
    fn insert(&mut self, components: &[String], directory: bool) {
        let mut node = self;
        for (ix, component) in components.iter().enumerate() {
            node = node.children.entry(component.clone()).or_default();
            if ix + 1 < components.len() || directory {
                node.directory = true;
            }
        }
    }
}

fn clean_component(component: &str) -> String {
    component
        .chars()
        .map(|ch| if ch.is_control() { '�' } else { ch })
        .collect()
}

fn slash_components(value: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    for component in value.split('/').filter(|part| !part.is_empty()) {
        match component {
            "." => continue,
            ".." => return None,
            _ => out.push(clean_component(component)),
        }
    }
    (!out.is_empty()).then_some(out)
}

fn render_children(
    node: &TreeNode,
    prefix: &str,
    out: &mut String,
    entries: &mut Vec<TreePreviewEntry>,
    depth: usize,
) {
    let mut children: Vec<_> = node.children.iter().collect();
    children.sort_by(|(left_name, left), (right_name, right)| {
        right
            .directory
            .cmp(&left.directory)
            .then_with(|| left_name.to_lowercase().cmp(&right_name.to_lowercase()))
            .then_with(|| left_name.cmp(right_name))
    });

    let last_ix = children.len().saturating_sub(1);
    for (ix, (name, child)) in children.into_iter().enumerate() {
        let last = ix == last_ix;
        entries.push(TreePreviewEntry {
            name: name.clone(),
            depth,
            is_dir: child.directory,
        });
        out.push_str(prefix);
        out.push_str(if last { "└── " } else { "├── " });
        out.push_str(name);
        if child.directory {
            out.push('/');
        }
        out.push('\n');

        if child.directory {
            let next_prefix = format!("{prefix}{}", if last { "    " } else { "│   " });
            render_children(child, &next_prefix, out, entries, depth + 1);
        }
    }
}

fn finish_tree(root_name: &str, root: TreeNode, truncated: bool) -> TreePreview {
    let mut body = format!("{}/\n", clean_component(root_name));
    let mut entries = Vec::new();
    if root.children.is_empty() {
        body.push_str("└── （空）\n");
    } else {
        render_children(&root, "", &mut body, &mut entries, 0);
    }

    TreePreview {
        body,
        entries,
        truncated,
    }
}

/// Format entries below a selected directory as a compact tree.
pub fn directory_tree(
    root_name: &str,
    root_path: &str,
    entries: Vec<DirEntry>,
    truncated: bool,
) -> TreePreview {
    let prefix = path::as_dir(root_path);
    let mut root = TreeNode::default();

    for entry in entries {
        let Some(relative) = entry.path.strip_prefix(&prefix) else {
            continue;
        };
        if let Some(components) = slash_components(relative) {
            root.insert(&components, entry.is_dir());
        }
    }

    finish_tree(root_name, root, truncated)
}

/// Read only ZIP metadata and format it as a tree. File bodies are never
/// decompressed, so unsupported compression methods do not prevent previewing.
pub fn zip_tree(name: &str, bytes: &[u8]) -> Result<TreePreview, String> {
    zip_directory::from_bytes(name, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::io::Write;

    #[test]
    fn images_are_recognised_by_extension() {
        assert_eq!(
            classify("photo.PNG", Some(1024)),
            PreviewKind::Image(ImageKind::Png)
        );
        assert_eq!(
            classify("photo.jpeg", Some(1024)),
            PreviewKind::Image(ImageKind::Jpeg)
        );
    }

    #[test]
    fn an_oversized_image_is_refused_with_a_reason() {
        // Fetching 40 MB over the network because someone tapped Space is not a
        // preview, it is a download.
        assert_eq!(
            classify("huge.png", Some(IMAGE_LIMIT + 1)),
            PreviewKind::None("图片过大，暂不预览")
        );
    }

    #[test]
    fn an_image_of_unknown_size_is_still_attempted() {
        // Backends that omit size from a listing are common; refusing to preview
        // there would make the panel useless on those.
        assert_eq!(
            classify("photo.png", None),
            PreviewKind::Image(ImageKind::Png)
        );
    }

    #[test]
    fn markdown_is_distinguished_from_plain_text() {
        assert_eq!(classify("README.md", Some(10)), PreviewKind::Markdown);
        assert_eq!(classify("notes.txt", Some(10)), PreviewKind::Text);
    }

    #[test]
    fn known_binaries_are_refused() {
        for name in ["lib.dylib", "disk.iso", "archive.rar"] {
            assert_eq!(
                classify(name, Some(10)),
                PreviewKind::None("二进制文件，暂不预览"),
                "{name}"
            );
        }
    }

    #[test]
    fn zip_preview_is_independent_of_archive_size() {
        assert_eq!(classify("files.ZIP", Some(1024)), PreviewKind::Zip);
        assert_eq!(
            classify("huge.zip", Some(20 * 1024 * 1024 * 1024)),
            PreviewKind::Zip
        );
        assert_eq!(read_limit(&PreviewKind::Zip), 0);
    }

    #[test]
    fn dotfiles_and_extensionless_names_are_text() {
        assert_eq!(classify(".gitignore", Some(10)), PreviewKind::Text);
        assert_eq!(classify("Makefile", Some(10)), PreviewKind::Text);
        assert_eq!(classify("LICENSE", Some(10)), PreviewKind::Text);
    }

    #[test]
    fn an_unknown_extension_is_attempted_as_text() {
        assert_eq!(classify("data.wat", Some(10)), PreviewKind::Text);
    }

    #[test]
    fn nul_bytes_mark_content_as_binary() {
        assert!(looks_binary(b"abc\0def"));
        assert!(!looks_binary(b"plain text\n"));
        assert!(!looks_binary(&[]));
    }

    #[test]
    fn a_nul_past_the_sniff_window_is_ignored() {
        // Only the first block is checked, so this stays cheap on a large read.
        let mut bytes = vec![b'a'; 9000];
        bytes.push(0);
        assert!(!looks_binary(&bytes));
    }

    #[test]
    fn read_limits_differ_by_kind() {
        assert_eq!(read_limit(&PreviewKind::Text), TEXT_LIMIT);
        assert_eq!(
            read_limit(&PreviewKind::Image(ImageKind::Png)),
            IMAGE_LIMIT + 1
        );
    }

    #[test]
    fn extended_formats_are_classified_and_bounded() {
        for (kind, names) in [
            (
                PreviewKind::Table,
                vec![
                    "a.csv",
                    "a.tsv",
                    "a.parquet",
                    "a.parq",
                    "a.xlsx",
                    "a.xls",
                    "a.xlsb",
                    "a.ods",
                    "a.jsonl",
                    "a.ndjson",
                    "a.sqlite",
                    "a.sqlite3",
                    "a.db",
                    "a.duckdb",
                    "a.ddb",
                    "a.avro",
                    "a.arrow",
                    "a.arrows",
                    "a.feather",
                ],
            ),
            (
                PreviewKind::Structured,
                vec!["a.json", "a.xml", "a.yaml", "a.yml", "a.toml"],
            ),
            (PreviewKind::Pdf, vec!["a.pdf"]),
            (
                PreviewKind::Document,
                vec!["a.docx", "a.odt", "a.rtf", "a.pptx"],
            ),
            (
                PreviewKind::Archive,
                vec![
                    "a.tar",
                    "a.tar.gz",
                    "a.tgz",
                    "a.tar.bz2",
                    "a.tar.xz",
                    "a.7z",
                ],
            ),
            (
                PreviewKind::Audio,
                vec!["a.mp3", "a.wav", "a.flac", "a.ogg", "a.m4a"],
            ),
            (
                PreviewKind::Video,
                vec!["a.mp4", "a.mov", "a.webm", "a.mkv"],
            ),
        ] {
            for name in names {
                assert_eq!(classify(name, None), kind, "{name}");
                assert!(matches!(
                    classify(name, Some(FILE_LIMIT + 1)),
                    PreviewKind::None(_)
                ));
                assert_eq!(read_limit(&kind), FILE_LIMIT + 1);
            }
        }
    }

    #[test]
    fn a_directory_is_formatted_with_directories_first() {
        let entries = vec![
            DirEntry {
                name: "notes.txt".into(),
                path: "docs/notes.txt".into(),
                kind: crate::EntryKind::File,
                size: Some(1),
                modified: None,
                etag: None,
                meta_complete: true,
            },
            DirEntry {
                name: "guides".into(),
                path: "docs/guides/".into(),
                kind: crate::EntryKind::Dir,
                size: None,
                modified: None,
                etag: None,
                meta_complete: true,
            },
            DirEntry {
                name: "start.md".into(),
                path: "docs/guides/start.md".into(),
                kind: crate::EntryKind::File,
                size: Some(1),
                modified: None,
                etag: None,
                meta_complete: true,
            },
        ];

        let tree = directory_tree("docs", "docs/", entries, false);
        assert_eq!(
            tree.body,
            "docs/\n├── guides/\n│   └── start.md\n└── notes.txt\n"
        );
        assert!(!tree.truncated);
    }

    #[test]
    fn a_zip_is_formatted_without_decompressing_file_bodies() {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        writer.add_directory("docs/", options).unwrap();
        writer.start_file("docs/readme.txt", options).unwrap();
        writer.write_all(b"hello").unwrap();
        writer.start_file("root.txt", options).unwrap();
        writer.write_all(b"root").unwrap();
        let bytes = writer.finish().unwrap().into_inner();

        let tree = zip_tree("sample.zip", &bytes).unwrap();
        assert_eq!(
            tree.body,
            "sample.zip/\n├── docs/\n│   └── readme.txt\n└── root.txt\n"
        );
        assert!(!tree.truncated);
    }

    #[test]
    fn tree_rows_preserve_names_and_match_the_sorted_hierarchy() {
        let mut root = TreeNode::default();
        root.insert(&["folder".into(), "├── actual name.json".into()], false);
        root.insert(&["z.parquet".into()], false);
        let tree = finish_tree("archive.zip", root, false);
        assert_eq!(
            tree.entries,
            vec![
                TreePreviewEntry {
                    name: "folder".into(),
                    depth: 0,
                    is_dir: true
                },
                TreePreviewEntry {
                    name: "├── actual name.json".into(),
                    depth: 1,
                    is_dir: false
                },
                TreePreviewEntry {
                    name: "z.parquet".into(),
                    depth: 0,
                    is_dir: false
                },
            ]
        );
        assert!(!tree.entries.iter().any(|entry| entry.name == "archive.zip"));
        assert!(
            finish_tree("empty", TreeNode::default(), false)
                .entries
                .is_empty()
        );
    }

    #[test]
    fn a_broken_zip_returns_a_readable_error() {
        let error = zip_tree("broken.zip", b"not a zip").unwrap_err();
        assert!(error.starts_with("无法读取 ZIP 目录："), "{error}");
    }
}
