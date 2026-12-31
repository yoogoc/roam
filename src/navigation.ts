import { batch, computed, signal } from "nsh";
import type { Entry as NativeEntry } from "nsh-opendal";
export type Entry = NativeEntry & {
  modified?: string;
  timestamp?: number;
  unknown?: boolean;
  complete?: boolean;
  etag?: string;
};
export type Storage = {
  list: (path: string, partial: (entries: Entry[]) => boolean) => Promise<Entry[]>;
  dispose: () => void;
};
export type Backend = "fs" | "s3" | "webdav" | "sftp" | "nfs" | "sharepoint" | "azblob" | "gcs";

export type Connection = {
  id: string;
  name: string;
  kind: Backend;
  local?: string;
  open: () => Storage | Promise<Storage>;
};

export type Place = { id: string; path: string };
export type Preferences = {
  pins: Place[];
  dense: boolean;
  guides: boolean;
  protocols: boolean;
  sidebarWidth: number;
  sidebarCompact: boolean;
};
export const sidebarSizes = { compact: 56, min: 208, max: 420, browserMin: 400 };
export const defaults: Preferences = {
  pins: [],
  dense: false,
  guides: true,
  protocols: true,
  sidebarWidth: 276,
  sidebarCompact: false,
};

export function sidebarWidth(width: number) {
  return Number.isFinite(width)
    ? Math.max(sidebarSizes.min, Math.min(sidebarSizes.max, Math.round(width)))
    : defaults.sidebarWidth;
}

export type Directory = {
  status: "loading" | "ready" | "error";
  entries: Entry[];
  message?: string;
};

export type TreeRow = {
  place: Place;
  depth: number;
  source: Connection;
  expanded: boolean;
  hasChildren: boolean;
  active: boolean;
  status?: "loading" | "error";
};

export const key = (p: Place) => JSON.stringify(p.id) + ":" + p.path;
export const rootOf = (c: Connection): Place => ({ id: c.id, path: "" });
export const basename = (path: string) => path.replace(/\/$/, "").split("/").pop() || "";
export function parent(p: Place): Place {
  return { id: p.id, path: p.path.slice(0, p.path.lastIndexOf("/", p.path.length - 2) + 1) };
}

// Directory paths include the trailing slash, so "foo/" never matches "foobar/".
export function changedPlace(p: Place, from: Place, to?: string): Place | undefined {
  if (p.id !== from.id || !from.path || !p.path.startsWith(from.path)) return p;
  return to ? { id: p.id, path: to + p.path.slice(from.path.length) } : undefined;
}

function formatError(e: unknown) {
  switch ((e as { code?: string })?.code) {
    case "ENOENT":
      return "位置不存在，请检查路径";
    case "EACCES":
      return "没有访问权限";
    case "ENOTSUP":
      return "连接不支持列举目录";
    default:
      return e instanceof Error ? e.message : "无法读取目录，请检查连接";
  }
}

// Operators can include the directory itself and directory names ending in '/'.
// Use the original path for identity, never a display label or array index.
const localFolders = new Map([
  ["Desktop", 0],
  ["桌面", 0],
  ["Downloads", 1],
  ["下载", 1],
  ["Documents", 2],
  ["文稿", 2],
  ["Pictures", 3],
  ["图片", 3],
]);

function directChildren(entries: Entry[], path: string, localRoot: boolean) {
  const unique = new Map<string, Entry>();
  for (const entry of entries) {
    if (!entry.path.startsWith(path)) continue;
    const relative = entry.path.slice(path.length);
    const name = entry.isDir ? relative.replace(/\/$/, "") : relative;
    if (!name || /[\/\\\0]/.test(name)) continue;
    const child = path + name + (entry.isDir ? "/" : "");
    unique.set(child, { ...entry, name, path: child });
  }
  const rank = (entry: Entry) => (localRoot && entry.isDir ? (localFolders.get(entry.name) ?? 4) : 4);
  return [...unique.values()].sort(
    (a, b) => Number(b.isDir) - Number(a.isDir) || rank(a) - rank(b) || a.name.localeCompare(b.name),
  );
}

