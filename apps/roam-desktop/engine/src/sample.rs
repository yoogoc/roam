use anyhow::Result;
use std::{fs, io::Write, path::Path};
use zip::{ZipWriter, write::SimpleFileOptions};

pub fn populate(path: &Path) -> Result<()> {
    for name in [
        "mac/桌面",
        "mac/下载/设计稿",
        "mac/文稿",
        "mac/图片",
        "cloud/发布包",
        "archive/团队共享",
    ] {
        fs::create_dir_all(path.join(name))?;
    }
    for i in 1..=36 {
        fs::create_dir_all(path.join(format!("cloud/素材库/相册 {i:02}")))?;
    }
    let downloads = path.join("mac/下载");
    fs::write(downloads.join(".示例"), "隐藏文件")?;
    fs::write(downloads.join("设计稿/版式说明.txt"), "主窗口布局与配色")?;
    fs::write(
        downloads.join("README.md"),
        "# Roam 桌面版\n\n这是独立的示例工作区。这里的文件可以编辑、复制和删除，退出后自动清理。\n\n## 试一试\n\n- 选中「项目清单.csv」查看表格\n- 打开「发布资源.zip」浏览压缩包\n- 复制文件，切换到「工作存储」后粘贴\n\n按空格键切换预览。",
    )?;
    fs::write(
        downloads.join("偏好设置.json"),
        r#"{"theme":"system","sidebar":{"width":276,"guides":true},"locales":["zh-CN","en-US"]}"#,
    )?;
    fs::write(path.join("cloud/发布包/v0.1.7.txt"), "Roam 0.1.7")?;
    // One second of silence for exercising the player without external media.
    let mut wav = b"RIFF".to_vec();
    wav.extend(16_036u32.to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(8_000u32.to_le_bytes());
    wav.extend(16_000u32.to_le_bytes());
    wav.extend(b"\x02\0\x10\0data");
    wav.extend(16_000u32.to_le_bytes());
    wav.resize(16_044, 0);
    fs::write(path.join("cloud/发布包/静音样本.wav"), wav)?;
    let csv = "项目,状态,数量\n桌面界面,已完成,12\n资源整理,进行中,6\n功能验证,进行中,24\n";
    fs::write(path.join("archive/团队共享/项目清单.csv"), csv)?;
    fs::write(downloads.join("项目清单.csv"), csv)?;
    let mut zip = ZipWriter::new(fs::File::create(downloads.join("发布资源.zip"))?);
    for (file, text) in [
        ("说明/安装指南.md", "# 安装指南\n"),
        ("说明/版本记录.txt", "0.1.7"),
        ("清单.csv", csv),
    ] {
        zip.start_file(file, SimpleFileOptions::default())?;
        zip.write_all(text.as_bytes())?;
    }
    zip.finish()?;
    Ok(())
}
