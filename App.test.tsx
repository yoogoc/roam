import { expect, open, test } from "nsh/test";

const preview = () => open("./Preview.tsx", { platform: "macos", width: 960, height: 700 });

test("折叠目录保留当前位置，点击名称或右侧文件夹才导航", async () => {
  const app = await preview();
  await app.waitFor("label:打开 设计稿");
  await app.press("label:收起 下载");
  await app.waitFor("label:打开 设计稿", { state: "gone" });
  expect(app.texts()).toContain("本机 / 下载");
  await app.press("label:进入 设计稿");
  await app.waitFor("text:版式说明.txt");
  await app.waitFor("label:打开 设计稿");
  expect(app.texts()).toContain("本机 / 下载 / 设计稿");
  await app.press("label:上一级");
  await app.waitFor("text:README.md");
  await app.press("label:展开 工作存储");
  await app.waitFor("label:打开 发布包");
  expect(app.texts()).toContain("本机 / 下载");
  await app.press("label:打开 发布包");
  await app.waitFor("text:v0.1.7.txt");
});

test("固定目录和跨连接定位", async () => {
  const app = await preview();
  await app.waitFor("text:README.md");
  await app.press("id:pin");
  await app.waitFor("label:前往常用位置 下载");
  await app.press("label:前往常用位置 团队共享");
  await app.waitFor("text:项目清单.csv");
  expect(app.texts()).toContain("项目归档 / 团队共享");
  await app.press("label:前往常用位置 下载");
  await app.waitFor("text:README.md");
  await app.press("label:取消固定 下载");
  await app.waitFor("label:前往常用位置 下载", { state: "gone" });
});

test("分组折叠和窄栏保留目录，设置可切换协议显示", async () => {
  const app = await open("./Preview.tsx", { platform: "macos", width: 950, height: 720, colorScheme: "dark" });
  await app.waitFor("label:打开 下载");
  expect(app.layout("id:sidebar")?.width).toBe(276);
  expect(app.accessibility("label:打开 下载")?.current).toBe("location");
  await app.press("label:收起 本机");
  expect(app.accessibility("label:打开 本机")?.current).toBe("location");
  await app.press("label:存储位置");
  await app.waitFor("label:打开 本机", { state: "gone" });
  await app.press("label:存储位置");
  await app.press("label:展开 本机");
  await app.press("label:收起侧边栏");
  await app.waitFor("label:展开侧边栏");
  expect(app.layout("id:sidebar")?.width).toBe(56);
  await app.press("label:展开侧边栏");
  await app.waitFor("label:打开 下载");
  expect(app.texts()).toContain("本机 / 下载");
  await app.press("label:侧边栏设置");
  await app.press("label:显示连接类型");
  await app.press("label:紧凑行距");
  await app.press("label:关闭面板");
  await app.waitFor("text:WebDAV", { state: "gone" });
  await app.press("label:传输任务");
  await app.waitUntil(() => app.windowIds().includes("transfers"));
  await app.window("transfers").pressClose();
  await app.waitUntil(() => !app.windowIds().includes("transfers"));
});

test("标题栏与侧栏对齐，拖动后收起再展开保留宽度和当前目录", async () => {
  const app = await preview();
  await app.waitFor("label:打开 设计稿");
  const sidebar = () => app.layout("id:sidebar")!.width;
  const title = () => app.layout("id:tab-title")!;
  const left = app.layout("id:sidebar-title")!;
  expect(left.y).toBe(title().y);
  expect(left.height).toBe(title().height);
  const tab = app.layout("label:标签 下载")!;
  expect(tab.y >= title().y && tab.y + tab.height <= title().y + title().height).toBe(true);
  expect(app.layout("label:新建标签页")!.x < tab.x + tab.width + 60).toBe(true);
  const initial = sidebar();
  await app.drag("label:调整侧边栏宽度", { x: 64 });
  const expanded = sidebar();
  expect(expanded > initial + 50).toBe(true);
  expect(title().x >= expanded && title().x <= expanded + 1).toBe(true);
  await app.press("label:收起侧边栏");
  expect(sidebar()).toBe(56);
  expect(app.layout("label:展开侧边栏")?.clipped).toBe(false);
  await app.press("label:展开侧边栏");
  expect(sidebar()).toBe(expanded);
  await app.setViewport(640, 470);
  expect(title().width >= 400).toBe(true);
  expect(app.layout("id:filter")?.clipped).toBe(false);
  await app.setViewport(960, 700);
  expect(sidebar()).toBe(expanded);
  await app.drag("label:调整侧边栏宽度", { x: -180 });
  expect(sidebar()).toBe(208);
  expect(app.layout("label:收起侧边栏")?.clipped).toBe(false);
  expect(app.texts()).toContain("本机 / 下载");
});

