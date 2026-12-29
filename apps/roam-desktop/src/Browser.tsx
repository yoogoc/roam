import { cleanup, computed, effect, List, type ListRef, Scroll, type ScrollRef, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Action, Button, colors, Hint, Icon, size } from "./ui";
import { type Session } from "./session";
import { droppedPaths } from "./connections";
import { key, type Entry } from "./navigation";

export const inputStyle = () => ({
  height: 33,
  borderWidth: 1,
  borderColor: colors().line,
  borderRadius: 7,
  paddingHorizontal: 9,
  fontSize: 13,
  color: colors().ink,
  backgroundColor: colors().surface,
});
type Props = { s: Session };

function Tabs(props: Props) {
  const s = props.s;
  const width = signal(0);
  const tabWidth = 156,
    gap = 4;
  let offset = 0,
    strip: ScrollRef | undefined;
  effect(() => {
    const left = s.index() * (tabWidth + gap),
      right = left + tabWidth,
      w = width();
    if (!w) return;
    const x = left < offset ? left : right > w + offset ? right - w : offset;
    if (x === offset) return;
    const timer = setTimeout(() => strip?.scrollTo({ x, animated: false }), 0);
    cleanup(() => clearTimeout(timer));
  });
  return (
    <View
      class="flex-row items-center px-2 gap-1"
      style={{ height: 46, backgroundColor: colors().bg, borderBottomWidth: 1, borderColor: colors().line }}
    >
      <Scroll
        horizontal
        class="flex-1"
        contentClass="flex-row items-center"
        contentStyle={{ gap }}
        onLayout={(e) => width.set(e.bounds.size.width)}
        onScroll={(e) => (offset = e.offset.x)}
        ref={(node) => {
          strip = node;
        }}
      >
        <Each of={s.tabs()} key={(tab) => tab.uid}>
          {(tab, i) => (
            <View
              class="flex-row items-center pl-3 rounded-lg"
              style={{
                height: 33,
                width: tabWidth,
                flexShrink: 0,
                backgroundColor: s.index() === i() ? colors().surface : undefined,
              }}
              hoverStyle={{ backgroundColor: colors().hover }}
            >
              <View
                role="button"
                class="flex-row items-center gap-2 flex-1 h-full"
                accessibilityLabel={"标签 " + s.title(tab().place)}
                accessibilityState={{ selected: s.index() === i() }}
                onPress={() => s.show(i())}
                tooltip={<Hint label={(s.n.source(tab().place)?.name ?? "") + " / " + tab().place.path} />}
              >
                <Icon name="folder" size={15} color={s.index() === i() ? colors().green : colors().folder} />
                <Text
                  style={{
                    flex: 1,
                    numberOfLines: 1,
                    fontSize: 13,
                    color: s.index() === i() ? colors().green : colors().muted,
                    fontWeight: 550,
                  }}
                >
                  {s.title(tab().place)}
                </Text>
              </View>
              <Action label={"关闭标签 " + s.title(tab().place)} name="close" press={() => void s.closeTab(i())} />
            </View>
          )}
        </Each>
      </Scroll>
      <Action name="plus" label="新建标签页" press={() => s.newTab()} />
      <Action name="eye" label="预览" active={s.tab().preview} press={() => void s.command("preview")} />
    </View>
  );
}

function Toolbar(props: Props) {
  const s = props.s;
  const n = s.n;
  const crumbs = computed(() => {
    const here = n.current(),
      rows = [{ label: n.source(here)?.name ?? "", path: "" }];
    let path = "";
    for (const name of here.path.split("/").filter(Boolean)) {
      path += name + "/";
      rows.push({ path, label: name });
    }
    return rows;
  });
  const path = () =>
    crumbs()
      .map((c) => c.label)
      .join(" / ");
  return (
    <View class="gap-2 p-2" style={{ borderBottomWidth: 1, borderColor: colors().line }}>
      <View class="flex-row items-center">
        <Action label="后退" name="back" press={() => void s.command("back")} />
        <Action label="前进" name="next" press={() => void s.command("forward")} />
        <Action label="上一级" name="up" press={() => void s.command("up")} />
        <View
          role="button"
          class="flex-1 mx-1 px-2 rounded-lg justify-center"
          accessibilityLabel="前往目录"
          style={{ height: 32, backgroundColor: colors().bg }}
          tooltip={<Hint label="输入路径或选择上级目录" />}
          onPress={() => s.panel.set("location")}
        >
          <Text
            testID="path"
            style={{
              color: colors().ink,
              fontSize: 14,
              fontWeight: 550,
              numberOfLines: 1,
              textOverflow: "ellipsis-middle",
            }}
          >
            {path()}
          </Text>
        </View>
        <Action label="刷新" name="refresh" press={() => void s.refresh()} />
      </View>
      <View class="flex-row items-center gap-1">
        <Action name="addfolder" label="新建文件夹" press={() => void s.command("mkdir")} />
        <Action name="upload" label="上传" press={() => s.panel.set("upload")} />
        <Action name="download" label="下载" press={() => void s.command("download")} />
        <Action name="paste" label="粘贴" active={!!s.clipboard()} press={() => void s.command("paste")} />
        <Action name="hidden" label="显示隐藏文件" active={s.tab().hidden} press={() => void s.command("hidden")} />
        <View class="flex-1" />
        <Input
          ref={(node) => s.filterFocus.set(() => node.focus())}
          testID="filter"
          style={{ ...inputStyle(), width: "39%", maxWidth: 260 }}
          placeholder="筛选当前目录"
          value={s.tab().filter}
          onChange={(e) => s.filter(e.value)}
        />
      </View>
    </View>
  );
}

