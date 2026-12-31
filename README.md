# Roam

Roam 是基于 NSH、TSX 和 OpenDAL 的桌面文件管理器。一个窗口可以同时浏览本机、对象存储和远程文件系统。

## 本地运行

在仓库根目录执行以下命令。需要 Rust 稳定版、平台编译工具和 [NSH 0.11.1](https://github.com/longbridge/nsh/releases/tag/v0.11.1)。首次构建会编译 DuckDB 等原生依赖，需要一些时间。

```sh
nsh run
```

在 macOS 和 Linux 也可以直接执行 `./desktop`。脚本优先使用 `.nsh/toolchain/bin/nsh`，也可以通过 `NSH=/path/to/nsh` 指定可执行文件。使用项目内工具链时，请保留发行包的 `bin/` 和 `runtime/` 两个目录。[mise.toml](mise.toml) 会在启用 mise 的终端中将该工具链加入 PATH。

只想体验交互时，运行隔离的示例工作区。

```sh
nsh run Preview.tsx
```

[Preview.tsx](Preview.tsx) 每次创建三个临时目录，里面有 Markdown、CSV、JSON 和 ZIP 样本。示例中的「工作存储」和「项目归档」也使用本地文件。可以实际复制、重命名和删除。退出后自动清理。示例不自动检查更新。主动选择外部下载位置或添加真实服务时，操作会作用于所选位置。

[App.tsx](App.tsx) 打开本机主目录，使用 `profiles.toml` 保存连接。凭据以明文存放，请勿提交或分享该文件。首次启动时导入旧的快捷键和自动更新偏好，之后用 NSH Storage 保存设置。

可用 `ROAM_ROOT` 指定本机根目录，`ROAM_CONFIG` 指定独立的 `profiles.toml` 路径。

## 使用

- **标题栏与侧栏**　标签页与窗口按钮在同一行。拖动标签旁的空白区域可移动窗口，点击加号新建标签页。拖动侧栏右侧分隔线调节宽度，点击标题栏的侧栏按钮可收为图标栏或重新展开。Roam 会记住宽度和收起状态。
- **导航**　点击侧栏箭头展开目录，点击名称进入，图钉固定当前位置。多标签分别保存历史、排序、筛选、选择和隐藏文件开关。点路径栏跳到上级或直接输入目录。
- **目录右键菜单**　右键点击目录树或「常用位置」中的文件夹，可在新标签页中打开、固定或取消固定、复制路径、在该目录下新建文件夹、重命名或删除。复制本机目录会得到完整路径，远端目录会得到连接内的相对路径。重命名任务成功后，已打开的子目录和固定项会跟随新路径。删除目录需要确认，目录中的内容也会被删除。
- **连接**　通过加号添加本机、S3、GCS、Azure Blob、WebDAV、SFTP、NFSv3 和 SharePoint。右键点击「存储位置」中已保存的连接名称，或收起侧栏后右键点击连接图标，可编辑、测试或删除连接。「测试连接」会用保存的配置重新读取根目录，保留当前浏览位置。确认删除后会移除配置及对应的固定项，存储中的文件保持不变。SFTP 首次连接时核对指纹。SharePoint 证书可从系统选择器选择，也可拖入连接表单。
- **文件**　右键或点击行尾菜单查看可用操作。支持新建目录、重命名、创建副本、删除确认、路径复制和按服务能力生成分享链接。勾选或用 ⌘/Ctrl、Shift 多选，在其他连接粘贴。拖入本机文件或文件夹即可上传。
- **传输**　任务窗独立于标签页，关窗后任务继续。点侧栏底部「传输任务」查看进度、速度和分组，取消、重试或清理已结束任务。
- **预览**　选中文件后按空格。支持文本、Markdown、结构化数据、表格、图片、PDF、Office、压缩包、音频和视频缩略图。可在 ZIP 目录树里下载成员。支持版本的存储可预览、下载和恢复历史版本。视频缩略图需要本机有 `ffmpeg` 和 `ffprobe`，详见[预览格式与限制](docs/PREVIEWS.md)。
- **设置**　可切换主题、行距和快捷键。在「应用更新」里检查新版，或开启自动检查和下载。开发环境只用于调试界面，安装包通过 [NSH App Updates](https://nsh.dev/docs/app-updates/) 更新整个应用。

## 代码结构

项目采用 [NSH 的混合项目结构](https://nsh.dev/docs/project-structure/)。桌面应用以仓库根目录为入口。

| 路径 | 用途 |
| --- | --- |
| [nsh.json](nsh.json)、[nsh.lock](nsh.lock) | 应用版本、更新源、平台资源和 NSH 模块 |
| [App.tsx](App.tsx)、[Preview.tsx](Preview.tsx) | 正式入口和隔离示例 |
| [src/](src/) | TSX 组件、导航、会话及更新逻辑 |
| [ext/roam-native/](ext/roam-native/) | 进程内的 NSH 扩展，管理连接、目录、预览和传输 |
| [crates/roam-core/](crates/roam-core/) | 存储后端、文件传输和预览 |
| [App.test.tsx](App.test.tsx)、[tests/](tests/) | 桌面交互和升级测试 |

## 验证

```sh
cargo test --workspace --locked
nsh check
nsh build
nsh test
nsh test --target macos --headless
```

最后一条仅用于 macOS。ZIP 分段读取测试自动使用回环地址，不需要云账号。其他后端的端到端测试需要本机测试服务，见 [scripts/test-backends.sh](scripts/test-backends.sh)。

详见[桌面架构](docs/DESIGN.md)、[预览支持](docs/PREVIEWS.md)和[打包与升级](docs/PACKAGING.md)。