test("校验连接表单，不发起远程请求", async () => {
  const app = await preview();
  await app.waitFor("id:add");
  await app.press("id:add");
  await app.waitFor("id:field:bucket");
  await app.press("label:保存并连接");
  await app.waitFor("text:请填写Bucket");
  await app.press("label:WebDAV");
  await app.waitFor("id:field:endpoint");
  await app.press("label:保存并连接");
  await app.waitFor("text:请填写服务地址");
  await app.press("label:关闭面板");
  await app.waitFor("text:README.md");
});

test("从常用位置跳转到长目录下方的另一连接", async () => {
  const app = await preview();
  await app.waitFor("label:打开 设计稿");
  await app.press("label:展开 工作存储");
  await app.waitFor("label:展开 素材库");
  await app.press("label:展开 素材库");
  await app.waitFor("label:打开 相册 01");
  await app.press("label:前往常用位置 团队共享");
  await app.waitFor("text:项目清单.csv");
  await app.waitUntil(() => app.layout("label:打开 团队共享")?.clipped === false);
  expect(app.accessibility("label:打开 团队共享")?.current).toBe("location");
});

test("新建、重命名、取消和确认删除", async () => {
  const app = await preview();
  await app.waitFor("text:README.md");
  await app.press("label:新建文件夹");
  await app.type("id:name", "新建目录");
  await app.press("label:确定");
  await app.waitFor("label:操作 新建目录");
  await app.press("label:操作 新建目录");
  await app.waitFor("label:重命名");
  await app.press("label:重命名");
  await app.clear("id:name");
  await app.type("id:name", "测试目录");
  await app.press("label:确定");
  await app.waitFor("label:操作 测试目录");
  await app.window("transfers").pressClose();
  await app.press("label:勾选 测试目录");
  await app.press("label:删除所选");
  await app.press("label:取消");
  expect(app.shows("label:进入 测试目录")).toBe(true);
  await app.press("label:删除所选");
  await app.press("label:确认");
  await app.waitFor("label:进入 测试目录", { state: "gone" });
  expect(app.shows("label:进入 设计稿")).toBe(true);
});

test("多标签跨连接复制、刷新、清理传输任务", async () => {
  const app = await preview();
  await app.waitFor("label:勾选 README.md");
  await app.press("label:勾选 README.md");
  await app.press("label:复制所选");
  await app.press("label:新建标签页");
  await app.press("label:前往常用位置 团队共享");
  await app.waitFor("text:项目清单.csv");
  const first = app.layout("label:标签 下载")!,
    second = app.layout("label:标签 团队共享")!;
  expect(first.y).toBe(second.y);
  expect(second.x > first.x + first.width).toBe(true);
  expect(second.clipped).toBe(false);
  await app.press("label:粘贴");
  await app.waitFor("label:选择 README.md");
  await app.waitUntil(() => app.windowIds().includes("transfers"));
  await app.window("transfers").pressClose();
  await app.press("label:标签 下载");
  await app.waitFor("label:清除选择");
  await app.press("label:关闭标签 团队共享");
  await app.press("label:确认");
  await app.waitFor("label:标签 团队共享", { state: "gone" });
  await app.press("label:传输任务");
  await app.waitFor("label:清理已结束");
  await app.press("label:清理已结束");
  await app.waitFor("text:暂无传输任务");
});

test("窄窗口自动滚动到正在使用的标签", async () => {
  const app = await preview();
  await app.waitFor("label:选择 README.md");
  await app.setViewport(704, 550);
  for (let i = 0; i < 4; i++) await app.press("label:新建标签页");
  await app.press("label:前往常用位置 发布包");
  await app.waitFor("label:选择 静音样本.wav");
  await app.waitUntil(() => app.layout("label:标签 发布包")?.clipped === false);
  expect(app.layout("label:关闭标签 发布包")?.clipped).toBe(false);
});

