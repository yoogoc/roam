# Roam Desktop · NSH

桌面界面使用 NSH 0.11.1 和 TSX。文件操作复用 Roam 的 Rust 核心。仓库根目录的 `cargo run` 仍启动 GPUI，移动端工程独立。

## 本地运行

如果当前在仓库根目录，可直接运行 `./apps/roam-desktop/desktop`。如果在移动原型的 `apps/roam-nsh` 目录，可运行 `../roam-desktop/desktop`。两个工程使用不同的 NSH 版本，桌面启动脚本会先编译文件服务并检查 CLI 版本。

桌面版的 `nsh-opendal` 需要 [NSH 0.11.1](https://github.com/longbridge/nsh/releases/tag/v0.11.1)。准备 Rust 和当前平台的编译环境后，可直接使用 PATH 中的 0.11.1，或将对应平台的完整 NSH 发行包解压到本目录的 `.nsh/toolchain/`，保留 `bin/` 和 `runtime/`。首次运行从仓库根目录执行以下命令。

```sh
cd apps/roam-desktop
./desktop
```

已启用 mise 的交互式终端会按 [mise.toml](mise.toml) 优先查找 `.nsh/toolchain/bin/nsh`，离开桌面目录后恢复原来的 PATH。编译过文件服务后，可以在本目录直接运行 `nsh run`。如果终端此前已经停在这里，先执行一次 `cd .` 刷新环境，再用 `nsh --version` 确认是 0.11.1。没有启用 mise 或修改了 Rust 文件服务时，使用 `./desktop`。

要先试用隔离的示例工作区，在同一目录执行以下命令。

```sh
./desktop run Preview.tsx
```

[Preview.tsx](Preview.tsx) 每次创建三个临时目录，里面有 Markdown、CSV、JSON 和 ZIP 样本。示例中的「工作存储」和「项目归档」也使用本地文件。可以实际复制、重命名和删除。退出后自动清理。示例不自动检查更新。主动选择外部下载位置或添加真实服务时，操作会作用于所选位置。

[App.tsx](App.tsx) 打开本机主目录，默认共享原版的 `profiles.toml` 和 `updates.toml`。首次载入快捷键时读取原有的 `shortcuts.toml`。主题、侧栏、常用位置和后续快捷键自定义保存在 NSH Storage。避免同时用两个客户端编辑同一份连接配置。保存连接沿用原版明文凭据格式，请勿分享配置文件。

可用 `ROAM_ROOT` 指定本机根目录，`ROAM_CONFIG` 指定独立的 profiles.toml 文件路径。脚本先编译文件服务，再调用 NSH。首次编译包含 DuckDB 等原生依赖。可用 `NSH=/absolute/path/to/nsh ./desktop` 指定版本，默认优先使用项目内的 `.nsh/toolchain/bin/nsh`，再使用 PATH。

## 使用

- **导航**　点击侧栏箭头展开目录，点击名称进入，图钉固定当前位置。多标签分别保存历史、排序、筛选、选择和隐藏文件开关。点路径栏跳到上级或直接输入目录。
- **目录右键菜单**　右键点击目录树或「常用位置」中的文件夹，可在新标签页中打开、固定或取消固定、复制路径、在该目录下新建文件夹、重命名或删除。复制本机目录会得到完整路径，远端目录会得到连接内的相对路径。重命名任务成功后，已打开的子目录和固定项会跟随新路径。删除目录需要确认，目录中的内容也会被删除。
- **连接**　通过加号添加本机、S3、GCS、Azure Blob、WebDAV、SFTP、NFSv3 和 SharePoint。右键点击「存储位置」中已保存的连接名称，或收起侧栏后右键点击连接图标，可编辑、测试或删除连接。「测试连接」会用保存的配置重新读取根目录，保留当前浏览位置。确认删除后会移除配置及对应的固定项，存储中的文件保持不变。SFTP 首次连接时核对指纹。SharePoint 证书可从系统选择器选择，也可拖入连接表单。
- **文件**　右键或点击行尾菜单查看可用操作。支持新建目录、重命名、创建副本、删除确认、路径复制和按服务能力生成分享链接。勾选或用 ⌘/Ctrl、Shift 多选，在其他连接粘贴。拖入本机文件或文件夹即可上传。
- **传输**　任务窗独立于标签页，关窗后任务继续。点侧栏底部「传输任务」查看进度、速度和分组，取消、重试或清理已结束任务。
- **预览**　选中文件后按空格。支持文本、Markdown、结构化数据、表格、图片、PDF、Office、压缩包、音频和视频缩略图。可在 ZIP 目录树里下载成员。支持版本的存储可预览、下载和恢复历史版本。视频缩略图需要本机有 `ffmpeg` 和 `ffprobe`，详见[预览格式与限制](../../docs/PREVIEWS.md)。
- **设置**　可切换主题、行距和快捷键，管理更新渠道与自动检查。源码运行时通过发布页获取更新。

## 代码边界

[Workspace.tsx](src/Workspace.tsx) 组装主窗和独立任务窗。[session.ts](src/session.ts) 处理标签与命令，[navigation.ts](src/navigation.ts) 管理目录树和缓存。[connections.ts](src/connections.ts) 通过 `nsh-opendal` 列举内置本机及示例目录。保存的连接由 [roam-engine](engine/src/main.rs) 按原版服务定义打开，使用 `roam-core` 的 Vfs、流式列举、传输队列和预览器，更新由 `roam-updater` 处理。

NSH 宿主和原版 SFTP 依赖的 RSA 库版本无法在同一套 Cargo 依赖中解析。[原生桥](native/src/lib.rs) 按工作区启动一个子进程，用标准输入输出管道收发带请求编号的消息，无需网络监听。打包时需要将对应平台的 `roam-engine` 或 `roam-engine.exe` 和宿主可执行文件放在一起。`nsh build` 生成的界面包不能单独替代完整安装包。

## 验证

```sh
./desktop check
./desktop build
./desktop test
./desktop test --target macos --headless
cargo test --manifest-path engine/Cargo.toml --locked
```

[交互测试](App.test.tsx) 使用示例入口。[文件服务测试](engine/src/tests.rs) 使用临时文件和回环地址上的模拟 S3 服务，无需云账号。待验收项包括真实远端服务、Windows 和 Linux 原生宿主、签名安装及更新。文件列表已虚拟化，当前仍会在 JS 侧累积目录项，超大目录的内存与延迟需要单独测量。详见[迁移设计](../../docs/NSH_DESKTOP.md)。
