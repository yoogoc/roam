import { computed, effect, Image, List, type ListRef, Scroll, signal, Text, View } from "nsh";
import { TitleBar } from "nsh/base";
import { basename, key, rootOf, type Connection, type Navigation, type Place, type TreeRow } from "./navigation";
import { Action, colors, Hint, Icon, logo, serviceIcon, size, titleBarHeight } from "./ui";

export type TransferSummary = { count: number; speed: number; fraction?: number };
type ConnectionRows = {
  nav: Navigation;
  sidebarMenu: (place: Place, point: { x: number; y: number }) => void;
};
type SidebarProps = ConnectionRows & {
  transfers: TransferSummary;
  add: () => void;
  showTransfers: () => void;
  settings: () => void;
};

export const protocol = {
  sftp: "SFTP",
  nfs: "NFS",
  gcs: "GCS",
  azblob: "Azure",
  sharepoint: "SharePoint",
  fs: "本机",
  s3: "S3",
  webdav: "WebDAV",
};
const tone = {
  sftp: "purple",
  nfs: "purple",
  gcs: "blue",
  azblob: "blue",
  sharepoint: "green",
  fs: "blue",
  s3: "gold",
  webdav: "purple",
} as const;
const nameAt = (p: Place, c?: Connection) => basename(p.path) || c?.name || "失效位置";
const fullName = (p: Place, c?: Connection) => (c?.name ?? "连接已失效") + " / " + p.path;

function Section(p: { nav: Navigation; pins?: boolean; action: () => void }) {
  const open = p.pins ? p.nav.pinsOpen : p.nav.storageOpen;
  const title = p.pins ? "常用位置" : "存储位置";
  const pinned = () => p.nav.prefs().pins.some((item) => key(item) === key(p.nav.current()));
  return (
    <View class="flex-row items-center justify-between pl-2" style={{ height: 32 }}>
      <View
        role="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open() }}
        onPress={() => open.set(!open())}
        class="flex-row items-center gap-1 flex-1 h-full"
      >
        <Text style={{ fontSize: 12, fontWeight: 600, color: colors().muted }}>{title}</Text>
        <Icon name={open() ? "down" : "right"} color={colors().muted} size={13} />
      </View>
      <Action
        id={p.pins ? "pin" : "add"}
        name={p.pins ? (pinned() ? "unpin" : "pin") : "plus"}
        label={p.pins ? (pinned() ? "取消固定当前目录" : "固定当前目录") : "添加连接"}
        press={p.action}
      />
    </View>
  );
}

function Favorites(p: ConnectionRows) {
  const n = p.nav;
  return (
    <View style={{ marginTop: 7, marginBottom: 17 }}>
      <Section nav={n} pins action={() => n.pin(n.current())} />
      <If when={n.pinsOpen()}>
        <If when={!n.prefs().pins.length}>
          <Text class="pl-2 py-2" style={{ fontSize: 12, color: colors().muted }}>
            点图钉固定当前目录
          </Text>
        </If>
        <Each of={n.prefs().pins} key={key}>
          {(place) => {
            const connection = () => n.source(place());
            const label = () => nameAt(place(), connection());
            const here = () => key(place()) === key(n.current());
            const hover = signal(false);
            return (
              <View
                class="flex-row items-center pl-1 pr-3 rounded-lg"
                style={{ height: n.prefs().dense ? 30 : 36 }}
                hoverStyle={{ backgroundColor: colors().hover }}
                onContextMenu={(e) => p.sidebarMenu(place(), e.pagePosition)}
              >
                <View
                  class="items-center justify-center h-full"
                  style={{ width: 30 }}
                  role="button"
                  accessibilityLabel={"取消固定 " + label()}
                  tooltip={<Hint label="取消固定" />}
                  onMouseEnter={() => hover.set(true)}
                  onMouseLeave={() => hover.set(false)}
                  onPress={() => n.pin(place())}
                >
                  <Icon name={hover() ? "unpin" : "star"} color={colors().gold} />
                </View>
                <View
                  class="flex-row items-center gap-2 flex-1 h-full"
                  role="button"
                  accessibilityState={{ current: here() ? "location" : false, disabled: !connection() }}
                  accessibilityLabel={"前往常用位置 " + label()}
                  tooltip={<Hint label={fullName(place(), connection())} />}
                  onPress={() => {
                    if (connection()) n.navigate(place());
                  }}
                >
                  <Text style={{ flex: 1, numberOfLines: 1, fontSize: 14, color: colors().ink }}>{label()}</Text>
                  <If
                    when={here()}
                    else={
                      <Text style={{ fontSize: 11.5, color: colors().muted }}>
                        {!connection() ? "连接已失效" : n.prefs().protocols ? protocol[connection()!.kind] : ""}
                      </Text>
                    }
                  >
                    <Icon name="check" color={colors().green} size={15} />
                  </If>
                </View>
              </View>
            );
          }}
        </Each>
      </If>
    </View>
  );
}

