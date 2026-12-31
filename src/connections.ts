import { Storage as Settings } from "nsh";
import { Workspace } from "roam-native";
import { OpenDAL } from "nsh-opendal";
import { type Connection, type Backend, type Entry, type Preferences, defaults, sidebarWidth } from "./navigation";

export type Spec = Pick<Connection, "name" | "id" | "kind" | "local">;
export type Field = {
  name: string;
  key: string;
  default: string;
  required: boolean;
  secret: boolean;
  path: boolean;
  hint: string;
  on?: string;
  off?: string;
  methods?: string[];
};
export type Service = { scheme: Backend; name: string; fields: Field[] };
export type UpdatePrefs = { auto_check: boolean; auto_download: boolean };
export type Init = {
  shortcuts: Record<string, string>;
  connections: Spec[];
  version: string;
  services: Service[];
  updates: UpdatePrefs;
  demo: boolean;
  warning?: string;
};
export type PreferencesFile = {
  prefs: Preferences;
  updates: UpdatePrefs;
  theme: "light" | "dark" | "system";
  bindings: Record<string, string>;
};
export type Client = ReturnType<typeof client>;
type Batch = { rows: Entry[]; cursor?: number };
export const configKey = "roam.desktop.v2";
export function droppedPaths(uris: string[]) {
  return uris
    .filter((uri) => uri.startsWith("file:"))
    .map((uri) => {
      const url = new URL(uri);
      if (url.hostname && url.hostname !== "localhost") throw new Error("请拖入本机文件");
      return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:\/)/, "$1");
    });
}
export function client() {
  const workspace = new Workspace();
  async function call<T = void>(op: string, body: object = {}): Promise<T> {
    return (await workspace.request({ ...body, op })) as T;
  }
  return { call, dispose: () => workspace.dispose() };
}
function migrate(keys: Record<string, string>) {
  const ids: Record<string, string> = {
    open_selected: "open",
    go_up: "up",
    go_back: "back",
    go_forward: "forward",
    reload: "reload",
    focus_filter: "filter",
    new_folder: "mkdir",
    delete_selected: "delete",
    toggle_preview: "preview",
    toggle_hidden: "hidden",
    download_selected: "download",
    copy_selected: "copy",
    paste_files: "paste",
    new_tab: "new",
    close_tab: "close",
    next_tab: "next",
    prev_tab: "prev",
    quit_app: "quit",
  };
  const out: Record<string, string> = {};
  for (const [id, stroke] of Object.entries(keys)) {
    if (!ids[id]) continue;
    out[ids[id]] = stroke
      .toLowerCase()
      .replace(
        /(cmd|secondary|ctrl|alt|shift)-/g,
        (_, mod) => (["secondary", "cmd"].includes(mod) ? "mod" : mod) + "+",
      );
  }
  return out;
}
export async function preferences(init: Init): Promise<PreferencesFile> {
  const base: PreferencesFile = {
    prefs: defaults,
    updates: init.updates,
    theme: "system",
    bindings: migrate(init.shortcuts),
  };
  if (init.demo)
    return {
      ...base,
      prefs: {
        ...defaults,
        pins: [
          { id: "cloud", path: "发布包/" },
          { id: "archive", path: "团队共享/" },
        ],
      },
    };
  const saved = await Settings.getItem(configKey);
  if (!saved) return base;
  try {
    const parsed = JSON.parse(saved);
    const pins = parsed.prefs.pins.filter(
      (p: { id: string; path: string }) =>
        typeof p.id === "string" &&
        typeof p.path === "string" &&
        (!p.path ||
          (p.path.endsWith("/") &&
            p.path
              .slice(0, -1)
              .split("/")
              .every((v) => v && v !== "." && v !== ".."))),
    );
    return {
      ...base,
      ...parsed,
      prefs: {
        ...defaults,
        ...parsed.prefs,
        pins,
        sidebarWidth: sidebarWidth(parsed.prefs.sidebarWidth),
        sidebarCompact: parsed.prefs.sidebarCompact === true,
      },
    };
  } catch {
    return base;
  }
}
export function source(c: Client, spec: Spec, approve: (message: string) => Promise<boolean>): Connection {
  return {
    ...spec,
    async open() {
      const { id } = spec;
      type Probe = { fingerprint?: string; server?: string };
      const check = await c.call<Probe>("connect", { id });
      if (check.fingerprint) {
        if (!(await approve("请核对 " + check.server + " 的 SSH 主机指纹，确认后保存。\n" + check.fingerprint)))
          throw new Error("连接已取消");
        const verified = await c.call<Probe>("connect", { id, trust: check.fingerprint });
        if (verified.fingerprint) throw new Error("主机指纹已变化，请重新连接");
      }
      // The built-in local roots have no credentials. All profile operators stay in Rust.
      const local = spec.local ? OpenDAL.open("fs", { root: spec.local }) : undefined;
      let closed = false;
      return {
        async list(path: string, partial: (entries: Entry[]) => boolean) {
          if (local) {
            const entries = await local.list(path);
            return entries.map((e) => ({ ...e, complete: false, unknown: !e.isDir && e.contentLength === 0 }));
          }
          let batch = await c.call<Batch>("list", { id, path });
          const rows: Entry[] = [];
          let next = 0;
          for (;;) {
            rows.push(...batch.rows);
            if (!batch.cursor) return rows;
            if (closed || (Date.now() >= next && !partial(rows))) {
              await c.call("stop", { cursor: batch.cursor });
              return [];
            }
            if (Date.now() >= next) next = Date.now() + 200;
            batch = await c.call<Batch>("more", { cursor: batch.cursor });
          }
        },
        dispose: () => {
          closed = true;
          local?.dispose();
        },
      };
    },
  };
}
