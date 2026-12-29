# Roam 桌面版迁移设计

**提案 · 2026-12-28**　基线为 0.1.7 加当前工作区的 ZIP 成员下载等改动。目标是用 NSH 替换桌面 GPUI Kit 界面，保留全部桌面工作流。先在 macOS 验证，Windows 和 Linux 沿用同一套业务代码，分别验收原生交互与安装包。移动端保留独立入口。

## 当前实现

[NSH 桌面工程与运行说明](../apps/roam-desktop/README.md)包含主窗口、统一目录树、多标签、文件列表、连接编辑、传输窗口、预览、对象版本、设置和更新。正式入口复用原版连接配置。示例与自动化测试使用独立临时目录。

目前 NSH 宿主和 Roam 的 SFTP 客户端对 RSA 库的版本要求冲突。为保留原有服务和认证实现，[原生桥](../apps/roam-desktop/native/src/lib.rs)用私有管道调用 [roam-engine](../apps/roam-desktop/engine/src/main.rs)，两者各自锁定依赖。内置本机和示例目录的列举直接使用 `nsh-opendal`，保存的连接及文件操作使用引擎内的 `roam-core`。标签、筛选和选择由 TSX 侧管理。

**下文为目标设计和验收条件。** 单进程共享 Operator、Rust 目录快照和正式发行切换尚未落地。当前 NSH List 已虚拟化，目录数据仍在 JS 侧聚合。仓库原有桌面入口和发行任务保持不变。

## 1. 先跑通一条真实工作流

用户在 S3 标签打开一个 5 GiB 的 ZIP64，展开目录，把一个子目录下载到本机。下载开始后，用户在 S3 勾选另一批文件，复制并切到 WebDAV 标签粘贴。用户关闭源标签和传输窗口，稍后重新打开传输窗口，仍能看到两批任务和各自的结果。

这条流程决定了三个边界。

1. **标签保存浏览状态，应用持有传输任务。** 切换标签保留目录、排序、筛选、选择、滚动和预览位置。关标签停止该页的浏览和预览，已入队的任务持有独立的源、目标引用。
2. **每次连接只构造一次 Operator。** Rust 负责凭据、根目录、认证和网络策略。由此派生 Roam 的 `Vfs` 和供 `nsh-opendal` 使用的受限只读句柄。二者指向同一后端实例。
3. **大目录、文件流和解码都留在 Rust。** TSX 负责交互，只接收必要的显示内容、计数、错误和任务状态。保留现有的取消、限流、重试和数据完整性处理。

这次不改存储配置格式、不切换更新渠道，也不把 移动原型 的“完整列举后每次取 256 行”作为桌面大目录方案。新增 R2、OSS、网盘等连接可单独排期。

