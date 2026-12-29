import { expect, open, test } from "nsh/test";

async function updatePanel() {
  const app = await open("./UpdatePreview.tsx", { platform: "macos", width: 1000, height: 760 });
  await app.waitFor("label:侧边栏设置");
  await app.press("label:侧边栏设置");
  await app.press("label:应用更新");
  await app.press("label:检查更新");
  await app.waitFor("label:打开下载链接");
  return app;
}

test("只读安装位置使用手动下载", async () => {
  const app = await updatePanel();
  expect(app.shows("label:下载更新")).toBe(false);
  await app.press("label:查看发布页");
  await app.waitFor("text:测试链接 https://github.com/yoogoc/roam/releases/tag/v1.1.0");
  await app.press("label:打开下载链接");
  await app.waitFor("text:测试链接 https://example.invalid/Roam.zip");
});

test("更新下载后可以取消重启，安装失败后可以重试", async () => {
  const app = await updatePanel();
  await app.press("label:检查更新");
  await app.waitFor("label:下载更新");
  await app.press("label:下载更新");
  await app.waitFor("label:重启并安装");
  await app.press("label:重启并安装");
  await app.waitFor("label:取消");
  await app.press("label:取消");
  await app.waitFor("label:重启并安装");
  expect(app.shows("text:测试安装失败")).toBe(false);
  await app.press("label:重启并安装");
  await app.waitFor("label:确认");
  await app.press("label:确认");
  await app.waitFor("text:测试安装失败");
  expect(app.shows("label:重启并安装")).toBe(true);
});

test("允许自动下载时仍需明确确认才能重启", async () => {
  const app = await updatePanel();
  await app.press("label:自动下载可安装的更新");
  await app.press("label:检查更新");
  await app.waitFor("label:重启并安装");
  expect(app.shows("label:下载更新")).toBe(false);
  expect(app.shows("label:确认")).toBe(false);
  expect(app.shows("text:测试安装失败")).toBe(false);
});