export function createNavigation(sources: Connection[], initial: Place, preferences = defaults) {
  const connections = signal(sources);
  const current = signal(initial);
  const hidden = signal(false);
  let visit: ((p: Place) => void) | undefined;
  const prefs = signal(preferences);
  const storageOpen = signal(true);
  const pinsOpen = signal(true);
  const compact = computed(() => prefs().sidebarCompact);
  const expanded = signal(new Set<string>());
  const listings = signal(new Map<string, Directory>());
  const handles = new Map<string, Promise<Storage>>();
  const pending = new Map<string, object>();
  let disposed = false;

  function publish(id: string, dir: Directory) {
    listings.update((prev) => new Map(prev).set(id, dir));
  }

  function open(source: Connection) {
    let handle = handles.get(source.id);
    if (!handle) {
      handle = Promise.resolve(source.open());
      handles.set(source.id, handle);
      handle.catch(() => {
        if (handles.get(source.id) === handle) handles.delete(source.id);
      });
    }
    return handle;
  }

  async function load(p: Place, force = false) {
    const id = key(p);
    const source = connections().find((c) => c.id === p.id);
    if (!source || disposed || (!force && listings().has(id))) return;
    const request = {};
    pending.set(id, request);
    const previous = listings().get(id)?.entries ?? [];
    publish(id, { status: "loading", entries: previous });
    try {
      const storage = await open(source);
      if (pending.get(id) !== request) return;
      const entries = await storage.list(p.path, (partial) => {
        if (pending.get(id) !== request) return false;
        publish(id, {
          status: "loading",
          entries: directChildren(partial, p.path, source.kind === "fs" && !p.path),
        });
        return true;
      });
      if (pending.get(id) !== request) return;
      publish(id, { status: "ready", entries: directChildren(entries, p.path, source.kind === "fs" && !p.path) });
    } catch (error) {
      if (pending.get(id) === request)
        publish(id, { status: "error", entries: previous, message: formatError(error) });
    } finally {
      if (pending.get(id) === request) pending.delete(id);
    }
  }

  function reveal(p: Place) {
    const chain = [p];
    while (chain[0].path) chain.unshift(parent(chain[0]));
    batch(() => {
      storageOpen.set(true);
      const next = new Set(expanded());
      for (const dir of chain) {
        next.add(key(dir));
        void load(dir, listings().get(key(dir))?.status === "error");
      }
      expanded.set(next);
    });
  }

  function navigate(p: Place, silent = false) {
    batch(() => {
      if (!silent) visit?.(p);
      current.set(p);
      reveal(p);
    });
  }

  function folderChanged(from: Place, to?: string) {
    if (!from.path) return;
    const prefix = key(from);
    const next = new Set(expanded());
    const reload: Place[] = [];
    for (const id of expanded()) {
      if (!id.startsWith(prefix)) continue;
      next.delete(id);
      if (to) {
        const moved = { id: from.id, path: to + id.slice(prefix.length) };
        next.add(key(moved));
        reload.push(moved);
      }
    }
    for (const id of pending.keys()) if (id.startsWith(prefix)) pending.delete(id);
    listings.update((v) => new Map([...v].filter(([id]) => !id.startsWith(prefix))));
    expanded.set(next);
    const pins = new Map<string, Place>();
    for (const pin of prefs().pins) {
      const updated = changedPlace(pin, from, to);
      if (updated) pins.set(key(updated), updated);
    }
    prefs.update((v) => ({ ...v, pins: [...pins.values()] }));
    for (const p of reload) void load(p, true);
  }

  function toggle(p: Place) {
    const next = new Set(expanded());
    if (!next.delete(key(p))) {
      next.add(key(p));
      void load(p, listings().get(key(p))?.status === "error");
    }
    expanded.set(next);
  }

  const rows = computed(() => {
    const output: TreeRow[] = [];
    const state = listings(),
      open = expanded(),
      active = current();
    const walk = (source: Connection, place: Place, depth: number) => {
      const id = key(place),
        dir = state.get(id);
      const children =
        dir?.entries.filter(
          (e) =>
            e.isDir &&
            (hidden() || !e.name.startsWith(".") || (active.id === source.id && active.path.startsWith(e.path))),
        ) ?? [];
      const isOpen = open.has(id);
      const onPath = source.id === active.id && active.path.startsWith(place.path);
      const row = {
        source,
        place,
        depth,
        expanded: isOpen,
        hasChildren: dir?.status !== "ready" || !!children.length,
        active: onPath && (!isOpen || place.path === active.path),
      };
      output.push(row);
      if (!isOpen) return;
      if (dir && dir.status !== "ready") output.push({ ...row, status: dir.status, active: false });
      for (const child of children) walk(source, { id: source.id, path: child.path }, depth + 1);
    };
    for (const c of connections()) walk(c, rootOf(c), 0);
    return output;
  });

  function pin(place: Place) {
    const same = (p: Place) => key(place) === key(p);
    prefs.update((v) => ({ ...v, pins: v.pins.some(same) ? v.pins.filter((p) => !same(p)) : [...v.pins, place] }));
    pinsOpen.set(true);
  }

  function add(source: Connection) {
    if (!connections().some((c) => c.id === source.id)) connections.update((prev) => [...prev, source]);
    navigate(rootOf(source));
  }

  function remove(id: string, retainPins = false) {
    const home = connections()[0];
    if (id === home.id) return;
    const prefix = key({ id, path: "" });
    const keep = (k: string) => !k.startsWith(prefix);
    for (const k of pending.keys()) if (!keep(k)) pending.delete(k);
    handles.get(id)?.then(
      (op) => op.dispose(),
      () => {},
    );
    handles.delete(id);
    batch(() => {
      connections.update((v) => v.filter((c) => c.id !== id));
      expanded.update((v) => new Set([...v].filter(keep)));
      listings.update((v) => new Map([...v].filter(([k]) => keep(k))));
      if (!retainPins) prefs.update((v) => ({ ...v, pins: v.pins.filter((p) => p.id !== id) }));
      if (current().id === id) navigate(rootOf(home));
    });
  }

  function dispose() {
    disposed = true;
    pending.clear();
    for (const handle of handles.values())
      handle.then(
        (op) => op.dispose(),
        () => {},
      );
    handles.clear();
  }

  navigate(initial);
  return {
    connections,
    current,
    open,
    reveal,
    folderChanged,
    hidden,
    onVisit: (fn: (p: Place) => void) => {
      visit = fn;
    },
    fill: (place: Place, updates: Entry[]) => {
      const id = key(place),
        dir = listings().get(id);
      if (!dir || dir.status !== "ready") return;
      const extra = new Map(updates.map((e) => [e.path, e]));
      publish(id, { ...dir, entries: dir.entries.map((e) => extra.get(e.path) ?? e) });
    },
    rows,
    prefs,
    storageOpen,
    pinsOpen,
    compact,
    toggleSidebar: () => prefs.update((v) => ({ ...v, sidebarCompact: !v.sidebarCompact })),
    navigate,
    toggle,
    pin,
    add,
    remove,
    dispose,
    refresh: (p: Place) => load(p, true),
    directory: computed(() => listings().get(key(current()))),
    source: (p: Place) => connections().find((c) => c.id === p.id),
  };
}
export type Navigation = ReturnType<typeof createNavigation>;