## 2. 桌面交互

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Roam          [ 本机 · 下载 ]  [ S3 · 发布包 ]  [ WebDAV · 归档 ]   +  │
├──────────────┬──────────────────────────────────────────────────────────┤
│ 常用位置   ☆ │  ←  →  ↑   工作存储 / releases / 2026     筛选   预览   │
│   发布包     ├────────────────────────────────────┬─────────────────────┤
│   团队共享   │  □   名称 ↑       大小    修改时间 │ 内容     信息   版本│
│ 存储位置   + │  □   assets/                       │                     │
│ ▸ 本机       │  ☑   release.zip  5 GiB            │ release.zip         │
│ ▾ 工作存储   │  □   checksums.txt                 │   ▾ macos/       ↓  │
│   ▾ releases │                                    │       Roam.dmg   ↓  │
│     2026     │                                    │   ▸ windows/     ↓  │
│ ▸ 项目归档   │                                    │                     │
│              ├────────────────────────────────────┴─────────────────────┤
│ 传输任务  设置│  已选 1 项       复制    批量下载    清除选择             │
└──────────────┴──────────────────────────────────────────────────────────┘
```

- **主窗口**沿用 1180 × 760 初始尺寸。左侧是可折叠的存储树，中间是文件表，右侧是可调宽度的检查器。空间不足时先收起检查器，再折叠侧栏，不挤掉文件名。浅色、深色和原有服务图标延续。
- **选择与焦点分开**。单击聚焦，双击或 Enter 进入目录。空格切换预览。复选框、⌘/Ctrl 和 Shift 做批选。排序保持选择，筛选去掉不可见选择，换目录清空。全选只选当前筛选结果，列举尚未结束时明确显示“已加载”。快捷键只在对应焦点生效，输入框的复制、粘贴与删除由文本控件处理。
- **同一个命令入口**供工具栏、右键、应用菜单、快捷键和拖放使用。保留禁用原因。例如 S3 不支持文件原地改名时禁用重命名，目录改名按复制后删除的移动任务展示。目录删除确认写明连接、路径和递归范围，版本化存储提示历史版本的行为。
- **检查器**默认展示内容。信息页按需读取大小、类型、修改时间、ETag 等，未知大小显示“—”。支持版本列表时才开放版本操作。版本预览、下载和恢复绑定准确的版本 ID，删除标记不能当作可读内容。恢复前确认目标和影响。
- **传输窗口**使用独立的 `Window`，首次入队自动打开，再次入队复用。侧栏始终可重开。展示总进度、速度、分组明细、取消、重试和清理已结束任务。总量未知时只显示已传字节。关窗只停渲染，任务继续。保留关标签、退出确认和至少一个标签的约束。

### 侧边栏建议采用统一目录树

截图中“本机”和“下载”分属两个分区，“设计稿”的图标又比父目录更靠左。建议把连接作为树根，显示为“本机 → 下载 → 设计稿”。同一层预留相同的展开箭头宽度，即使是叶子节点也保留空位。整行青绿色底和左侧短线只标记当前位置，父连接用稍重的字重标识。

| 区域 | 行为 |
| --- | --- |
| 顶部 | 保留 Roam 标识。折叠后显示连接图标，展开恢复原宽及滚动位置。建议初始宽 276 px，折叠宽 56 px，行高 35 px，逐级缩进 19 px |
| 常用位置 | 支持固定本机和远端目录，右侧标注来源。固定项只记录连接标识与相对路径。失效时提示重新定位或移除，不自动跳到其他连接的同名目录 |
| 存储位置 | 连接名右侧标注 S3、WebDAV 等类型，分区右侧的加号打开连接编辑器。点击箭头只展开或折叠，点击名称才导航。切换标签后定位该标签的路径，折叠祖先时在祖先行提示当前目录 |
| 底部 | 固定传输任务与设置入口，中间的长目录独立滚动。有任务时显示数量和总速度，只有总字节数已知才展示总体百分比。点击打开现有传输窗口 |

允许展开多个连接，但不因显示侧栏就连接所有服务。未加载的树节点第一次展开才请求子目录，失败时保留重试入口。连接节点按 profileId 区分，加载结果再校验 sessionId 和 generation。固定目录与目录树使用同一导航命令。顶部切换连接、双栏导航是备选设计，首版只需实现一种布局。

## 3. 运行时和代码分工

```mermaid
flowchart TB
    UI["NSH / TSX · 主窗口和传输窗口"]
    UI -->|"导航、选择、命令"| Bridge["roam/desktop · Rust nshm"]
    UI -->|"信息、轻量预览"| Named["nsh-opendal · OpenDAL.named"]
    Bridge --> Table["Rust 文件表 · 按可视行取值"]
    Table --> Workspace["roam-workspace · 标签、目录快照、剪贴板、任务"]
    Bridge --> Workspace
    Bridge --> Updater["roam-updater"]
    Workspace --> Vfs["roam-core · Vfs / Listing / TransferEngine / Preview"]
    Named --> Guard["按会话限制读取和有效期"]
    Guard --> Op["同一个已配置的 OpenDAL Operator"]
    Vfs --> Op
    Op --> Standard["本机 / S3 / GCS / Azure Blob / WebDAV"]
    Op --> Custom["Roam 自定义 Service · SFTP / NFSv3 / SharePoint"]
