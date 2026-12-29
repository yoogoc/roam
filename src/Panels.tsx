import { signal, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import { type Session, shortcuts, type Panel } from "./session";
import { inputStyle } from "./Browser";
import { Action, Button, colors, Icon, size } from "./ui";
import { basename } from "./navigation";
import { ConnectionEditor } from "./ConnectionEditor";
import { updater, Updates } from "./Updates";
import { protocol } from "./Sidebar";

const titles: Record<Panel, string> = {
  add: "添加连接",
  settings: "设置",
  menu: "文件操作",
  mkdir: "新建文件夹",
  rename: "重命名",
  location: "前往目录",
  versions: "版本历史",
  keys: "键盘快捷键",
  updates: "应用更新",
  upload: "上传",
};
type Props = { s: Session };
function Settings(p: Props) {
  const s = p.s;
  const opts = [
    ["dense", "紧凑行距"],
    ["guides", "显示目录引导线"],
    ["protocols", "显示连接类型"],
  ] as const;
  const themes = [
    ["system", "跟随系统"],
    ["light", "浅色"],
    ["dark", "深色"],
  ] as const;
  return (
    <View class="gap-3">
      <View class="flex-row gap-1">
        <Each of={themes}>
          {(opt) => (
            <Button label={opt()[1]} primary={opt()[0] === s.theme()} press={() => s.theme.set(opt()[0])} />
          )}
        </Each>
      </View>
      <Each of={opts}>
        {(option) => (
          <View
            class="flex-row items-center justify-between"
            role="button"
            accessibilityLabel={option()[1]}
            accessibilityState={{ pressed: s.n.prefs()[option()[0]] }}
            style={{ height: 28 }}
            onPress={() => s.n.prefs.update((v) => ({ ...v, [option()[0]]: !v[option()[0]] }))}
          >
            <Text style={{ fontSize: 14, color: colors().ink }}>{option()[1]}</Text>
            <Icon name={s.n.prefs()[option()[0]] ? "selected" : "square"} color={colors().green} />
          </View>
        )}
      </Each>
      <Button label="键盘快捷键" press={() => s.panel.set("keys")} />
      <Button label="应用更新" press={() => s.panel.set("updates")} />
      <Text style={{ fontSize: 13, color: colors().muted }}>已保存的连接</Text>
      <Each of={s.n.connections().filter((c) => c.id.startsWith("saved:"))}>
        {(item) => (
          <View class="flex-row items-center gap-2">
            <Text style={{ flex: 1, fontSize: 14, color: colors().ink, numberOfLines: 1 }}>
              {item().name + " · " + protocol[item().kind]}
            </Text>
            <Button label="编辑" press={() => s.openEditor(item())} />
            <Action name="close" label={"移除连接 " + item().name} press={() => void s.deleteConnection(item())} />
          </View>
        )}
      </Each>
      <Button label="添加连接" primary press={() => s.openEditor()} />
    </View>
  );
}

function Keys(p: Props) {
  const s = p.s,
    values = signal({ ...s.bindings() });
  return (
    <View class="gap-2">
      <Text style={{ fontSize: 12, color: colors().muted }}>使用 mod 表示 ⌘ 或 Ctrl，例如 mod+shift+n</Text>
      <Each of={shortcuts}>
        {(row) => (
          <View class="flex-row items-center">
            <Text style={{ flex: 1, fontSize: 13, color: colors().ink }}>{row()[1]}</Text>
            <Input
              testID={"key:" + row()[0]}
              style={{ ...inputStyle(), width: 155 }}
              value={values()[row()[0]] ?? row()[2]}
              onChange={(e) => values.update((v) => ({ ...v, [row()[0]]: e.value.toLowerCase().trim() }))}
            />
          </View>
        )}
      </Each>
      <View class="flex-row justify-end gap-2">
        <Button label="恢复默认" press={() => values.set({})} />
        <Button
          primary
          label="保存快捷键"
          press={() => {
            const keys = shortcuts.map(([id, , base]) => values()[id] ?? base);
            if (
              new Set(keys).size !== keys.length ||
              keys.some(
                (key) =>
                  !key ||
                  key === "escape" ||
                  !/^((mod|cmd|ctrl|alt|shift)\+)*([^\s+]|f\d+|enter|space|backspace|delete|tab|up|down|left|right)$/.test(
                    key,
                  ),
              )
            )
              return s.notify("快捷键无效或重复");
            s.bindings.set(values());
            s.panel.set("settings");
          }}
        />
      </View>
    </View>
  );
}

function NameEntry(p: Props) {
  const s = p.s,
    op = s.panel()!,
    place = op === "location" ? s.n.current() : s.nameTarget()!;
  const name = signal(op === "location" ? place.path : op === "rename" ? basename(place.path) : "");
  function submit() {
    if (op === "location") {
      const parts = name().split("/").filter(Boolean);
      if (parts.some((t) => t === "." || t === ".." || t.includes("\\"))) return s.notify("请输入当前连接内的路径");
      s.n.navigate({ id: place.id, path: parts.length ? parts.join("/") + "/" : "" });
      s.panel.set(undefined);
    } else if (!s.activity() && (op === "mkdir" || op === "rename")) void s.submitName(op, place, name());
  }
  const parts = place.path.split("/").filter(Boolean);
  return (
    <View class="gap-3">
      <If when={op !== "location"}>
        <Text style={{ fontSize: 13, color: colors().muted, numberOfLines: 2, textOverflow: "ellipsis-middle" }}>
          {(s.n.source(place)?.name ?? "") + " / " + place.path}
        </Text>
      </If>
      <If when={op === "location"}>
        <View class="flex-row flex-wrap gap-1">
          <Button
            label={s.n.source(place)?.name ?? "根目录"}
            press={() => {
              name.set("");
              submit();
            }}
          />
          <Each of={parts} key="index">
            {(part, i) => (
              <Button
                label={part()}
                press={() => {
                  name.set(parts.slice(0, i() + 1).join("/"));
                  submit();
                }}
              />
            )}
          </Each>
        </View>
      </If>
      <Input
        testID="name"
        placeholder={op === "location" ? "输入目录路径" : "输入名称"}
        value={name()}
        autoFocus
        selectTextOnFocus
        style={inputStyle()}
        onChange={(e) => name.set(e.value)}
        onSubmit={submit}
      />
      <Button label="确定" primary press={submit} />
    </View>
  );
}

function Versions(p: Props) {
  const s = p.s;
  return (
    <View class="gap-2">
      <If when={!s.versions().length}>
        <Text style={{ color: colors().muted }}>暂无历史版本</Text>
      </If>
      <Each of={s.versions()}>
        {(v) => (
          <View class="gap-2 py-2" style={{ borderBottomWidth: 1, borderColor: colors().line }}>
            <Text style={{ fontSize: 13, color: colors().ink }}>
              {v().name + (v().current ? " · 当前" : "") + (v().deleted ? " · 删除标记" : "")}
            </Text>
            <Text style={{ fontSize: 12, color: colors().muted }}>
              {v().modified + "  " + (v().size == null ? "" : size(v().size!))}
            </Text>
            <If when={v().id && !v().deleted}>
              <View class="flex-row gap-1">
                <Button
                  label="预览"
                  press={() => {
                    s.previewVersion.set(v());
                    s.patch({ preview: true });
                    s.panel.set(undefined);
                  }}
                />
                <Button label="下载" press={() => void s.download({ version: v().id }).catch(s.fail)} />
                <If when={!v().current}>
                  <Button
                    label="恢复"
                    press={async () => {
                      const version = v().id,
                        path = s.focused()?.path;
                      if (await s.ask("将此历史版本恢复为当前内容？"))
                        await s.execute("restore", { version, path, confirmed: true });
                    }}
                  />
                </If>
              </View>
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function Panels(p: Props) {
  const s = p.s,
    u = updater(s);
  const title = () =>
    s.panel() === "add" && s.editing()
      ? "编辑连接"
      : s.panel() === "menu"
        ? (s.focused()?.name ?? "文件操作")
        : titles[s.panel()!];
  const close = () => s.panel.set(undefined);
  return (
    <>
      <If when={s.panel()}>
        <View class="absolute inset-0 items-center justify-center" style={{ backgroundColor: "#0D252C40" }}>
          <View class="absolute inset-0" onPress={close} />
          <View
            class="rounded-2xl p-4"
            style={{
              width: s.panel() === "menu" ? 330 : 450,
              maxHeight: "90%",
              backgroundColor: colors().surface,
              borderColor: colors().line,
              borderWidth: 1,
            }}
          >
            <View class="flex-row items-center justify-between mb-2">
              <Text style={{ fontSize: 16, fontWeight: 600, color: colors().ink, numberOfLines: 1, flex: 1 }}>
                {title()}
              </Text>
              <Action name="close" label="关闭面板" press={close} />
            </View>
            <Scroll style={{ flexShrink: 1 }} contentClass="pr-1 gap-1">
              <If when={s.panel() === "settings"}>
                <Settings s={s} />
              </If>
              <If when={s.panel() === "keys"}>
                <Keys s={s} />
              </If>
              <If when={s.panel() === "updates"}>
                <Updates s={s} u={u} />
              </If>
              <If when={s.panel() === "add"}>
                <ConnectionEditor s={s} />
              </If>
              <If when={s.panel() === "upload"}>
                <Button
                  label="选择文件"
                  press={() => {
                    close();
                    void s.upload();
                  }}
                />
                <Button
                  label="选择文件夹"
                  press={() => {
                    close();
                    void s.upload(undefined, true);
                  }}
                />
              </If>
              <If when={s.panel() === "menu"}>
                <Each of={s.menu()}>
                  {(item) => (
                    <View
                      class="flex-row items-center px-2 rounded-md"
                      role="button"
                      accessibilityLabel={item().name}
                      accessibilityState={{ disabled: !item().enabled }}
                      style={{ height: 34 }}
                      hoverStyle={{ backgroundColor: colors().bg }}
                      onPress={() => {
                        if (item().enabled) void s.command(item().action);
                      }}
                    >
                      <Text style={{ fontSize: 14, color: item().enabled ? colors().ink : colors().muted }}>
                        {item().name}
                      </Text>
                      <If when={!!item().reason}>
                        <Text
                          class="pl-2"
                          style={{ flex: 1, fontSize: 11, color: colors().muted, numberOfLines: 1 }}
                        >
                          {item().reason}
                        </Text>
                      </If>
                    </View>
                  )}
                </Each>
                <If when={!!s.focused()?.isDir}>
                  <Button
                    label="在新标签页中打开"
                    press={() => {
                      close();
                      s.newTab({ id: s.n.current().id, path: s.focused()!.path });
                    }}
                  />
                </If>
                <If when={!!s.clipboard()}>
                  <Button label="粘贴到当前目录" press={() => void s.command("paste")} />
                </If>
              </If>
              <If when={s.panel() === "versions"}>
                <Versions s={s} />
              </If>
              <If when={["mkdir", "rename", "location"].includes(s.panel() ?? "")}>
                <NameEntry s={s} />
              </If>
            </Scroll>
          </View>
        </View>
      </If>
      <If when={s.prompt()}>
        {(pr) => (
          <View class="absolute inset-0 items-center justify-center" style={{ backgroundColor: "#0D252C60" }}>
            <View class="gap-4 p-5 rounded-2xl" style={{ width: 370, backgroundColor: colors().surface }}>
              <Text style={{ fontSize: 15, color: colors().ink, lineHeight: 23 }}>{pr().message}</Text>
              <View class="flex-row justify-end gap-2">
                <Button label="取消" press={() => pr().finish(false)} />
                <Button label="确认" primary press={() => pr().finish(true)} />
              </View>
            </View>
          </View>
        )}
      </If>
    </>
  );
}