function FileRow(p: { s: Session; row: Entry; wide: boolean }) {
  const s = p.s,
    r = () => p.row;
  const checked = () => s.tab().selection.has(r().path);
  const active = () => checked() || s.tab().focus === r().path;
  return (
    <View
      class="flex-row items-center rounded-lg px-1"
      style={{ height: 37, backgroundColor: active() ? colors().tint : undefined }}
      hoverStyle={{ backgroundColor: active() ? colors().tint : colors().hover }}
      onContextMenu={(e) => void s.context(r(), e.pagePosition)}
    >
      <Action
        name={checked() ? "selected" : "square"}
        label={"勾选 " + r().name}
        active={checked()}
        press={() => s.select(r(), true)}
      />
      <View
        class="flex-row flex-1 gap-2 h-full items-center"
        role="button"
        accessibilityLabel={(r().isDir ? "进入 " : "选择 ") + r().name}
        accessibilityState={{ selected: active() }}
        testID={"file:" + r().path}
        onPress={(e) => {
          if (e.modifiers.control || e.modifiers.platform || e.modifiers.shift)
            s.select(r(), e.modifiers.control || e.modifiers.platform, e.modifiers.shift);
          else if (r().isDir || e.clickCount > 1) s.openRow(r());
          else s.select(r());
        }}
      >
        <Icon name={r().isDir ? "folder" : "file"} color={r().isDir ? colors().blue : colors().icon} />
        <Text
          style={{
            flex: 1,
            color: active() ? colors().green : colors().ink,
            fontSize: 14,
            numberOfLines: 1,
            textOverflow: "ellipsis-middle",
          }}
        >
          {r().name}
        </Text>
        <Text style={{ width: 78, fontSize: 12, textAlign: "right", color: colors().muted }}>
          {r().isDir || r().unknown ? "—" : size(r().contentLength)}
        </Text>
        <If when={p.wide}>
          <Text style={{ width: 138, fontSize: 12, textAlign: "right", color: colors().muted }}>
            {r().modified || "—"}
          </Text>
        </If>
      </View>
      <Action name="more" label={"操作 " + r().name} press={() => void s.context(r())} />
    </View>
  );
}

