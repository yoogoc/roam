# Roam 桌面架构

应用采用 [NSH TSX 与 Rust 混合项目结构](https://nsh.dev/docs/project-structure/)。[App.tsx](../App.tsx) 挂载正式工作区，[Preview.tsx](../Preview.tsx) 挂载使用临时目录的工作区。两者共用组件和原生扩展。

## 窗口和导航

[Workspace.tsx](../src/Workspace.tsx) 创建主窗口和独立的传输窗口。[session.ts](../src/session.ts) 维护标签页、选择、命令、弹窗和传输状态。每个标签有独立的前进后退记录、筛选、排序及选择。关闭传输窗口后，工作区仍会跟踪未完成的任务。

[navigation.ts](../src/navigation.ts) 用连接 ID 和连接内相对路径标识位置。根目录路径为空，目录以斜杠结尾。相同连接共享打开的存储句柄。加载目录时保留请求标识，过期结果不能覆盖新目录。

[Sidebar.tsx](../src/Sidebar.tsx) 将右键点击的位置直接传给命令。连接根节点管理连接，目录节点管理文件。文件操作能力由存储后端提供。目录重命名在传输成功后更新相关子目录、标签页、导航历史、选中项和固定位置。删除需确认，受影响的标签返回上级。

## 单进程与原生扩展

打包后由 `Roam` 主进程加载 TSX 和两个原生模块。[connections.ts](../src/connections.ts) 使用 `nsh-opendal` 列举内置本机目录和示例目录。已保存的连接、传输和预览由 [roam-native](../ext/roam-native/src/lib.rs) 直接调用 `roam-core`。视频缩略图按需调用本机的 `ffprobe` 和 `ffmpeg`。

在 macOS 上执行 `nsh run` 时，进程列表会显示负责构建和热重载的 `nsh`，以及 NSH 自动命名的 `nsh-app-…-macos-host`。应用的主窗口、传输窗口和文件操作都在这个开发宿主里运行。

每个 NSH `Workspace` 持有一个会话，标签页和传输窗口共享连接、目录游标、预览和任务队列。TSX 向 `Workspace.request` 传入对象，通过 Promise 获取结果。Rust 将请求交给共享的 Tokio 线程池，预览解码和目录扫描等阻塞工作使用后台线程。用户确认退出后取消传输，最多等待五秒让任务清理临时文件。热重载释放会话时也会取消尚未完成的传输。

SFTP 使用密码登录。客户端通过 `ssh-key` 的 `rsa` 功能验证 RSA 主机签名，同时保留既有的指纹确认和 `known_hosts` 检查。`russh` 的 RSA 客户端私钥签名功能会锁定与 NSH 0.11.1 冲突的依赖，当前登录方式无需启用它。

## 配置与发布

连接写入 `profiles.toml`。启动时读取 `shortcuts.toml` 和 `updates.toml` 的兼容字段作为设置初值，NSH Storage 中的已保存设置优先。示例模式不写入正式偏好。

[Updates.tsx](../src/Updates.tsx) 通过 `nsh/updater` 检查并下载整包更新。安装前要求用户确认并重新读取工作区的传输计数。应用版本和 GitHub 更新源由 [nsh.json](../nsh.json) 定义。详见[打包与升级](PACKAGING.md)。