function Branch(p: ConnectionRows & { row: TreeRow }) {
  const row = () => p.row;
  const n = p.nav;
  const at = () => row().place;
  const top = () => !at().path;
  const name = () => nameAt(at(), row().source);
  const selected = () => row().active;
  const level = () => Math.min(row().depth, 7);
  const indent = () => level() * 19;
  const isSource = () => top() && at().id === n.current().id;
  const glyph = () => {
    if (top()) return serviceIcon(row().source.kind);
    if (row().source.kind === "fs" && /^(下载|Downloads)\/$/.test(at().path)) return "download";
    return row().expanded && row().hasChildren ? "opened" : "folder";
  };
  const hint = () => {
    if (selected() && n.current().path !== at().path) return basename(n.current().path);
    if (top() && n.prefs().protocols && row().source.kind !== "fs") return protocol[row().source.kind];
    return "";
  };
  return (
    <View style={{ height: n.prefs().dense ? 31 : 36, paddingVertical: 1 }}>
      <If when={n.prefs().guides}>
        <Each of={Array.from({ length: level() }, (_, i) => i)}>
          {(i) => (
            <View
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                width: 1,
                left: 15 + i() * 19,
                backgroundColor: colors().line,
              }}
            />
          )}
        </Each>
      </If>
      <If
        when={row().status}
        else={
          <View
            class="flex-row flex-1 items-center rounded-lg"
            onContextMenu={(e) => p.sidebarMenu(at(), e.pagePosition)}
            style={{
              paddingLeft: indent() + 4,
              paddingRight: 9,
              backgroundColor: selected() ? colors().tint : undefined,
            }}
            hoverStyle={{ backgroundColor: selected() ? colors().tint : colors().hover }}
          >
            <If when={selected()}>
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  width: 3,
                  height: 16,
                  backgroundColor: colors().fill,
                  borderRadius: 2,
                }}
              />
            </If>
            <View style={{ width: 22 }} class="h-full justify-center">
              <If when={row().hasChildren}>
                <View
                  role="button"
                  class="flex-1 items-center justify-center rounded-md"
                  onPress={() => n.toggle(at())}
                  accessibilityState={{ expanded: row().expanded }}
                  accessibilityLabel={(row().expanded ? "收起 " : "展开 ") + name()}
                  hoverStyle={{ backgroundColor: colors().line }}
                >
                  <Icon
                    name={row().expanded ? "down" : "right"}
                    size={14}
                    color={selected() ? colors().green : colors().muted}
                  />
                </View>
              </If>
            </View>
            <View
              class="flex-row items-center gap-2 flex-1 h-full"
              role="button"
              testID={"tree:" + at().id + ":" + at().path}
              tooltip={<Hint label={fullName(at(), row().source)} />}
              accessibilityLabel={"打开 " + name()}
              accessibilityState={{ current: selected() ? "location" : false }}
              onPress={() => n.navigate(at())}
            >
              <Icon
                name={glyph()}
                color={selected() ? colors().green : top() ? colors()[tone[row().source.kind]] : colors().folder}
              />
              <Text
                style={{
                  flex: 1,
                  numberOfLines: 1,
                  textOverflow: "ellipsis-middle",
                  fontSize: 14,
                  fontWeight: selected() || isSource() ? 600 : 400,
                  color: selected() ? colors().green : colors().ink,
                }}
              >
                {name()}
              </Text>
              <If when={!!hint()}>
                <Text style={{ maxWidth: 68, numberOfLines: 1, fontSize: 11, color: colors().muted }}>
                  {hint()}
                </Text>
              </If>
            </View>
          </View>
        }
      >
        <View
          class="flex-1 justify-center"
          style={{ paddingLeft: indent() + 28 }}
          role={row().status === "error" ? "button" : undefined}
          onPress={() => {
            if (row().status === "error") void n.refresh(at());
          }}
        >
          <Text style={{ fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
            {row().status === "loading" ? "正在读取…" : "读取失败，点击重试"}
          </Text>
        </View>
      </If>
    </View>
  );
}

function Progress(p: { progress: TransferSummary }) {
  const percent = () => Math.round(Math.min(1, Math.max(0, p.progress.fraction ?? 0)) * 100);
  const ring = () =>
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36" fill="none" stroke-width="3">' +
        '<circle cx="18" cy="18" r="15.9155" stroke="' +
        colors().line +
        '"/>' +
        (percent() > 0
          ? '<circle cx="18" cy="18" r="15.9155" transform="rotate(-90 18 18)" stroke="' +
            colors().fill +
            '" stroke-dasharray="' +
            percent() +
            ' 100"/>'
          : "") +
        "</svg>",
    );
  return (
    <View class="items-center justify-center" style={{ width: 32, height: 32 }}>
      <Image src={ring()} style={{ position: "absolute", width: 32, height: 32 }} />
      <Icon name="transfer" size={16} color={colors().green} />
    </View>
  );
}