```

| 建议位置 | 从哪里迁入 | 职责 |
| --- | --- | --- |
| `apps/roam-desktop/src/` | [workspace.rs](../crates/roam-ui/src/workspace.rs)、[browser.rs](../crates/roam-ui/src/browser.rs) 及各面板 | 用 TSX 重写窗口、标签栏、导航、菜单、检查器、连接表单、设置、任务窗口及空态和错误态 |
| `apps/roam-desktop/native/` | [桌面入口](../crates/roam/src/main.rs)、[快捷键](../crates/roam-ui/src/actions.rs)、[音频](../crates/roam-ui/src/preview_audio.rs) | 可控特性的原生宿主、注册两个模块、文件表组件、文件选择和拖放、系统剪贴板、媒体播放、更新入口 |
| `crates/roam-workspace/` | [delegate.rs](../crates/roam-ui/src/delegate.rs)、[file_clipboard.rs](../crates/roam-ui/src/file_clipboard.rs)、浏览器与传输面板的非视图代码 | 无界面依赖的会话、导航历史、选择和命令校验、任务订阅、缓存失效，供两个桌面入口在迁移期复用 |
| [roam-core](../crates/roam-core/src/lib.rs) | 现有实现 | 接入 OpenDAL 0.60，保留配置、适配器、目录模型、传输、预览和错误恢复。核心无需依赖 NSH |
| [roam-updater](../crates/roam-updater/src/lib.rs) | 现有实现 | 保持签名校验、安装助手及渠道选择。应用层重新接入检查和安装界面 |

优先采用 [NSH 原生桌面宿主](https://github.com/longbridge/nsh/blob/v0.11.1/website/docs/platforms.md)，在各平台使用 AppKit、Win32、GTK 4。主窗和任务窗属于[同一个引擎](https://github.com/longbridge/nsh/blob/v0.11.1/website/modules/nsh-desktop.md)，共享应用对象。主窗设置 `closeOnPress: false`，单独接入退出请求。Linux 额外保留窗口内菜单和快捷键入口。文件夹选择使用 `FileDialog.openFolder`，取消返回后直接结束。大文件拖入只传本地路径，文件承诺等没有路径的来源先暂存再计划上传。

### nsh-opendal 具体承担什么

| 调用 | 入口 | 选择依据 |
| --- | --- | --- |
| 当前文件详情、小型普通文本与图片 | TSX 存储适配器调用 `OpenDAL.named`、`stat(path)`、`read(path, { offset, length, ifMatch })` | 直接复用标准绑定的二进制和错误映射。预览类型、限额和对象版本由 Rust 决定 |
| 流式目录、目录树、批量元数据补齐 | `Vfs::list`、`list_dirs`、`fill_metadata` | [绑定的 list](https://github.com/Xuanwo/nsh-opendal/blob/8fb5ffd09fda787286901e0e58340748f46bfb8c/src/storage.rs#L952-L988) 等待结果向量再返回，`limit` 和 `startAfter` 不能保证所有后端提供可取消的分页流 |
| 新建、重命名、复制、移动、递归删除、分享 | Rust 命令服务调用 `Vfs` 或 `TransferEngine` | 统一处理确认、目标冲突、后台任务、带期限链接和缓存失效。界面不直接调用 `removeAll` |
| 历史版本、复杂预览、ZIP 成员下载 | Rust 调用 `list_versions`、`read_version`、`restore_version`、`read_zip_tree` 和 `plan_zip_download` | [绑定接口](https://github.com/Xuanwo/nsh-opendal/blob/8fb5ffd09fda787286901e0e58340748f46bfb8c/nsh-api/types/nsh-opendal.d.ts) 支持读取指定版本，未提供枚举、恢复及解压任务 |

**一个读请求只走一条路径。** [0.0.2 的读取代码](https://github.com/Xuanwo/nsh-opendal/blob/8fb5ffd09fda787286901e0e58340748f46bfb8c/src/storage.rs#L842-L916) 可以从偏移量开始建流，在消费时按 length 截断。它限制了返回值，无法保证线上请求包含确定的结束偏移。只将已知大小且符合限额的小对象交给绑定。超长文本、大小未知、必须精确读取 Range、历史版本和需要严格取消的操作交给核心。截断文本时处理不完整的 UTF-8 尾部。

获取详情失败不影响目录。保留 `roam_core::Error` 的恢复建议，绑定错误按 `code` 归类。遇到 `EAGAIN` 且使用了对象条件时先刷新元数据，避免把对象变更当成限流反复重试。

### 连接和权限

1. 从 [Vfs::from_profile](../crates/roam-core/src/vfs.rs) 拆出 Operator 工厂，保留连接验证、服务选择和 Timeout → Retry → ConcurrentLimit 分层。先处理 SFTP 指纹，再发送凭据。保留 SharePoint 的 Graph、PFX 和令牌刷新逻辑。OneDrive 不能代替这些行为。
2. `op.clone()` 交给 `Vfs::from_operator`，另一个克隆通过**待实现**的只读适配层注册为不含真实连接名的会话别名。只开放指定范围内的 stat 和 read，按授权对象的大小及预览预算收紧底层流的读取范围，拒绝写、删除、复制和预签名。验证实际请求，不能只改能力标志。若这层尚未验证，生产环境先通过 Rust 提供受限读取。
3. 单引擎应用可使用 `register_named` 与 `unregister_named`。可注入 `EngineConfig.context` 的宿主和多引擎测试使用 [NamedOperators](https://github.com/Xuanwo/nsh-opendal/blob/8fb5ffd09fda787286901e0e58340748f46bfb8c/src/service.rs)。不要假定默认平台启动器暴露了注入点。设置 `nsh-opendal.default-features = false` 且不启用其服务特性，由 Rust 核心启用实际服务，禁止通过 `OpenDAL.open` 自行建立这些连接。连接列表来自 Roam 的服务定义。
4. 关标签或更换连接时先使读取授权失效，注销别名，释放 TSX 句柄，丢弃在途结果。已取得的 `Storage` 持有克隆，注销只会阻止再次查找。任务保留自己的 `Vfs`。删除配置时关闭对应会话、清除剪贴板引用并回到本机，对未结束任务给出明确处置选项。
5. 连接编辑器沿用 [service.rs](../crates/roam-core/src/service.rs) 的字段定义。已保存密钥只回显“已设置”，区分保留、替换和清除，新增值提交后清空输入。保留原有 `profiles.toml` 明文存储及 Unix 权限策略。错误、日志、调试快照不输出凭据、完整配置、签名 URL 或证书内容。命名句柄仍有 `root` 属性，不能把它视作隐藏路径的安全边界。

## 4. 跨语言接口与状态

以下是拟定的应用接口，方法名不属于上游。TSX 用 NSH signals 表达视图状态。Rust 用可释放的对象持有长任务，JS 不维护第二份目录数据和任务队列。

| 对象 | 主要入口 | 生命周期 |
| --- | --- | --- |
| `Workspace` | `profiles()`、`openTab(profileId)`、`applyProfile(draft)`、`closeTab(id)` | 引擎内一份，持有配置、剪贴板、任务与更新状态 |
| `Tab` | `navigate(path)`、`back()`、`refresh()`、`setView(options)`、`selection()` | 每标签一份。换连接生成新 session，清空旧目录、历史、选择与预览 |
| `FileTable` | 属性为 tabId、viewRevision，回传聚焦、选择、打开和上下文菜单事件 | Rust NSH 组件。按可见行读 Rust 索引，事件携带稳定条目标识 |
| `Inspector` | `open(entryId, version?)`、`page(index)`、`close()` | 每次选择一份预览。换项增加 previewId，取消旧任务，清理临时文件、解码缓存和 Blob URL |
| `Commands` | `actions(target)`、`prepare(action, target)`、`commit(planId)`、`discard(planId)` | 无副作用地验证和规划。需确认时给 UI 返回影响范围。提交时复核目标、会话、权限，planId 只能消费一次 |
| `Transfers` | `overview()`、`rows(offset, count)`、`cancel(id)`、`retry(id)`、`clearFinished()` | 共享 [TransferEngine](../crates/roam-core/src/transfer.rs)，任务和任务组按 ID 寻址，窗口销毁不释放引擎 |

### 大目录和异步顺序

- 目录定位用 `(sessionId, relativePath)`。根为 `""`，目录以 `/` 结尾。读取和写入按后端的路径规则校验。视图排序不改变对象 key，界面不能用行号发起写操作。跨边界的 64 位 ID 使用字符串，精确计数留在 Rust。
- 导航递增 generation，释放旧 `Listing`，先显示 [ListingCache](../crates/roam-core/src/cache.rs) 的快照，再后台刷新。新批次另建快照，首批到达后替换旧结果，不向旧列表追加。沿用 500 条或处理新条目时达到约 100 ms 就刷新、通道深度 8 的策略。失败保留可见内容并标注不完整，空目录和加载失败分开。
- Rust 保留 `Vec<DirEntry>` 和 `Vec<u32>` 索引。合并批次，后台更新索引，按 `(tabId, sessionId, generation, viewRevision)` 校验发布。旧导航、旧筛选和过期排序结果不得覆盖新视图，预览再比对 previewId。文件表采用 [Rust list(count, row)](https://github.com/longbridge/nsh/blob/v0.11.1/website/docs/lists.md) 和同步列宽的表头。只给 TSX 推送计数、选中项摘要、修订号和可恢复错误。
- [目录模型](../crates/roam-core/src/model.rs) 保留元数据完整性。缺失值先显示占位，按可见行优先补齐，限制并发。正在列举时不为每个对象额外发送一次 stat。导航和预览可丢弃过期工作，已开始提交的写任务只能按任务协议取消。

### 传输和预览的验收规则

| 场景 | 必须保留的行为 |
| --- | --- |
| 跨标签复制 | 系统剪贴板只存路径和标记，源 Vfs 与条目快照留在进程内。外部复制替换标记后粘贴失效。优先验证各平台自定义剪贴板格式，不支持时用原生桥接。复用 `plan_copy_entries`，同名保留副本，拒绝复制进自身或子目录 |
| 上传、下载与移动 | 选择保存目录后才入队，保留拖入上传、批量下载、空目录和文件夹分组。相同 Vfs 且支持 copy 才用服务端复制，不能仅比较 scheme。跨连接流式传输。非分块写保留 512 MiB 保护。目录移动在全部复制成功后才尝试删除源，部分失败说明目标已留下哪些文件 |
| 取消和重试 | 传输协作取消，执行 writer.abort 或临时文件清理。失败下载使用 `.roampart` 和强 ETag 续传，弱 ETag、条件不匹配或续读被拒时重新下载。任务结构依赖 revision，活跃时约 100 ms 刷新可见进度，空闲停止。结束后通知所有受影响标签和目录树失效 |
| ZIP/ZIP64 | 预览读取尾部和中央目录，8 MiB、2,000 条时提示截断。完整成员下载按所选路径重新规划，不能只复制预览行。沿用 64 MiB 索引、10 万个选中成员限制，校验路径、压缩方式、大小、ETag 和 CRC，通过后再发布文件 |
| 其他文件 | 以 [PREVIEWS.md](PREVIEWS.md) 为逐格式验收表。保留 128 KiB 文本、8 MiB 图片、结构树、Office、PDF/TIFF 分页、压缩包、DuckDB 表格与工作表、音频控制和视频缩略图。表格每页只传 200 行，视频仍按原规则调用 FFmpeg |
| 更新和兼容性 | 保留启动路径参数、Home 回退、`ROAM_CONFIG`、`profiles.toml`、证书目录、`shortcuts.toml` 和 `dev.roam.Roam` 正式标识。启动先分派 `helper_main`。有排队或运行任务时禁止安装更新。保留 [现有签名发布流程](PACKAGING.md)，不并行启用另一套 OTA |

## 5. 依赖验证

当前 Rust 文件服务使用 [OpenDAL 0.58.1](../Cargo.toml)。移动原型的原生桥 使用 NSH 0.10，锁文件和本机 CLI 都是 0.10.1。[桌面启动脚本](../apps/roam-desktop/desktop) 单独使用 NSH 0.11.1，以兼容 [nsh-opendal 0.0.2](https://docs.rs/crate/nsh-opendal/0.0.2) 所需的 NSH 0.11 和 OpenDAL 0.60。不同 OpenDAL 版本的 Operator 类型不能直接共享。

在 macOS ARM64、Rust 1.100.1 的临时工作区，用本地源码副本验证以下组合。没有更改项目的依赖或锁文件。

| 试验 | 观察 |
| --- | --- |
| 默认 `nsh-macos-app 0.11.1` 加上开启 GCS、Azure 等服务的 `nsh-opendal` | Cargo 解析失败。QuickJS 的可选 crypto 依赖与 reqsign 需要不同的 rsa 版本和特性 |
| 关闭宿主默认特性，保留 js、svg、zlib，加入当前 SFTP | `russh 0.64.1` 固定 rsa 预发布版，仍不能与 reqsign 一起解析 |
| 试用 `russh 0.65.4`，保留 ring、rsa 和 `russh-sftp 3.0.1` | 包含 SFTP、完整预览、更新器和音频依赖的锁文件解析成功。保留 Rust 侧的存储签名能力 |
| 将核心直接升级到 OpenDAL 0.60.0，暂关完整预览 | 遇到 95 条编译错误，多数来自重复的 API 变更。适配三个 Service 的 Composer、hints、copy 参数，Capability 方法与构造器、MetadataBuilder、jiff 1.x 和时间格式化后检查通过 |
| NSH Headless + QuickJS + 临时本地文件 | 通过。Rust 的 Vfs 列出文件，同一个 Operator 的克隆注册到引擎。JS 用 `OpenDAL.named` 取得 8 字节文件的大小，在偏移 5 读取 3 字节，得到 `123`。此时 `availableServices()` 为空，证明命名句柄不依赖绑定开放直接建连 |
| 开启 `full-preview` 和 `sftp` 的临时宿主依赖检查 | 全新解析拉到了 DuckDB 1.20001.0，其 Arrow 60 与直接依赖 Arrow IPC 58 的 RecordBatch 不兼容。临时把 arrow-ipc 对齐到 60.3.0 后 `cargo check` 通过。实际迁移优先保留现有锁文件的 DuckDB 1.10506.0 与 Arrow 58.4.0 组合，单独验证后再决定是否升级 |
| [scale](../crates/roam-core/tests/scale.rs) | 在适配后的核心上启用 SFTP、关闭完整预览，设置 `ROAM_SCALE_FS=1`，12 个测试全部通过。本机调试构建单次实测，10 万个磁盘文件分 200 批到达，首批约 14 ms，全部列举约 4.12 s。计时从开始列举算起，不含创建测试文件和 UI 渲染 |
| [zip_ranges](../crates/roam-core/tests/zip_ranges.rs) | 同一精简核心连接本地模拟 S3 HTTP 服务，两个测试通过。覆盖条件范围预览、成员下载、对象变化、短响应和 CRC 错误 |

这些验证覆盖了共享类型、文件读取及若干核心行为。编译探针只将 macOS runner 作为依赖，未启动原生窗口，未验证权限适配层、真实云账号、全部协议、完整预览渲染、安装包或原生交互性能。首批到达与全量列举相差约 4 秒，桌面版应在首批就显示内容。文件表和目录树都应在数据变化时重建索引，避免每帧重新遍历全部节点。

建议锁定的首轮验证组合如下。各行属于不同 crate，实际特性需以最终 Cargo 树为准。

```toml
# 桌面宿主及桥接
nsh-macos-app = { version = "=0.11.1", default-features = false, features = ["js", "svg", "zlib"] }
nsh-opendal = { version = "=0.0.2", default-features = false }

