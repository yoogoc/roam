import { AudioPlayer, cleanup, Clipboard, computed, effect, Image, List, Scroll, signal, Text, View } from "nsh";
import { TextView } from "nsh/base";
import { Action, Button, colors, Hint, Icon, size } from "./ui";
import type { Session } from "./session";
type Node = { name: string; dir: boolean; path?: string; depth: number };
type Preview = {
  kind: string;
  body?: string;
  image?: string;
  images?: string[];
  audio?: string;
  rows?: Node[];
  data?: string[][];
  columns?: [string, string][];
  sources?: string[];
  offset?: number;
  more?: boolean;
  pages?: number;
  token?: number;
  zip?: boolean;
  structured?: boolean;
  truncated?: boolean;
};
type Options = { page: number; source: number; column?: number; descending?: boolean; zoom: number };
const first: Options = { page: 0, source: 0, zoom: 1 };

function Tree(p: { s: Session; data: Preview; closed: Set<number>; toggle: (index: number) => void }) {
  const nodes = computed(() => {
    const rows: { node: Node; i: number }[] = [];
    let stop = Infinity;
    (p.data.rows ?? []).forEach((node, i) => {
      if (node.depth > stop) return;
      rows.push({ node, i });
      stop = p.closed.has(i) ? node.depth : Infinity;
    });
    return rows;
  });
  return (
    <List each={nodes()} keyExtractor={(e) => String(e.i)} style={{ flex: 1 }} estimatedItemSize={31}>
      {(r) => {
        const item = () => r().node;
        return (
          <View
            class="flex-row items-center pr-2"
            style={{ height: 31, paddingLeft: 8 + Math.min(8, item().depth) * 13 }}
            hoverStyle={{ backgroundColor: colors().hover }}
          >
            <View
              class="flex-1 h-full flex-row gap-1 items-center"
              role="button"
              accessibilityLabel={"预览项 " + item().name}
              tooltip={<Hint label={item().name} />}
              onPress={() => {
                if (item().dir) p.toggle(r().i);
              }}
            >
              <Icon name={item().dir ? (p.closed.has(r().i) ? "right" : "down") : "file"} size={14} />
              <Text
                style={{
                  flex: 1,
                  fontSize: 13,
                  color: colors().ink,
                  numberOfLines: 1,
                  textOverflow: "ellipsis-middle",
                }}
              >
                {item().name}
              </Text>
            </View>
            <If when={p.data.zip}>
              <Action
                name="download"
                label={"下载成员 " + item().name}
                press={() => void p.s.download({ member: item().path!, directory: item().dir }).catch(p.s.fail)}
              />
            </If>
          </View>
        );
      }}
    </List>
  );
}