function Footer(p: SidebarProps) {
  const t = () => p.transfers;
  return (
    <View
      class="flex-row items-center gap-2 mx-3 px-1"
      style={{ height: 72, borderTopWidth: 1, borderColor: colors().line }}
    >
      <View
        class="flex-row items-center flex-1 gap-2 rounded-lg p-1"
        role="button"
        accessibilityLabel="传输任务"
        onPress={() => p.showTransfers()}
        hoverStyle={{ backgroundColor: colors().hover }}
      >
        <Progress progress={t()} />
        <View class="flex-1 gap-0.5">
          <View class="flex-row items-center gap-2">
            <Text style={{ fontSize: 13, fontWeight: 550, color: colors().ink }}>传输任务</Text>
            <If when={t().count > 0}>
              <Text
                class="px-1 rounded"
                style={{ fontSize: 11, backgroundColor: colors().tint, color: colors().green }}
              >
                {t().count}
              </Text>
            </If>
          </View>
          <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1 }}>
            {t().count
              ? size(t().speed) + "/s" + (t().fraction == null ? "" : " · " + Math.round(t().fraction! * 100) + "%")
              : "暂无进行中的任务"}
          </Text>
        </View>
      </View>
      <Action name="settings" label="侧边栏设置" press={p.settings} />
    </View>
  );
}

const rowKey = (r: TreeRow) => key(r.place) + (r.status ?? "");
export function Sidebar(p: SidebarProps) {
  const n = p.nav;
  const visible = computed(() => (n.storageOpen() ? n.rows() : []));
  let list: ListRef | undefined;
  let viewport = new Set<string>();
  let revealed = "";
  // A pin or the file pane may target a row that mounts after an async listing.
  effect(() => {
    const target = key(n.current());
    if (n.compact() || !n.storageOpen() || revealed === target) return;
    const index = visible().findIndex((row) => row.active && key(row.place) === target);
    if (index < 0) return;
    revealed = target;
    if (viewport.size && !viewport.has(target)) list?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  });
  return (
    <View testID="sidebar" class="flex-1" style={{ backgroundColor: colors().bg }}>
      <View class="flex-1 flex-col" style={{ display: n.compact() ? "none" : "flex" }}>
        <TitleBar testID="sidebar-title" style={{ height: titleBarHeight }}>
          <View class="flex-row flex-1 items-center gap-1.5 px-3">
            <Image src={logo} style={{ width: 20, height: 20 }} />
            <Text
              style={{
                flex: 1,
                fontSize: 15,
                fontWeight: 650,
                letterSpacing: -0.5,
                color: colors().ink,
                numberOfLines: 1,
              }}
            >
              Roam
            </Text>
            <Action name="panel" label="收起侧边栏" press={n.toggleSidebar} />
          </View>
        </TitleBar>
        <List
          each={visible()}
          keyExtractor={rowKey}
          estimatedItemSize={n.prefs().dense ? 31 : 36}
          ref={(node) => {
            list = node;
          }}
          onViewableItemsChange={(event) => {
            viewport = new Set(event.viewableItems.map((v) => v.key));
          }}
          style={{ flex: 1, marginHorizontal: 11 }}
          testID="sidebar-list"
          header={() => (
            <View>
              <Favorites nav={n} sidebarMenu={p.sidebarMenu} />
              <Section nav={n} action={p.add} />
            </View>
          )}
        >
          {(r) => <Branch row={r()} nav={n} sidebarMenu={p.sidebarMenu} />}
        </List>
        <Footer {...p} />
      </View>
      <If when={n.compact()}>
        <View
          style={{ height: titleBarHeight, borderBottomWidth: 1, borderColor: colors().line }}
          desktop={{ windowDrag: true }}
        />
        <View class="flex-1 items-center gap-3 py-4" style={{ borderRightWidth: 1, borderColor: colors().line }}>
          <Scroll class="flex-1">
            <Each of={n.connections()}>
              {(c) => (
                <View onContextMenu={(e) => p.sidebarMenu(rootOf(c()), e.pagePosition)}>
                  <Action
                    name={serviceIcon(c().kind)}
                    label={c().name}
                    active={n.current().id === c().id}
                    press={() => n.navigate(rootOf(c()))}
                  />
                </View>
              )}
            </Each>
            <Action name="plus" label="添加连接" press={p.add} />
          </Scroll>
          <Action name="transfer" label="传输任务" press={p.showTransfers} />
          <Action name="settings" label="侧边栏设置" press={p.settings} />
        </View>
      </If>
    </View>
  );
}
