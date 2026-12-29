import { batch, cleanup, computed, effect, keymap, signal, Clipboard, Storage, setColorScheme } from "nsh";
import { Application, FileDialog, Menu, Window } from "nsh/desktop";
import { configKey, source, type Client, type Init, type PreferencesFile, type Spec } from "./connections";
import { type Entry, type Place, basename, changedPlace, createNavigation, key, parent } from "./navigation";

type Tab = {
  uid: number;
  place: Place;
  past: Place[];
  future: Place[];
  selection: Set<string>;
  focus: string;
  filter: string;
  sort: "name" | "size" | "date";
  asc: boolean;
  preview: boolean;
  hidden: boolean;
};
type MenuItem = { action: string; name: string; enabled: boolean; reason?: string };
export type Version = {
  id: string;
  name: string;
  size?: number;
  modified: string;
  current: boolean;
  deleted: boolean;
};
export type Task = {
  id: number;
  name: string;
  action: string;
  done: number;
  total?: number;
  state: string;
  succeeded: boolean;
  retry: boolean;
  speed?: number;
  active: boolean;
  error?: string;
  fraction?: number;
  files?: number;
  completed?: number;
  child?: boolean;
};
type Overview = { count: number; fraction?: number; speed: number; rows: Task[] };
export const shortcuts = [
  ["open", "打开所选项目", "enter"],
  ["up", "上一级", "backspace"],
  ["back", "后退", "mod+["],
  ["forward", "前进", "mod+]"],
  ["reload", "刷新", "mod+r"],
  ["filter", "搜索当前目录", "mod+f"],
  ["mkdir", "新建文件夹", "mod+shift+n"],
  ["delete", "删除所选项目", "mod+backspace"],
  ["preview", "显示或隐藏预览", "space"],
  ["hidden", "显示隐藏文件", "mod+shift+."],
  ["download", "下载所选项目", "mod+d"],
  ["copy", "复制文件", "mod+c"],
  ["paste", "粘贴文件", "mod+v"],
  ["new", "新建标签页", "mod+t"],
  ["close", "关闭标签页", "mod+w"],
  ["next", "下一个标签页", "mod+shift+]"],
  ["prev", "上一个标签页", "mod+shift+["],
  ["quit", "退出应用", "mod+q"],
];
export type Panel =
  "settings" | "add" | "mkdir" | "rename" | "menu" | "versions" | "upload" | "location" | "updates" | "keys";