function Table(p: { data: Preview; options: Options; go: (opt: Partial<Options>) => void }) {
  return (
    <View class="flex-1">
      <If when={(p.data.sources?.length ?? 0) > 1}>
        <Scroll horizontal style={{ height: 42 }} contentClass="flex-row items-center gap-1 px-2">
          <Each of={p.data.sources}>
            {(name, i) => (
              <Button
                label={name()}
                primary={i() === p.options.source}
                press={() => p.go({ ...first, source: i(), column: undefined })}
              />
            )}
          </Each>
        </Scroll>
      </If>
      <Scroll horizontal class="flex-1">
        <View style={{ width: 46 + (p.data.columns?.length ?? 0) * 144 }}>
          <View class="flex-row items-center" style={{ height: 32, backgroundColor: colors().bg }}>
            <Text style={{ width: 46, textAlign: "center", color: colors().muted }}>#</Text>
            <Each of={p.data.columns}>
              {(col, i) => (
                <View
                  role="button"
                  tooltip={<Hint label={col()[0] + " · " + col()[1]} />}
                  class="px-2 justify-center h-full"
                  style={{ width: 144 }}
                  onPress={() =>
                    p.go({ page: 0, column: i(), descending: p.options.column === i() && !p.options.descending })
                  }
                >
                  <Text style={{ fontSize: 13, color: colors().green, fontWeight: 600, numberOfLines: 1 }}>
                    {col()[0] + (p.options.column === i() ? (p.options.descending ? " ↓" : " ↑") : "")}
                  </Text>
                </View>
              )}
            </Each>
          </View>
          <List each={p.data.data ?? []} estimatedItemSize={30} style={{ flex: 1 }}>
            {(row, i) => (
              <View
                class="flex-row items-center"
                style={{ height: 30, borderBottomWidth: 1, borderColor: colors().line }}
              >
                <Text style={{ color: colors().muted, width: 46, textAlign: "center", fontSize: 11 }}>
                  {(p.data.offset ?? 0) + i() + 1}
                </Text>
                <Each of={row()} key="index">
                  {(cell) => (
                    <Text
                      class="px-2"
                      style={{
                        userSelect: "text",
                        width: 144,
                        fontSize: 12,
                        color: colors().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {cell()}
                    </Text>
                  )}
                </Each>
              </View>
            )}
          </List>
        </View>
      </Scroll>
    </View>
  );
}

function Audio(p: { file: string }) {
  const eWidth = signal(1);
  const player = new AudioPlayer("file://" + encodeURI(p.file));
  const seconds = signal(0),
    duration = signal(0),
    playing = signal(false),
    error = signal("");
  const time = (sec: number) =>
    Number.isFinite(sec) ? Math.floor(sec / 60) + ":" + String(Math.floor(sec) % 60).padStart(2, "0") : "—";
  player.on("load", (v) => duration.set(v.duration));
  player.on("progress", (v) => {
    seconds.set(v.currentTime);
    duration.set(v.duration);
  });
  const ended = signal(false);
  player.on("end", () => {
    playing.set(false);
    ended.set(true);
  });
  function seek(t: number) {
    const target = Math.max(0, Math.min(duration() || 0, t));
    player.seek(target);
    seconds.set(target);
    ended.set(false);
  }
  player.on("error", () => {
    playing.set(false);
    error.set("音频解码失败");
  });
  player.preload();
  cleanup(() => player.dispose());
  return (
    <View class="gap-3">
      <View class="flex-row gap-2 items-center">
        <Button label="后退 10 秒" press={() => seek(seconds() - 10)} />
        <Button
          primary
          label={playing() ? "暂停" : ended() ? "重播" : "播放"}
          press={() => {
            if (playing()) {
              player.pause();
              playing.set(false);
            } else {
              if (ended()) seek(0);
              void player
                .play()
                .then(() => playing.set(true))
                .catch(() => error.set("无法播放音频"));
            }
          }}
        />
        <Button label="前进 10 秒" press={() => seek(seconds() + 10)} />
      </View>
      <View
        role="button"
        class="h-6 justify-center"
        onPress={(e) => {
          if (duration() > 0) seek((duration() * e.position.x) / eWidth());
        }}
        onLayout={(e) => eWidth.set(Math.max(1, e.bounds.size.width))}
      >
        <View class="rounded" style={{ height: 6, backgroundColor: colors().line }}>
          <View
            class="rounded"
            style={{
              height: 6,
              width: (Math.min(100, (100 * seconds()) / (duration() || 1)) + "%") as `${number}%`,
              backgroundColor: colors().fill,
            }}
          />
        </View>
      </View>
      <Text style={{ fontSize: 13, color: colors().muted }}>
        {error() || time(seconds()) + " / " + time(duration())}
      </Text>
    </View>
  );
}

export function Inspector(props: { s: Session }) {
  const s = props.s;
  const collapsed = signal(new Set<number>());
  function toggle(index: number) {
    const next = new Set(collapsed());
    if (!next.delete(index)) next.add(index);
    collapsed.set(next);
  }
  function toggleAll() {
    const next = new Set<number>();
    if (!collapsed().size)
      result()?.rows?.forEach((r, i) => {
        if (r.dir) next.add(i);
      });
    collapsed.set(next);
  }
  const result = signal<Preview>(),
    error = signal(""),
    loading = signal(false),
    options = signal(first),
    raw = signal(false);
  const selected = computed(() => s.n.current().id + "\n" + s.tab().focus + "\n" + (s.previewVersion()?.id ?? ""));
  let serial = 0;
  async function load(opts: Options, token?: number) {
    const row = s.focused(),
      v = s.previewVersion(),
      ticket = ++serial;
    error.set("");
    options.set(opts);
    result.set(undefined);
    if (!row) {
      loading.set(false);
      return;
    }
    loading.set(true);
    try {
      const value = await s.call<Preview>("preview", {
        id: s.n.current().id,
        path: row.path,
        version: v?.id,
        size: v?.size,
        token,
        ...opts,
      });
      if (ticket === serial) result.set(value);
    } catch (e) {
      if (ticket === serial) error.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (ticket === serial) loading.set(false);
    }
  }
  const go = (opts: Partial<Options>) => void load({ ...options(), ...opts }, result()?.token);
  effect(() => {
    selected();
    const handle = setTimeout(() => {
      raw.set(false);
      collapsed.set(new Set());
      void load(first);
    }, 90);
    cleanup(() => {
      clearTimeout(handle);
      serial++;
    });
  });
  const page = () => options().page;
  const details = signal(false);
  const summary = computed(() => {
    const row = s.focused(),
      version = s.previewVersion();
    const length = version ? version.size : row?.unknown ? undefined : row?.contentLength;
    return [
      row?.isDir ? "文件夹" : length === undefined ? "大小未知" : size(length),
      version ? version.modified : row?.modified,
    ]
      .filter(Boolean)
      .join(" · ");
  });
  return (
    <View
      testID="inspector"
      class="flex-1"
      style={{ borderLeftWidth: 1, borderColor: colors().line, backgroundColor: colors().surface }}
    >
      <View class="flex-row items-center px-3 gap-1" style={{ height: 41 }}>
        <Text style={{ fontSize: 13, color: colors().ink, flex: 1, fontWeight: 600, numberOfLines: 1 }}>
          {s.previewVersion() ? "历史版本 · " + s.previewVersion()?.name : s.focused()?.name || "预览"}
        </Text>
        <If when={!!s.focused()}>
          <Action name="info" label="文件信息" active={details()} press={() => details.set(!details())} />
        </If>
        <If when={!!result()?.body}>
          <Action
            label={result()?.kind === "tree" && !result()?.structured ? "复制目录结构" : "复制预览内容"}
            name="copy"
            press={async () => {
              try {
                if ((await Clipboard.writeText(result()?.body ?? "")) === "failed")
                  throw new Error("无法写入剪贴板");
                s.notify("已复制到剪贴板");
              } catch (e) {
                s.fail(e);
              }
            }}
          />
        </If>
        <Action name="close" label="关闭预览" press={() => s.patch({ preview: false })} />
      </View>
      <If when={!!s.focused()}>
        <Text class="px-3 pb-2" style={{ fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
          {summary()}
        </Text>
        <If when={details()}>
          <View class="mx-2 mb-2 p-2 gap-1 rounded-lg" style={{ backgroundColor: colors().bg }}>
            <Text style={{ fontSize: 12, color: colors().ink, userSelect: "text", numberOfLines: 3 }}>
              {(s.n.source(s.n.current())?.name ?? "") + " / " + s.focused()?.path}
            </Text>
            <If when={!!s.previewVersion() || !!s.focused()?.etag}>
              <Text style={{ fontSize: 12, color: colors().muted, userSelect: "text", numberOfLines: 3 }}>
                {s.previewVersion() ? "版本 ID  " + s.previewVersion()?.id : "ETag  " + s.focused()?.etag}
              </Text>
            </If>
          </View>
        </If>
        <If when={!!s.previewVersion()}>
          <View class="flex-row px-2 pb-2 gap-1">
            <Button label="返回当前版本" press={() => s.previewVersion.set(undefined)} />
            <Button
              label="下载此版本"
              press={() => void s.download({ version: s.previewVersion()!.id }).catch(s.fail)}
            />
          </View>
        </If>
      </If>
      <If
        when={result()}
        else={
          <View class="flex-1 p-4 items-center justify-center">
            <Text style={{ fontSize: 13, color: colors().muted }}>
              {loading() ? "正在读取…" : error() || "选择项目进行预览"}
            </Text>
          </View>
        }
      >
        {(data) => (
          <View class="flex-1" style={{ borderTopWidth: 1, borderColor: colors().line }}>
            <If when={data().kind === "tree" || data().kind === "markdown" || data().kind === "document"}>
              <View class="flex-row items-center px-2 py-1 gap-1">
                <Button label={raw() ? "返回预览" : "查看文本"} press={() => raw.set(!raw())} />
                <If when={!raw() && data().rows?.some((row) => row.dir)}>
                  <Button label={collapsed().size ? "全部展开" : "全部折叠"} press={toggleAll} />
                </If>
                <If when={data().rows}>
                  <Text style={{ fontSize: 12, color: colors().muted }}>{data().rows?.length} 项</Text>
                </If>
              </View>
            </If>
            <If when={data().kind === "tree" && !raw()}>
              <Tree s={s} data={data()} closed={collapsed()} toggle={toggle} />
            </If>
            <If when={data().kind === "table"}>
              <Table data={data()} options={options()} go={go} />
            </If>
            <If when={raw() || !["tree", "table"].includes(data().kind)}>
              <Scroll class="flex-1" contentClass="p-3 gap-2">
                <If when={data().image}>
                  <Image
                    src={data().image!}
                    style={{ objectFit: "contain", height: Math.round(330 * options().zoom), width: "100%" }}
                  />
                </If>
                <If when={data().audio}>{(file) => <Audio file={file()} />}</If>
                <If when={data().body}>
                  <If
                    when={!raw() && ["markdown", "document"].includes(data().kind)}
                    else={
                      <Text style={{ userSelect: "text", fontSize: 13, lineHeight: 20, color: colors().ink }}>
                        {data().body}
                      </Text>
                    }
                  >
                    <TextView markdown={data().body} selectable />
                  </If>
                </If>
                <Each of={data().images}>
                  {(src) => <Image src={src()} style={{ objectFit: "contain", width: "100%", height: 180 }} />}
                </Each>
              </Scroll>
            </If>
            <If when={data().truncated}>
              <Text class="p-2" style={{ color: colors().gold, fontSize: 12 }}>
                仅显示部分内容
              </Text>
            </If>
            <If when={!!data().pages || data().kind === "table"}>
              <View class="flex-row items-center justify-center gap-2 p-1">
                <Action
                  name="back"
                  label="上一页"
                  press={() => {
                    if (page() > 0) go({ page: page() - 1 });
                  }}
                />
                <Text style={{ fontSize: 12, color: colors().muted }}>
                  {String(page() + 1) + (data().pages ? " / " + data().pages : "")}
                </Text>
                <Action
                  name="next"
                  label="下一页"
                  press={() => {
                    if (data().more || page() + 1 < (data().pages ?? 0)) go({ page: page() + 1 });
                  }}
                />
                <If when={data().kind === "pages"}>
                  <Button
                    label={Math.round(options().zoom * 100) + "%"}
                    press={() => go({ zoom: options().zoom >= 2 ? 0.75 : options().zoom + 0.25 })}
                  />
                </If>
              </View>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