test("文本预览、过滤、全选及前进后退", async () => {
  const app = await preview();
  await app.waitFor("text:README.md");
  await app.press("label:选择 README.md");
  await app.press("label:预览");
  await app.waitFor("label:查看文本");
  await app.press("label:文件信息");
  await app.waitFor("text:本机 / 下载/README.md");
  await app.press("label:文件信息");
  await app.press("label:查看文本");
  await app.waitUntil(() => app.texts().some((text) => text.includes("# Roam 桌面版")));
  await app.press("label:关闭预览");
  await app.press("label:全选");
  await app.type("id:filter", "read");
  await app.waitFor("text:已选 1 项");
  await app.clear("id:filter");
  await app.press("label:进入 设计稿");
  await app.waitFor("text:版式说明.txt");
  await app.press("label:后退");
  await app.waitFor("text:README.md");
  await app.press("label:前进");
  await app.waitFor("text:版式说明.txt");
});

test("CSV、结构化数据与压缩包共用预览，成员可折叠", async () => {
  const app = await open("./Preview.tsx", { platform: "macos", width: 1150, height: 750 });
  await app.waitFor("label:选择 项目清单.csv");
  await app.press("label:选择 项目清单.csv");
  await app.press("label:预览");
  await app.waitFor("text:功能验证");
  await app.press("text:数量");
  await app.waitFor("text:数量 ↑");
  await app.press("label:选择 偏好设置.json");
  await app.waitFor("label:查看文本");
  await app.press("label:查看文本");
  await app.waitUntil(() => app.texts().some((t) => t.includes('"guides"')));
  await app.press("label:选择 发布资源.zip");
  await app.waitFor("label:下载成员 版本记录.txt");
  await app.press("label:预览项 说明");
  await app.waitFor("label:下载成员 版本记录.txt", { state: "gone" });
  await app.press("label:预览项 说明");
  await app.waitFor("label:下载成员 版本记录.txt");
  await app.press("label:全部折叠");
  await app.waitFor("label:下载成员 版本记录.txt", { state: "gone" });
  await app.press("label:全部展开");
  await app.waitFor("label:下载成员 版本记录.txt");
  expect(app.shows("label:复制目录结构")).toBe(true);
});

test("音频预览读取采样率和声道并显示播放控件", async () => {
  const app = await preview();
  await app.waitFor("label:前往常用位置 发布包");
  await app.press("label:前往常用位置 发布包");
  await app.waitFor("label:选择 静音样本.wav");
  await app.press("label:选择 静音样本.wav");
  await app.press("label:预览");
  await app.waitFor("text:8000 Hz · 1 声道");
  await app.waitFor("label:播放");
  expect(app.shows("label:前进 10 秒")).toBe(true);
  expect(app.shows("label:后退 10 秒")).toBe(true);
  await app.press("label:关闭预览");
  await app.waitFor("label:播放", { state: "gone" });
});
test("隐藏项开关、快捷键和关闭确认", async () => {
  const app = await preview();
  await app.waitFor("label:选择 README.md");
  expect(app.shows("text:.示例")).toBe(false);
  await app.press("label:显示隐藏文件");
  await app.waitFor("text:.示例");
  await app.keyboard.press("mod+t");
  await app.waitUntil(() => app.count("label:标签 下载") === 2);
  await app.keyboard.press("mod+w");
  await app.waitFor("label:取消");
  await app.press("label:取消");
  expect(app.count("label:标签 下载")).toBe(2);
});

test("原生右键菜单可复制路径和创建副本", async () => {
  const app = await preview();
  await app.waitFor("label:选择 README.md");
  await app.rightClick("label:选择 README.md");
  await app.waitUntil(() => !!app.menu()?.length);
  expect(app.menu()?.some((item) => item.label === "复制路径" && !item.disabled)).toBe(true);
  await app.chooseMenuItem("创建副本");
  await app.waitUntil(() => app.windowIds().includes("transfers"));
  await app.waitUntil(() => app.texts().some((v) => v !== "README.md" && v.endsWith(".md") && !v.includes("/")));
  expect(app.shows("label:选择 README.md")).toBe(true);
});

