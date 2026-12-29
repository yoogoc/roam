// Exercise the real panel on both native and headless hosts without touching
// a release feed, opening a browser, or restarting the test process.
import { mount } from "nsh";
import { Desktop } from "../src/Workspace";
import { UpdateClient } from "../src/Updates";

mount(() => {
  let checks = 0;
  let downloaded = false;
  const client: ReturnType<typeof UpdateClient> = {
    async checkForUpdate() {
      checks++;
      return {
        version: "1.1.0",
        notes: "更新说明",
        url: "https://example.invalid/Roam.zip",
        canInstall: checks > 1,
        shell: false,
      };
    },
    async downloadUpdate(progress) {
      progress?.({ received: 1024, total: 1024 });
      downloaded = true;
    },
    async installAndRestart() {
      throw new Error(downloaded ? "测试安装失败" : "未下载更新");
    },
    async openUrl(url) {
      throw new Error("测试链接 " + url);
    },
  };
  return (
    <UpdateClient.Provider value={client}>
      <Desktop demo />
    </UpdateClient.Provider>
  );
});