export function Files(props: Props) {
  const s = props.s;
  const wide = signal(false),
    drag = signal(false);
  const dir = s.n.directory;
  const sorted = (by: "name" | "size" | "date", label: string) =>
    label + (s.tab().sort === by ? (s.tab().asc ? " ↑" : " ↓") : "");
  const checked = () => s.tab().selection.size;
  const all = () => checked() > 0 && checked() === s.entries().length;
  let list: ListRef | undefined,
    previous = "",
    timer: number | undefined;
  const positions = new Map<number, number>();
  effect(() => {
    const t = s.tab(),
      id = t.uid + key(t.place);
    if (previous === id) return;
    if (previous.startsWith(String(t.uid) + '"')) positions.delete(t.uid);
    previous = id;
    list?.scrollToOffset({ offset: positions.get(t.uid) ?? 0, animated: false });
  });
  const visible = signal<string[]>([]);
  effect(() => {
    const here = s.n.current(),
      paths = new Set(visible()),
      data = dir();
    if (data?.status !== "ready") return;
    const rows = data.entries.filter((r) => paths.has(r.path) && !r.complete).map((r) => ({ path: r.path }));
    if (!rows.length) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void s
        .call<Entry[]>("metadata", { ...here, entries: rows })
        .then((updates) => {
          if (dir() === data && updates.length) s.n.fill(here, updates);
        })
        .catch(() => {});
    }, 100);
  });
  cleanup(() => clearTimeout(timer));
  return (
    <View
      class="flex-1"
      onLayout={(e) => wide.set(e.bounds.size.width > 520)}
      onFileDragEnter={() => drag.set(true)}
      onFileDragLeave={() => drag.set(false)}
      onFileDrop={(e) => {
        drag.set(false);
        try {
          const files = droppedPaths(e.uris);
          if (files.length) void s.upload(files);
          else s.notify("请拖入本机文件或文件夹");
        } catch (e) {
          s.fail(e);
        }
      }}
    >
      <View class="flex-row items-center mx-2 px-1" style={{ height: 34 }}>
        <Action
          label="全选"
          name={all() ? "selected" : "square"}
          press={() => s.patch({ selection: new Set(all() ? [] : s.entries().map((r) => r.path)) })}
        />
        <View class="flex-1" role="button" onPress={() => s.sort("name")}>
          <Text style={{ fontSize: 12, color: colors().muted }}>{sorted("name", "名称")}</Text>
        </View>
        <View role="button" onPress={() => s.sort("size")}>
          <Text style={{ width: 78, textAlign: "right", fontSize: 12, color: colors().muted }}>
            {sorted("size", "大小")}
          </Text>
        </View>
        <If when={wide()}>
          <View role="button" onPress={() => s.sort("date")}>
            <Text style={{ width: 146, textAlign: "right", fontSize: 12, color: colors().muted }}>
              {sorted("date", "修改时间")}
            </Text>
          </View>
        </If>
        <View style={{ width: 30 }} />
      </View>
      <If when={dir()?.status === "error"}>
        <View class="flex-row items-center gap-2 mx-4 my-2">
          <Text class="flex-1" style={{ fontSize: 13, color: colors().gold }}>
            {dir()?.message}
          </Text>
          <Button label="重试" press={() => void s.refresh()} />
        </View>
      </If>
      <List
        each={s.entries()}
        keyExtractor={(r) => r.path}
        estimatedItemSize={37}
        testID="files"
        ref={(node) => {
          list = node;
        }}
        onScroll={(e) => positions.set(s.tab().uid, e.offset.y)}
        onViewableItemsChange={(e) => visible.set(e.viewableItems.map((i) => i.item.path))}
        style={{ flex: 1, marginHorizontal: 8 }}
        empty={() => (
          <Text class="py-8" style={{ fontSize: 14, textAlign: "center", color: colors().muted }}>
            {dir()?.status !== "ready" ? "" : s.tab().filter ? "未找到匹配项目" : "此文件夹为空"}
          </Text>
        )}
      >
        {(r) => <FileRow s={s} row={r()} wide={wide()} />}
      </List>
      <If when={checked() > 0}>
        <View class="flex-row items-center px-3 py-1 gap-1" style={{ backgroundColor: colors().tint }}>
          <Text class="flex-1" style={{ fontSize: 13, color: colors().green }}>
            已选 {checked()} 项
          </Text>
          <Action name="copy" label="复制所选" press={() => void s.command("copy")} />
          <Action name="download" label="批量下载" press={() => void s.command("download")} />
          <Action name="remove" label="删除所选" press={() => void s.command("delete")} />
          <Action name="close" label="清除选择" press={() => s.patch({ selection: new Set(), focus: "" })} />
        </View>
      </If>
      <View
        class="flex-row items-center px-4"
        style={{ height: 36, borderTopWidth: 1, borderColor: colors().line }}
      >
        <Text style={{ flex: 1, fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
          {s.activity() || s.entries().length + " 个项目" + (dir()?.status === "loading" ? " · 正在读取…" : "")}
        </Text>
        <If when={!!s.focused()}>
          <Text style={{ maxWidth: "52%", numberOfLines: 1, fontSize: 12, color: colors().muted }}>
            {s.focused()?.name}
          </Text>
        </If>
      </View>
      <If when={drag()}>
        <View
          class="absolute inset-0 items-center justify-center"
          style={{
            pointerEvents: "none",
            backgroundColor: colors().tint,
            borderColor: colors().green,
            borderWidth: 2,
          }}
        >
          <Text style={{ fontSize: 16, color: colors().green }}>松开以上传到当前目录</Text>
        </View>
      </If>
    </View>
  );
}
export function BrowserHeader(props: Props) {
  const s = props.s;
  return (
    <View>
      <Tabs s={s} />
      <Toolbar s={s} />
    </View>
  );
}