async function directoryMenu(app: Awaited<ReturnType<typeof preview>>, label: string, action: string) {
  await app.waitFor("label:" + label);
  await app.rightClick("label:" + label);
  await app.waitUntil(() => !!app.menu()?.some((item) => item.label === action && !item.disabled));
  await app.chooseMenuItem(action);
}

test("侧栏目录可固定、取消固定、复制路径和在新标签页打开", async () => {
  const app = await preview();
  await app.waitFor("label:打开 设计稿");
  await app.rightClick("label:打开 设计稿");
  await app.waitUntil(() => !!app.menu()?.length);
  expect(
    app
      .menu()
      ?.map((item) => item.label)
      .join("|"),
  ).toBe("在新标签页中打开|固定到常用位置|复制路径|新建文件夹|重命名|删除");
  await app.chooseMenuItem("固定到常用位置");
  await directoryMenu(app, "前往常用位置 设计稿", "取消固定");
  await app.waitFor("label:前往常用位置 设计稿", { state: "gone" });
  await directoryMenu(app, "打开 设计稿", "复制路径");
  await app.waitFor("text:已复制路径");
  expect(app.clipboard()?.endsWith("/下载/设计稿/")).toBe(true);
  expect(app.texts()).toContain("本机 / 下载");
  await directoryMenu(app, "打开 设计稿", "在新标签页中打开");
  await app.waitFor("text:版式说明.txt");
  await app.press("label:标签 下载");
  await app.waitFor("text:README.md");
});

test("侧栏目录跨连接新建和删除只操作右键目标", async () => {
  const app = await preview();
  await app.waitFor("label:勾选 README.md");
  await app.press("label:勾选 README.md");
  await directoryMenu(app, "前往常用位置 团队共享", "新建文件夹");
  await app.waitFor("id:name");
  await app.type("id:name", "归档草稿");
  await app.press("label:确定");
  await app.waitFor("label:打开 归档草稿");
  expect(app.shows("label:进入 归档草稿")).toBe(false);
  expect(app.texts()).toContain("已选 1 项");
  await directoryMenu(app, "打开 归档草稿", "删除");
  await app.waitFor("label:取消");
  expect(app.texts().some((t) => t.includes("项目归档") && t.includes("团队共享/") && t.includes("归档草稿"))).toBe(
    true,
  );
  await app.press("label:取消");
  await directoryMenu(app, "打开 归档草稿", "删除");
  await app.waitFor("label:确认");
  await app.press("label:确认");
  await app.waitFor("label:打开 归档草稿", { state: "gone" });
  expect(app.texts()).toContain("已选 1 项");
  expect(app.texts()).toContain("本机 / 下载");
  await app.press("label:前往常用位置 团队共享");
  await app.waitFor("text:项目清单.csv");
  expect(app.shows("label:进入 归档草稿")).toBe(false);
});

test("侧栏目录重命名同步子目录、标签和固定项，删除后返回上级", async () => {
  const app = await preview();
  await directoryMenu(app, "打开 设计稿", "新建文件夹");
  await app.waitFor("id:name");
  await app.type("id:name", "子目录");
  await app.press("label:确定");
  await directoryMenu(app, "打开 子目录", "固定到常用位置");
  await app.waitFor("label:前往常用位置 子目录");
  await directoryMenu(app, "打开 子目录", "在新标签页中打开");
  await app.waitFor("text:本机 / 下载 / 设计稿 / 子目录");
  await directoryMenu(app, "打开 设计稿", "重命名");
  await app.waitFor("id:name");
  expect(app.value("id:name")).toBe("设计稿");
  await app.clear("id:name");
  await app.type("id:name", "设计归档");
  await app.press("label:确定");
  await app.waitUntil(() => app.windowIds().includes("transfers"));
  await app.window("transfers").pressClose();
  await app.waitFor("text:本机 / 下载 / 设计归档 / 子目录");
  await app.waitFor("label:打开 设计归档");
  await app.press("label:标签 下载");
  await app.press("label:前往常用位置 团队共享");
  await app.waitFor("text:项目清单.csv");
  await app.press("label:打开 下载");
  await app.waitFor("text:README.md");
  await app.press("label:前往常用位置 子目录");
  await app.waitFor("text:本机 / 下载 / 设计归档 / 子目录");
  await directoryMenu(app, "打开 设计归档", "删除");
  await app.waitFor("label:确认");
  await app.press("label:确认");
  await app.waitFor("text:本机 / 下载");
  await app.waitFor("label:打开 设计归档", { state: "gone" });
  expect(app.count("label:标签 下载")).toBe(2);
  expect(app.shows("label:前往常用位置 子目录")).toBe(false);
  expect(app.shows("label:选择 README.md")).toBe(true);
  await app.press("label:后退");
  await app.waitFor("text:项目归档 / 团队共享");
  await app.press("label:前进");
  await app.waitFor("text:本机 / 下载");
});

