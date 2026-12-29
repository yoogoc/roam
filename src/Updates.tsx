import { cleanup, context, signal, Text, View, openUrl } from "nsh";
import { checkForUpdate, downloadUpdate, installAndRestart, shellInfo, type AppUpdate } from "nsh/updater";
import manifest from "../nsh.json";
import type { Session } from "./session";
import { Button, colors, size } from "./ui";

export const UpdateClient = context({ checkForUpdate, downloadUpdate, installAndRestart, openUrl });

export function updater(s: Session) {
  const client = UpdateClient();
  const release = signal<AppUpdate>(),
    busy = signal(false),
    ready = signal(false),
    status = signal(""),
    prefs = s.updatePrefs;
  let timer: number | undefined,
    download: AbortController | undefined,
    alive = true;

  async function run(action: "check" | "download" | "install", automatic = false) {
    if (busy() || !alive || (automatic && (ready() || release()))) return;
    busy.set(true);
    try {
      if (action === "check") {
        release.set(undefined);
        ready.set(false);
        status.set("正在检查更新…");
        const next = await client.checkForUpdate({ locale: "zh-CN" });
        if (!alive) return;
        if (!next) {
          status.set(shellInfo().version ? "已是最新版本" : "开发模式下不提供应用更新");
          return;
        }
        release.set(next);
        status.set("发现新版 " + next.version);
        if (automatic) s.notify("有新版本可用 · " + next.version);
        if (!prefs().auto_download || !next.canInstall) return;
        action = "download";
      }
      if (!release()?.canInstall) return;
      if (action === "download") {
        download = new AbortController();
        status.set("正在下载…");
        await client.downloadUpdate(
          ({ received, total }) => {
            if (alive) status.set("正在下载 " + size(received) + (total ? " / " + size(total) : ""));
          },
          { signal: download.signal },
        );
        if (!alive) return;
        ready.set(true);
        status.set("更新已下载并通过校验");
      } else if (ready()) {
        if (s.activity() || s.overview().count) throw new Error("请先等待文件操作和传输结束");
        if (!(await s.ask("安装更新并重启 Roam？")) || !alive) return;
        // Recheck the queue in the workspace, since the sidebar polls it periodically.
        const tasks = await s.call<{ count: number }>("tasks", { detail: false });
        if (!alive) return;
        if (tasks.count || s.activity()) throw new Error("请先等待文件操作和传输结束");
        status.set("正在安装更新…");
        await client.installAndRestart();
      }
    } catch (e) {
      if (alive) status.set(e instanceof Error ? e.message : String(e));
    } finally {
      download = undefined;
      if (alive) busy.set(false);
    }
  }

  function schedule() {
    if (prefs().auto_check) void run("check", true);
    timer = setTimeout(schedule, 86400000);
  }
  if (!s.init.demo) timer = setTimeout(schedule, 5000);
  cleanup(() => {
    alive = false;
    clearTimeout(timer);
    download?.abort();
  });
  return { prefs, release, ready, busy, status, run, open: (url: string) => client.openUrl(url).catch(s.fail) };
}

export function Updates(p: { s: Session; u: ReturnType<typeof updater> }) {
  const u = p.u;
  return (
    <View class="gap-3">
      <Text style={{ fontSize: 14, color: colors().ink }}>Roam {shellInfo().version ?? p.s.init.version}</Text>
      <Button
        label="自动检查更新"
        primary={u.prefs().auto_check}
        press={() => u.prefs.update((v) => ({ ...v, auto_check: !v.auto_check }))}
      />
      <Button
        label="自动下载可安装的更新"
        primary={u.prefs().auto_download}
        press={() => u.prefs.update((v) => ({ ...v, auto_download: !v.auto_download }))}
      />
      <If when={!u.busy() && !u.ready()}>
        <Button label="检查更新" press={() => void u.run("check")} />
      </If>
      <Text style={{ fontSize: 13, color: colors().muted }}>{u.status()}</Text>
      <If when={u.release()}>
        {(rel) => (
          <View class="gap-2">
            <If when={rel().notes}>
              <Text style={{ fontSize: 13, color: colors().ink }}>{rel().notes}</Text>
            </If>
            <Button
              label="查看发布页"
              press={() => void u.open(`https://github.com/${manifest.updater.github}/releases/tag/v${rel().version}`)}
            />
            <If when={!rel().canInstall}>
              <Button label="打开下载链接" press={() => void u.open(rel().url)} />
            </If>
            <If when={rel().canInstall && !u.busy()}>
              <Button
                primary
                label={u.ready() ? "重启并安装" : "下载更新"}
                press={() => void u.run(u.ready() ? "install" : "download")}
              />
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
