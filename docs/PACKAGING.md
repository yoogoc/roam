# 桌面打包与升级

Roam 使用 [NSH 0.11.1 的桌面打包工具](https://nsh.dev/docs/packaging/)和 [NSH App Updates](https://nsh.dev/docs/app-updates/)。一次升级会替换整个应用，包括原生宿主、界面和内置的文件管理模块。

## 本地打包

在仓库根目录检查应用及其原生扩展。

```sh
nsh check
```

然后在对应平台执行一条打包命令。

| 平台 | 命令 |
| --- | --- |
| macOS | `nsh package --target macos --sign -` |
| Windows | `nsh package --target windows` |
| Linux | `nsh package --target linux --format deb` |

默认输出在 `.nsh/out/`。macOS 的 `--sign -` 用于本机验证，面向用户分发时需配置 Apple Developer ID 签名和公证。Windows 上安装 Inno Setup 后可额外生成安装程序。

NSH 会把 [roam-native](../ext/roam-native/) 和 [roam-core](../crates/roam-core/) 编译进目标平台的主程序。打包时只需使用 `nsh package`。

## 应用图标

[nsh.json](../nsh.json) 按平台选择图标。macOS 的开发宿主和安装包共用 [icon-macos.png](../assets/app-icon/icon-macos.png)，主体为 824 × 824 像素，四周各留 100 像素透明边距。其他平台继续使用 [icon-1024.png](../assets/app-icon/icon-1024.png)。

修改 [SVG 原稿](../assets/app-icon/roam-icon.svg) 后，可在仓库根目录用 librsvg 重新导出 macOS 图标。日常构建直接使用已导出的 PNG。

```sh
rsvg-convert --width 824 --height 824 --page-width 1024 --page-height 1024 \
  --left 100 --top 100 assets/app-icon/roam-icon.svg -o assets/app-icon/icon-macos.png
```

## 应用内更新

[Updates.tsx](../src/Updates.tsx) 使用 [nsh/updater](https://nsh.dev/modules/nsh-updater/) 查询 GitHub Releases 最新正式版本的 `latest.json`。源码运行不会安装更新。首次启动沿用原来的自动检查和下载偏好，后续由 NSH Storage 保存。启用自动检查后，启动五秒检查一次，之后每隔一天检查一次。

用户可以打开对应版本的 GitHub 发布页。更新清单附带说明时，面板也会显示说明。当安装目录允许替换时，面板显示下载进度，通过校验后可选择重启安装。Roam 会在确认后再次检查传输队列。系统管理或不可写的位置提供手动下载链接。

## 发布

用 `python3 scripts/release.py set X.Y.Z` 同步 [Cargo.toml](../Cargo.toml)、[Cargo.lock](../Cargo.lock)、[nsh.json](../nsh.json) 和 [nsh.lock](../nsh.lock) 中的应用及本地模块版本。

[打包工作流](../.github/workflows/package.yml) 支持手动构建和正式标签。手动运行只保存开发构建产物。推送与版本匹配的 `vX.Y.Z` 标签时，工作流先运行 CI，再按系统和处理器架构构建版本化的 NSH 归档。每个平台都会检查归档中的更新配置和主程序，macOS 及 Linux 还会检查执行权限。若 `nsh/assets/` 中夹带额外的可执行程序，检查会失败。GitHub 的草稿和预发布版本不会通过默认更新源分发。

正式发布前，使用 `nsh keygen keys/update` 在受控环境生成一对 NSH 更新密钥。在仓库的 Actions 配置中分别设置以下值。

| 名称 | 类型 | 内容 |
| --- | --- | --- |
| `NSH_UPDATE_PUBLIC_KEY` | Repository variable | `update.pub` 的完整内容 |
| `NSH_UPDATE_SECRET_KEY` | Repository secret | `update.secret` 的完整内容 |

发布脚本将公钥写入打包用的 `nsh.json`。私钥只在生成更新清单的步骤中写入临时文件。保持同一条更新链的公钥稳定，避免已安装的应用无法验证下一个版本。没有配置公钥的本地打包使用 NSH 默认的 GitHub 更新源信任方式。

发布任务用 `nsh update-manifest` 根据各平台归档生成 `latest.json` 和 `latest.json.sig`，同时将下载地址固定到当前标签。两个文件和归档作为同一 GitHub Release 的附件上传。密钥缺失或不匹配会阻止正式发布。工作流中的 macOS 临时签名仅用于生成可测试的归档，正式分发前仍需完成平台签名配置。