test("连接右键菜单能测试失效连接、编辑并确认删除，保留当前目录", async () => {
  const app = await preview();
  const missing = "/__roam_missing_connection_for_test__";
  await app.waitFor("label:打开 下载");
  await app.rightClick("label:打开 本机");
  expect(!!app.menu()?.length).toBe(false);
  await app.press("id:add");
  await app.press("label:本机");
  await app.type("id:connection-name", "离线盘");
  await app.type("id:field:root", missing);
  await app.press("label:保存并连接");
  await app.waitFor("label:打开 离线盘");
  await app.press("label:打开 下载");
  await app.waitFor("text:README.md");
  await app.rightClick("label:打开 离线盘");
  await app.waitUntil(() => !!app.menu()?.length);
  await app.chooseMenuItem("测试连接");
  await app.waitUntil(() => app.texts().some((t) => t.includes("「离线盘」连接失败") && t.includes("本地目录")));
  expect(app.texts()).toContain("本机 / 下载");
  await app.rightClick("label:打开 离线盘");
  await app.chooseMenuItem("编辑连接");
  await app.waitFor("text:编辑连接");
  await app.waitUntil(() => app.value("id:field:root") === missing);
  expect(app.value("id:connection-name")).toBe("离线盘");
  await app.clear("id:connection-name");
  await app.type("id:connection-name", "备份盘");
  await app.press("label:保存并连接");
  await app.waitFor("label:打开 备份盘");
  await app.press("id:pin");
  await app.waitFor("label:前往常用位置 备份盘");
  await app.press("label:打开 下载");
  await app.rightClick("label:前往常用位置 备份盘");
  await app.waitUntil(() => !!app.menu()?.length);
  await app.chooseMenuItem("删除连接");
  await app.waitFor("label:取消");
  await app.press("label:取消");
  expect(app.shows("label:打开 备份盘")).toBe(true);
  await app.press("label:收起侧边栏");
  await app.waitFor("label:备份盘");
  await app.rightClick("label:备份盘");
  await app.waitUntil(() => !!app.menu()?.length);
  await app.chooseMenuItem("删除连接");
  await app.waitFor("label:确认");
  await app.press("label:确认");
  await app.waitFor("label:备份盘", { state: "gone" });
  await app.press("label:展开侧边栏");
  await app.waitFor("label:打开 下载");
  expect(app.shows("label:打开 备份盘")).toBe(false);
  expect(app.shows("label:前往常用位置 备份盘")).toBe(false);
  expect(app.texts()).toContain("本机 / 下载");
});

test("拖入 SharePoint 证书只填充路径，取消不保存连接", async () => {
  const app = await preview();
  await app.waitFor("id:add");
  await app.press("id:add");
  await app.press("label:SharePoint");
  await app.press("label:证书");
  await app.waitFor("id:field:certificate_path");
  await app.dropFiles("id:connection-editor", ["file:///tmp/Roam%20Demo.p12"]);
  expect(app.value("id:field:certificate_path")).toBe("/tmp/Roam Demo.p12");
  await app.press("label:关闭面板");
  expect(app.shows("label:打开 SharePoint")).toBe(false);
});

test("开发模式可以检查更新，不提供安装操作", async () => {
  const app = await preview();
  await app.waitFor("label:侧边栏设置");
  await app.press("label:侧边栏设置");
  await app.press("label:应用更新");
  await app.waitFor("label:自动检查更新");
  await app.press("label:自动检查更新");
  await app.press("label:检查更新");
  await app.waitUntil(() =>
    app.texts().some((line) => line === "开发模式下不提供应用更新" || line === "已是最新版本"),
  );
  expect(app.shows("label:重启并安装")).toBe(false);
  expect(app.shows("label:下载更新")).toBe(false);
});