type FileRef = { path: string; size?: number };
type Move = { task: number; from: string; to: string };
type ConnectionDraft = { id?: string; name: string; scheme: Spec["kind"]; values: Record<string, string> };
export function controller(c: Client, init: Init, persisted: PreferencesFile) {
  let alive = true,
    uid = 0;
  const call = c.call;
  const notice = signal(init.warning || "");
  let timer: number | undefined;
  function notify(message: string) {
    notice.set(message);
    clearTimeout(timer);
    timer = setTimeout(() => notice.set(""), 5500);
  }
  function fail(e: unknown) {
    notify(e instanceof Error ? e.message : String(e));
  }
  const panel = signal<Panel>();
  const prompt = signal<{ message: string; finish: (v: boolean) => void }>();
  function ask(message: string) {
    return new Promise<boolean>((resolve) => {
      prompt()?.finish(false);
      prompt.set({
        message,
        finish: (v) => {
          prompt.set(undefined);
          resolve(v);
        },
      });
    });
  }
  const sources = (items: Spec[]) => items.map((spec) => source(c, spec, ask));
  const initial = { id: "home", path: init.demo ? "下载/" : "" };
  const n = createNavigation(sources(init.connections), initial, persisted.prefs);
  function fresh(place: Place): Tab {
    return {
      uid: ++uid,
      place,
      past: [],
      future: [],
      filter: "",
      focus: "",
      selection: new Set<string>(),
      sort: "name",
      asc: true,
      preview: false,
      hidden: false,
    };
  }
  const tabs = signal<Tab[]>([fresh(initial)]);
  const index = signal(0);
  const tab = computed(() => tabs()[index()]);
  const previewVersion = signal<Version>();
  const clipboard = signal<{ id: string; entries: FileRef[] }>();
  const editing = signal<Spec>();
  const nameTarget = signal<Place>();
  const renames = new Map<number, { from: Place; to: string }>();
  const menu = signal<MenuItem[]>([]);
  const versions = signal<Version[]>([]);
  const bindings = signal(persisted.bindings);
  const theme = signal(persisted.theme);
  const updatePrefs = signal(persisted.updates);
  const taskWindow = signal(false);
  const expanded = signal<number[]>([]);
  const overview = signal<Overview>({ count: 0, speed: 0, rows: [] });
  const activity = signal("");
  const filterFocus = signal<() => void>();
  const title = (v: Place) => basename(v.path) || n.source(v)?.name || "存储位置";
  function patch(values: Partial<Tab>) {
    tabs.update((all) => all.map((v, i) => (i === index() ? { ...v, ...values } : v)));
  }
  function change(place: Place, action: "visit" | "back" | "forward" = "visit") {
    const current = tab();
    if (key(current.place) === key(place)) return;
    const past = action === "back" ? current.past.slice(0, -1) : [...current.past, current.place];
    const future =
      action === "back"
        ? [...current.future, current.place]
        : action === "forward"
          ? current.future.slice(0, -1)
          : [];
    patch({ place, past, future, selection: new Set(), filter: "", focus: "" });
    previewVersion.set(undefined);
  }
  n.onVisit((p) => change(p));
  function show(i: number) {
    batch(() => {
      index.set((i + tabs().length) % tabs().length);
      const next = tabs()[index()];
      n.hidden.set(next.hidden);
      n.navigate(next.place, true);
      previewVersion.set(undefined);
    });
  }
  function newTab(place = n.current()) {
    batch(() => {
      tabs.update((all) => [...all, fresh(place)]);
      show(tabs().length - 1);
    });
  }
  async function closeTab(i: number) {
    const target = tabs()[i];
    if (tabs().length === 1) return quit();
    if (!(await ask("关闭标签页「" + title(target.place) + "」？传输任务将继续运行。"))) return;
    batch(() => {
      tabs.update((v) => v.filter((t) => t.uid !== target.uid));
      show(Math.min(tabs().length - 1, index() - (i < index() ? 1 : 0)));
    });
  }
  function replaceConnections(rows: Spec[], id: string, remove = false) {
    batch(() => {
      for (const [task, move] of renames) if (move.from.id === id) renames.delete(task);
      if (n.source({ id, path: "" })) n.remove(id, !remove);
      n.connections.set(sources(rows));
      if (clipboard()?.id === id) clipboard.set(undefined);
      tabs.update((items) =>
        items.map((t) => {
          const keep = (p: Place) => p.id !== id;
          return t.place.id === id
            ? fresh({ id: remove ? "home" : id, path: "" })
            : { ...t, past: t.past.filter(keep), future: t.future.filter(keep) };
        }),
      );
      if (remove) show(index());
      else n.navigate({ id, path: "" });
      panel.set(undefined);
    });
  }
  function openEditor(item?: Spec) {
    editing.set(item);
    panel.set("add");
  }
  async function deleteConnection(item: Spec) {
    if (!item.id.startsWith("saved:")) return;
    if (!(await ask("删除连接「" + item.name + "」和对应的固定项？此操作不会删除存储中的文件。"))) return;
    try {
      const rows = await call<Spec[]>("remove", { id: item.id, confirmed: true });
      replaceConnections(rows, item.id, true);
    } catch (e) {
      fail(e);
    }
  }
  async function testConnection(info: ConnectionDraft | { id: string }, onTrust?: (key: string) => void) {
    type Probe = { server?: string; fingerprint?: string };
    const { server, fingerprint } = await call<Probe>("test", info);
    if (fingerprint) {
      if (prompt() || !(await ask("请核对 " + server + " 的 SSH 主机指纹\n" + fingerprint))) return false;
      const checked = await call<Probe>("test", { ...info, trust: fingerprint });
      if (checked.fingerprint) throw new Error("服务器指纹变化，请重试");
      onTrust?.(fingerprint);
    }
    return true;
  }
  let testingId: string | undefined;
  async function testSavedConnection(item: Spec) {
    if (testingId) return;
    testingId = item.id;
    const name = "「" + item.name + "」";
    notify("正在测试连接" + name + "…");
    try {
      const ok = await testConnection({ id: item.id });
      if (alive) notify(name + (ok ? "连接成功" : "已取消测试"));
    } catch (e) {
      if (alive) notify(name + "连接失败，" + (e instanceof Error ? e.message : String(e)));
    } finally {
      testingId = undefined;
    }
  }
  function connectionMenu(item: Spec, point: { x: number; y: number }) {
    if (!item.id.startsWith("saved:") || panel() || prompt()) return;
    const busy = testingId === item.id;
    void Menu.popup(
      [
        { label: "编辑连接", disabled: busy, onSelect: () => openEditor(item) },
        {
          label: busy ? "正在测试…" : "测试连接",
          disabled: !!testingId,
          onSelect: () => void testSavedConnection(item),
        },
        { type: "separator" },
        { label: "删除连接", destructive: true, disabled: busy, onSelect: () => void deleteConnection(item) },
      ],
      point,
    ).catch(fail);
  }
  function openName(op: "mkdir" | "rename", target: Place) {
    nameTarget.set(target);
    panel.set(op);
  }
  async function submitName(op: "mkdir" | "rename", target: Place, name: string) {
    const directory = op === "mkdir" ? target : parent(target);
    if (await execute(op, { path: target.path, name }, directory, op === "mkdir" || target.path.endsWith("/"))) {
      if (op === "mkdir") n.reveal(target);
    }
  }

  async function copyPath(place: Place) {
    const path = await call<string>("displayPath", place);
    if ((await Clipboard.writeText(path)) === "failed") throw new Error("无法写入剪贴板");
    notify("已复制路径");
  }

  async function sidebarMenu(place: Place, point: { x: number; y: number }) {
    if (panel() || prompt()) return;
    const source = n.source(place);
    if (!source) return;
    if (!place.path) return connectionMenu(source, point);
    if (!place.path.endsWith("/")) return;
    const pinned = n.prefs().pins.some((p) => key(p) === key(place));
    let capabilities: MenuItem[] = [];
    try {
      // A saved favorite can be right-clicked before its connection has been opened.
      await n.open(source);
      capabilities = await call<MenuItem[]>("menu", place);
    } catch (e) {
      fail(e);
    }
    const valid = () => alive && !prompt() && !panel() && n.source(place) === source;
    if (!valid()) return;
    function mutation(action: string, label: string, run: () => void) {
      const item = capabilities.find((c) => c.action === action);
      return {
        label: item?.reason ? label + "（" + item.reason + "）" : label,
        disabled: !item?.enabled || !!activity(),
        destructive: action === "Delete",
        onSelect: () => {
          if (valid() && !activity() && item?.enabled) run();
        },
      };
    }
    await Menu.popup(
      [
        {
          label: "在新标签页中打开",
          onSelect: () => {
            if (valid()) newTab(place);
          },
        },
        {
          label: pinned ? "取消固定" : "固定到常用位置",
          onSelect: () => {
            if (valid()) n.pin(place);
          },
        },
        { label: "复制路径", disabled: !capabilities.length, onSelect: () => void copyPath(place).catch(fail) },
        { type: "separator" },
        mutation("NewFolder", "新建文件夹", () => openName("mkdir", place)),
        mutation("Rename", "重命名", () => openName("rename", place)),
        { type: "separator" },
        mutation("Delete", "删除", () => void deleteItems(parent(place), [{ path: place.path }], true)),
      ],
      point,
    ).catch(fail);
  }
  const entries = computed(() => {
    const t = tab(),
      filter = t.filter.trim().toLowerCase();
    const rows = (n.directory()?.entries ?? []).filter(
      (r) => (t.hidden || !r.name.startsWith(".")) && r.name.toLowerCase().includes(filter),
    );
    if (!filter && t.sort === "name" && t.asc) return rows;
    return rows.sort((a, b) => {
      if (a.isDir !== b.isDir) return Number(b.isDir) - Number(a.isDir);
      const value =
        t.sort === "size"
          ? a.contentLength - b.contentLength
          : t.sort === "date"
            ? (a.timestamp ?? 0) - (b.timestamp ?? 0)
            : 0;
      return (value || a.name.localeCompare(b.name)) * (t.asc ? 1 : -1);
    });
  });
  const focused = computed(() => entries().find((e) => e.path === tab().focus));
  const selected = computed(() =>
    tab().selection.size ? entries().filter((e) => tab().selection.has(e.path)) : focused() ? [focused()!] : [],
  );
  function select(row: Entry, toggle = false, range = false) {
    const t = tab(),
      set = new Set(toggle ? t.selection : []);
    const anchor = entries().findIndex((e) => e.path === t.focus);
    if (range && anchor >= 0) {
      const last = entries().findIndex((e) => e.path === row.path);
      for (const e of entries().slice(Math.min(anchor, last), Math.max(anchor, last) + 1)) set.add(e.path);
    } else if (toggle && !set.delete(row.path)) set.add(row.path);
    previewVersion.set(undefined);
    patch({ selection: set, focus: toggle && !set.has(row.path) ? ([...set].at(-1) ?? "") : row.path });
  }
  function filter(text: string) {
    patch({ filter: text });
    const visible = new Set(entries().map((r) => r.path));
    patch({
      selection: new Set([...tab().selection].filter((p) => visible.has(p))),
      focus: visible.has(tab().focus) ? tab().focus : "",
    });
  }
  function sort(by: Tab["sort"]) {
    patch({ sort: by, asc: tab().sort !== by || !tab().asc });
  }
  function openRow(row: Entry) {
    if (row.isDir) n.navigate({ id: n.current().id, path: row.path });
    else {
      select(row);
      patch({ preview: true });
    }
  }
  const refresh = () => n.refresh(n.current());
  function folderChanged(from: Place, to?: string) {
    const update = (p: Place) => changedPlace(p, from, to);
    const history = (places: Place[], current: Place) =>
      places
        .map(update)
        .filter((p): p is Place => !!p)
        .filter((p, i, all) => key(p) !== key(all[i + 1] ?? current));
    const path = (id: string, value: string) => update({ id, path: value })?.path;
    batch(() => {
      n.folderChanged(from, to);
      tabs.update((all) =>
        all.map((t) => {
          const updated = update(t.place),
            place = updated ?? parent(from),
            id = t.place.id;
          const past = history(t.past, place),
            future = history(t.future, place);
          if (!updated) return { ...t, place, past, future, focus: "", filter: "", selection: new Set<string>() };
          const selection = new Set([...t.selection].map((p) => path(id, p)).filter((p): p is string => !!p));
          return { ...t, place, past, future, selection, focus: path(id, t.focus) ?? "" };
        }),
      );
      const clip = clipboard();
      if (clip?.id === from.id) {
        const entries = clip.entries.flatMap((e) => {
          const next = path(clip.id, e.path);
          return next ? [{ ...e, path: next }] : [];
        });
        clipboard.set(entries.length ? { ...clip, entries } : undefined);
      }
      if (key(n.current()) !== key(tab().place)) {
        previewVersion.set(undefined);
        n.navigate(tab().place, true);
      }
    });
  }
  async function deleteItems(here: Place, items: FileRef[], fromSidebar = false) {
    if (!items.length) return;
    const source = n.source(here);
    const confirmed = await ask(
      "从「" +
        (source?.name ?? "当前连接") +
        " / " +
        here.path +
        "」删除" +
        (items.length === 1 ? "「" + basename(items[0].path) + "」" : "选中的 " + items.length + " 项") +
        "？" +
        (items.some((item) => item.path.endsWith("/")) ? "目录下的所有内容将一并删除。" : "") +
        (source?.kind === "s3" ? "启用版本管理的存储桶可能保留历史版本。" : "此操作无法撤销。"),
    );
    if (!confirmed || n.source(here) !== source) return;
    if (await execute("delete", { entries: items, confirmed: true }, here, fromSidebar)) {
      for (const item of items) if (item.path.endsWith("/")) folderChanged({ id: here.id, path: item.path });
    }
  }
  let pollTimer: number | undefined,
    serial = 0;
  const destinations = new Map<string, Place>();
  async function poll(action?: string, task?: number) {
    const ticket = ++serial;
    clearTimeout(pollTimer);
    try {
      const v = await call<Overview>(action ? "task" : "tasks", {
        detail: taskWindow(),
        watch: [...renames.keys()],
        expanded: expanded(),
        action,
        task,
      });
      if (!alive || ticket !== serial) return;
      overview.set(v);
      for (const [id, move] of renames) {
        const item = v.rows.find((r) => r.id === id && r.files === undefined);
        if (item?.active || item?.retry) continue;
        renames.delete(id);
        if (item?.succeeded) {
          folderChanged(move.from, move.to);
          const folder = parent(move.from);
          if (v.count || !destinations.has(key(folder))) void n.refresh(folder);
        }
      }
      if (v.count) pollTimer = setTimeout(() => void poll(), 350);
      else {
        for (const p of destinations.values()) void n.refresh(p);
        destinations.clear();
      }
    } catch (e) {
      fail(e);
    }
  }
  function transfers() {
    taskWindow.set(true);
    Window.get("transfers")?.focus();
    void poll();
  }
  function track(place?: Place) {
    if (place) destinations.set(key(place), place);
    transfers();
  }
  function refs(rows: Entry[]): FileRef[] {
    return rows.map((r) => ({ path: r.path, size: r.unknown ? undefined : r.contentLength }));
  }
  async function execute(op: string, body: object = {}, folder = n.current(), keepSelection = false) {
    activity.set("正在处理…");
    try {
      const result = await call<{ queued?: boolean; move?: Move } | null>(op, { ...folder, ...body });
      if (result?.move) {
        const { task, from, to } = result.move;
        renames.set(task, { from: { id: folder.id, path: from }, to });
      }
      if (result?.queued) track(folder);
      else await n.refresh(folder);
      if (!keepSelection && key(n.current()) === key(folder)) patch({ selection: new Set(), focus: "" });
      panel.set(undefined);
      return true;
    } catch (e) {
      fail(e);
      void n.refresh(folder);
      return false;
    } finally {
      activity.set("");
    }
  }
  async function upload(files?: string[], folders = false) {
    const here = n.current();
    try {
      const paths =
        files ??
        (folders
          ? await FileDialog.openFolders({ title: "选择上传的文件夹" })
          : await FileDialog.openFiles({ title: "选择上传的文件" }));
      if (paths.length) await execute("upload", { files: paths }, here);
    } catch (e) {
      fail(e);
    }
  }
  async function download(extra?: { member: string; directory: boolean } | { version: string }) {
    const here = n.current(),
      row = focused(),
      items = refs(selected());
    if (!items.length && !extra) return;
    const destination = await FileDialog.openFolder({ title: "选择下载位置" });
    if (!destination) return;
    await execute(
      extra ? ("member" in extra ? "zipDownload" : "downloadVersion") : "download",
      {
        entries: items,
        destination,
        ...extra,
        ...(extra ? { path: row?.path } : {}),
      },
      here,
    );
  }
  async function context(row: Entry, point?: { x: number; y: number }) {
    const place = n.current(),
      uid = tab().uid;
    const stillHere = () => uid === tab().uid && key(place) === key(n.current()) && focused()?.path === row.path;
    if (row.path !== tab().focus) previewVersion.set(undefined);
    if (!tab().selection.has(row.path)) select(row);
    else patch({ focus: row.path });
    try {
      const list = await call<MenuItem[]>("menu", { id: place.id, path: row.path });
      if (!stillHere()) return;
      if (!point) {
        menu.set(list);
        panel.set("menu");
        return;
      }
      await Menu.popup(
        [
          row.isDir && { label: "在新标签页中打开", onSelect: () => newTab({ id: place.id, path: row.path }) },
          ...list.map((item) => ({
            label: item.enabled ? item.name : item.name + "（" + item.reason + "）",
            disabled: !item.enabled,
            destructive: item.action === "Delete",
            onSelect: () => {
              if (stillHere()) void command(item.action);
            },
          })),
          !!clipboard() && { label: "粘贴到当前目录", onSelect: () => void command("paste") },
        ],
        point,
      );
    } catch (e) {
      fail(e);
    }
  }
  async function quit() {
    if (!(await ask(overview().count ? "仍有传输进行中。取消传输并退出 Roam？" : "退出 Roam？"))) {
      Application.cancelQuitRequest();
      return;
    }
    await call("shutdown").catch(fail);
    Application.quit();
  }
  async function command(action: string) {
    if (prompt() || activity()) return;
    const here = n.current(),
      row = focused(),
      t = tab(),
      items = refs(selected());
    try {
      if (panel() === "menu") panel.set(undefined);
      switch (action) {
        case "new":
          return newTab();
        case "close":
          return closeTab(index());
        case "next":
          return show(index() + 1);
        case "prev":
          return show(index() - 1);
        case "quit":
          return quit();
        case "filter":
          return filterFocus()?.();
        case "up":
          if (here.path) n.navigate(parent(here));
          return;
        case "back":
        case "forward": {
          const p = (action === "back" ? t.past : t.future).at(-1);
          if (p) {
            change(p, action);
            n.navigate(p, true);
          }
          return;
        }
        case "Reload":
        case "reload":
          return refresh();
        case "hidden":
          n.hidden.set(!t.hidden);
          patch({ hidden: !t.hidden });
          filter(t.filter);
          return;
        case "open":
          if (row) openRow(row);
          return;
        case "preview":
          patch({ preview: !t.preview });
          return;
        case "NewFolder":
        case "mkdir":
          return openName("mkdir", here);
        case "Rename":
          if (row) openName("rename", { id: here.id, path: row.path });
          return;
        case "Copy":
        case "copy":
          if (items.length) {
            clipboard.set({ id: here.id, entries: items });
            notify("已复制 " + items.length + " 项，可在目标目录粘贴");
          }
          return;
        case "paste": {
          const clip = clipboard();
          if (clip) await execute("paste", { source: clip.id, entries: clip.entries });
          else notify("请先复制文件或目录");
          return;
        }
        case "Duplicate":
          return execute("duplicate", { entries: items });
        case "Delete":
        case "delete":
          return deleteItems(here, items);
        case "Download":
        case "download":
          await download();
          return;
        case "CopyPath":
          if (row) await copyPath({ id: here.id, path: row.path });
          return;
        case "CopyShareLink":
          if (row) {
            const text = await call<string>("share", { id: here.id, path: row.path });
            if ((await Clipboard.writeText(text)) === "failed") throw new Error("无法写入剪贴板");
            notify("已复制分享链接，1 小时内有效");
          }
          return;
        case "ShowVersions":
          if (row) {
            const list = await call<Version[]>("versions", { id: here.id, path: row.path });
            if (tab().uid === t.uid && key(here) === key(n.current()) && focused()?.path === row.path) {
              versions.set(list);
              panel.set("versions");
            }
          }
          return;
      }
    } catch (e) {
      fail(e);
    }
  }
  let writes = Promise.resolve(),
    firstSave = true;
  effect(() => {
    const settings = { prefs: n.prefs(), updates: updatePrefs(), theme: theme(), bindings: bindings() };
    queueMicrotask(() => {
      if (alive) setColorScheme(settings.theme);
    });
    if (!init.demo && !firstSave)
      writes = writes.then(() => Storage.setItem(configKey, JSON.stringify(settings))).catch(fail);
    firstSave = false;
  });
  effect(() => {
    const keys = bindings();
    const unbind = shortcuts.map(([id, , fallback]) => {
      try {
        return keymap.bind(
          keys[id] || fallback,
          () => {
            if (!panel() && !Window.get("transfers")?.state()?.focused) void command(id);
          },
          { when: "notEditing" },
        );
      } catch {
        return () => {};
      }
    });
    cleanup(() => unbind.forEach((fn) => fn()));
  });
  const escape = keymap.bind(
    "escape",
    () => {
      if (prompt()) prompt()?.finish(false);
      else if (panel()) panel.set(undefined);
      else if (tab().selection.size) patch({ selection: new Set() });
      else patch({ preview: false });
    },
    { when: "always" },
  );
  // Leave accelerators to the editable keymap so text fields keep their system shortcuts.
  function fileItem(label: string, action: string) {
    return {
      label,
      onSelect: () => {
        if (panel() || prompt()) return;
        Window.get("main")?.focus();
        void command(action);
      },
    };
  }
  Menu.setApplicationMenu([
    {
      label: "Roam",
      submenu: [
        { role: "about", label: "关于 Roam" },
        {
          label: "设置…",
          onSelect: () => {
            if (!prompt() && !panel()) {
              Window.get("main")?.focus();
              panel.set("settings");
            }
          },
        },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { label: "退出 Roam", onSelect: () => void quit() },
      ],
    },
    {
      label: "文件",
      submenu: [
        fileItem("新建标签页", "new"),
        fileItem("关闭标签页", "close"),
        { type: "separator" },
        fileItem("新建文件夹…", "mkdir"),
        fileItem("下载所选项目…", "download"),
      ],
    },
    {
      label: "显示",
      submenu: [
        fileItem("刷新", "reload"),
        fileItem("显示或隐藏预览", "preview"),
        fileItem("切换隐藏文件可见性", "hidden"),
        { label: "传输任务", onSelect: transfers },
      ],
    },
    { label: "窗口", submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "toggleFullScreen" }] },
  ]);
  const off = Application.on("quitRequest", () => {
    void quit();
  });
  cleanup(() => {
    alive = false;
    Menu.setApplicationMenu(null);
    off();
    escape();
    clearTimeout(timer);
    clearTimeout(pollTimer);
    n.dispose();
    c.dispose();
  });
  return {
    n,
    call,
    init,
    notify,
    notice,
    fail,
    ask,
    prompt,
    tabs,
    tab,
    index,
    patch,
    title,
    show,
    newTab,
    closeTab,
    panel,
    updatePrefs,
    theme,
    bindings,
    filterFocus,
    entries,
    focused,
    selected,
    select,
    sort,
    filter,
    openRow,
    context,
    menu,
    command,
    execute,
    refresh,
    upload,
    download,
    clipboard,
    activity,
    quit,
    transfers,
    overview,
    expanded,
    taskWindow,
    poll,
    editing,
    openEditor,
    testConnection,
    deleteConnection,
    sidebarMenu,
    nameTarget,
    submitName,
    replaceConnections,
    versions,
    previewVersion,
  };
}
export type Session = ReturnType<typeof controller>;
