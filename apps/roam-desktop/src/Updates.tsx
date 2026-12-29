import { cleanup, signal, Text, View, openUrl } from "nsh";
import { Application } from "nsh/desktop";
import { type Session } from "./session";
import { Button, colors, size } from "./ui";
import type { UpdatePrefs } from "./connections";

type Release = { version: string; notes: string; page: string; size: number; installable: boolean };
export function updater(s: Session) {
  const prefs = signal(s.init.updates),
    release = signal<Release>(),
    busy = signal(false),
    ready = signal(false),
    status = signal("");
  let timer: number | undefined,
    progress: number | undefined,
    alive = true;
  const set = async (patch: Partial<UpdatePrefs>) => {
    const next = { ...prefs(), ...patch };
    try {
      await s.call("update", { action: "save", prefs: next });
      prefs.set(next);
    } catch (e) {
      s.fail(e);
    }
  };
  async function run(action: "check" | "download" | "install", auto = false) {
    if (busy() || !alive) return;
    if (action === "install" && !(await s.ask("重启并安装已验证的更新？"))) return;
    busy.set(true);
    try {
      if (action === "check") {
        status.set("正在检查更新…");
        release.set(undefined);
        ready.set(false);
        const next = await s.call<Release | undefined>("update", { action });
        if (!alive) return;
        release.set(next);
        status.set(next ? "发现新版 " + next.version : "已是最新版本");
        if (auto && next) s.notify("有新版本可用 · " + next.version);
        if (!next?.installable || !prefs().auto_download) return;
        action = "download";
      }
      if (action === "download") {
        status.set("正在下载…");
        const tick = async () => {
          const bytes = await s.call<number>("update", { action: "progress" }).catch(() => 0);
          if (alive && busy()) {
            status.set("正在下载 " + size(bytes));
            progress = setTimeout(() => void tick(), 500);
          }
        };
        void tick();
        await s.call("update", { action });
        ready.set(true);
        status.set("已下载并验证签名");
      } else {
        if (s.overview().count) throw new Error("请先等待传输结束");
        await s.call("update", { action, confirmed: true });
        Application.quit();
      }
    } catch (e) {
      status.set(e instanceof Error ? e.message : String(e));
    } finally {
      busy.set(false);
      clearTimeout(progress);
    }
  }
  const schedule = () => {
    if (prefs().auto_check) void run("check", true);
    timer = setTimeout(schedule, 86400000);
  };
  if (!s.init.demo) timer = setTimeout(schedule, 5000);
  cleanup(() => {
    alive = false;
    clearTimeout(timer);
    clearTimeout(progress);
  });
  return { prefs, set, release, ready, status, run };
}
export function Updates(p: { s: Session; u: ReturnType<typeof updater> }) {
  const u = p.u;
  return (
    <View class="gap-3">
      <Text style={{ fontSize: 14, color: colors().ink }}>Roam {p.s.init.version}</Text>
      <View class="flex-row gap-2">
        <Button
          label="稳定版"
          primary={u.prefs().channel === "stable"}
          press={() => void u.set({ channel: "stable" })}
        />
        <Button
          label="开发版"
          primary={u.prefs().channel === "development"}
          press={() => void u.set({ channel: "development" })}
        />
      </View>
      <Button
        label="自动检查更新"
        primary={u.prefs().auto_check}
        press={() => void u.set({ auto_check: !u.prefs().auto_check })}
      />
      <Button
        label="自动下载可安装的更新"
        primary={u.prefs().auto_download}
        press={() => void u.set({ auto_download: !u.prefs().auto_download })}
      />
      <Button label="检查更新" press={() => void u.run("check")} />
      <Text style={{ fontSize: 13, color: colors().muted }}>{u.status()}</Text>
      <If when={u.release()}>
        {(rel) => (
          <View class="gap-2">
            <Text style={{ fontSize: 13, color: colors().ink }}>{rel().notes}</Text>
            <Button label="查看发布页" press={() => void openUrl(rel().page).catch(p.s.fail)} />
            <If when={rel().installable}>
              <Button
                primary
                label={u.ready() ? "重启并安装" : "下载更新 · " + size(rel().size)}
                press={() => void u.run(u.ready() ? "install" : "download")}
              />
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