# roam-core 保留原有 services、Tokio、HTTP、限流、超时与重试特性
# 同时显式启用 opendal 的 reqsign-rustcrypto、auto-simulate，验证递归、目录与元数据行为
russh = { version = "=0.65.4", default-features = false, features = ["ring", "rsa"], optional = true }
```

NSH 的 [开发宿主默认启用可选功能](https://github.com/longbridge/nsh/blob/v0.11.1/website/docs/project-structure.md)。单靠在 `nsh.json` 里少列几个特性无法保证开发构建可用。开发和发布都应先验证同一套显式特性的 Rust runner，锁定对应的 CLI 与 bundle 格式，在 CI 检查 `cargo tree -e features`。Linux 和 Windows 需逐平台配置，不能套用 macOS 的特性清单。

## 6. 替换次序和退出条件

| 阶段 | 交付 | 通过条件 |
| --- | --- | --- |
| A　打通宿主 | 独立桌面入口和测试配置，固定 CLI、宿主和依赖版本，迁移核心 API | 真正的 macOS 窗口能加载 TSX，打开本机与模拟 S3，执行从 Vfs 列举到 named 预览的流程。拒绝越权写入、过期会话和无界读取。旧版仍可构建 |
| B　只读工作区 | 两个独立标签、目录树、历史、表头排序、筛选、多选、检查器、ZIP64 | 10 万条目录不把整表送入 JS。相同机器、发布构建对比 GPUI 的首批可见时间、筛选到显示、滚动帧耗时和峰值内存。建议 p95 延迟和峰值内存回退超过 20% 即暂停切换，先定位原因 |
| C　写入与传输 | 文件操作、系统选择器、拖入、剪贴板、独立任务窗、ZIP 成员下载 | 完成第 1 节流程。断网、取消、同名、过期 ETag、CRC 错误、窗口关闭和重试测试通过。传输成功或部分失败后相关目录能刷新 |
| D　桌面功能对齐 | 八种后端、连接编辑、指纹与证书、版本、全部预览、快捷键、主题、更新 | 迁移现有 GPUI 行为测试到纯 Rust、NSH Headless 和原生平台测试。逐项核对 [README](../README.md)、预览能力和发布流程，未验收的平台继续旧入口 |
| E　切换发行 | 候选包与旧版并行安装，完成签名、更新和回退演练 | 旧配置能无损读取，旧包能重新打开配置，安装助手能从旧版升级。通过后再切换默认构建、正式标识及发布任务，最后移除 GPUI 依赖 |

并行阶段使用独立测试标识和隔离的配置副本，禁止两个进程同时改写正式配置。共享核心升级前给旧界面补齐 capability 调用和测试适配，单独回归移动端的独立锁文件。若共享升级阻塞，先在迁移分支验证，保留原发布分支。避免为兼容两版 Operator 长期维护两套连接池。

**第一份实现建议只做阶段 A 和 B 的最小闭环**，先验证两标签、10 万条目录、S3 ZIP64、快速切换无陈旧结果以及退出时资源释放。完整替换以阶段 E 为准。
