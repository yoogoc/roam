import { computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { FileDialog } from "nsh/desktop";
import { type Session } from "./session";
import { droppedPaths, type Spec, type Field } from "./connections";
import { Button, colors } from "./ui";
import { inputStyle } from "./Browser";
import { protocol } from "./Sidebar";

const methods = [
  ["client_secret", "密钥"],
  ["certificate", "证书"],
  ["access_token", "访问令牌"],
  ["refresh_token", "刷新令牌"],
];
export function ConnectionEditor(props: { s: Session }) {
  const s = props.s,
    current = s.editing(),
    name = signal(current?.name ?? "");
  const kind = signal(current?.kind ?? "s3");
  const error = signal(""),
    busy = signal(false),
    secrets = signal<string[]>([]);
  const service = computed(() => s.init.services.find((v) => v.scheme === kind())!);
  function initial() {
    return Object.fromEntries(
      service()
        .fields.filter((f) => !f.secret && !!f.default)
        .map((f) => [f.key, f.default]),
    );
  }
  const values = signal<Record<string, string>>(initial());
  const method = () => values().auth_method || "client_secret";
  const fields = computed(() =>
    service().fields.filter((f) => !f.methods || f.key === "auth_method" || f.methods.includes(method())),
  );
  if (current) {
    busy.set(true);
    void s
      .call<{ values: Record<string, string>; secrets: string[] }>("edit", { id: current.id })
      .then((v) => {
        values.set({ ...initial(), ...v.values });
        secrets.set(v.secrets);
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  }
  function set(k: string, value: string) {
    values.update((v) => ({ ...v, [k]: value }));
    error.set("");
  }
  async function pick(f: Field) {
    try {
      const path = await (f.key === "certificate_path"
        ? FileDialog.openFile({ title: "选择 PFX 证书" })
        : FileDialog.openFolder({ title: "选择本地目录" }));
      if (path) {
        set(f.key, path);
        if (!name() && kind() === "fs") name.set(path.split(/[\\/]/).pop() || path);
      }
    } catch (e) {
      s.fail(e);
    }
  }
  async function submit(test: boolean) {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      const info = {
        id: current?.id,
        name: name().trim() || values().bucket || values().server || service().name,
        scheme: kind(),
        values: { ...values(), ...(kind() === "sharepoint" ? { auth_method: method() } : {}) },
      };
      if (test) {
        if (await s.testConnection(info, (key) => set("host_key", key))) s.notify("连接成功");
      } else {
        const result = await s.call<{ id: string; connections: Spec[] }>("save", info);
        s.replaceConnections(result.connections, result.id);
      }
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      busy.set(false);
    }
  }
  return (
    <View
      class="gap-3"
      testID="connection-editor"
      onFileDrop={(e) => {
        if (busy()) return;
        try {
          const paths = droppedPaths(e.uris);
          if (kind() !== "sharepoint" || method() !== "certificate")
            throw new Error("请先选择 SharePoint 的证书认证");
          if (paths.length !== 1 || !/[.](pfx|p12)$/i.test(paths[0]))
            throw new Error("请拖入一个 .pfx 或 .p12 证书文件");
          set("certificate_path", paths[0]);
        } catch (e) {
          error.set(e instanceof Error ? e.message : String(e));
        }
      }}
    >
      <If when={!current}>
        <View class="flex-row flex-wrap gap-1">
          <Each of={s.init.services}>
            {(v) => (
              <Button
                label={protocol[v().scheme]}
                primary={v().scheme === kind()}
                press={() => {
                  if (busy() || v().scheme === kind()) return;
                  kind.set(v().scheme);
                  values.set(initial());
                  error.set("");
                }}
              />
            )}
          </Each>
        </View>
      </If>
      <Text style={{ fontSize: 13, color: colors().green, fontWeight: 600 }}>{service().name}</Text>
      <Input
        testID="connection-name"
        style={inputStyle()}
        value={name()}
        placeholder="连接名称"
        onChange={(e) => name.set(e.value)}
      />
      <Each of={fields()} key={(f) => kind() + ":" + f.key}>
        {(f) => {
          const v = () => values()[f().key] ?? "";
          const change = (value: string) => set(f().key, value);
          return (
            <View class="gap-1">
              <Text style={{ fontSize: 12, color: colors().muted }}>{f().name + (f().required ? " *" : "")}</Text>
              <If when={f().key === "certificate_path"}>
                <Text style={{ fontSize: 12, color: colors().muted }}>
                  可将 .pfx 或 .p12 拖到此面板，保存时导入。
                </Text>
              </If>
              <If
                when={f().key === "auth_method"}
                else={
                  <If
                    when={f().on}
                    else={
                      <View class="flex-row items-center gap-1">
                        <Input
                          testID={"field:" + f().key}
                          style={{ ...inputStyle(), flex: 1 }}
                          value={v()}
                          masked={f().secret}
                          autoCorrect={false}
                          placeholder={secrets().includes(f().key) ? "已保存，留空不修改" : f().hint}
                          onChange={(e) => change(e.value)}
                        />
                        <If when={f().path}>
                          <Button label="选择…" press={() => void pick(f())} />
                        </If>
                      </View>
                    }
                  >
                    <Button
                      label={v() === f().on ? "已开启" : "已关闭"}
                      primary={v() === f().on}
                      press={() => change(v() === f().on ? f().off! : f().on!)}
                    />
                  </If>
                }
              >
                <View class="flex-row gap-1 flex-wrap">
                  <Each of={methods}>
                    {(m) => <Button label={m()[1]} primary={method() === m()[0]} press={() => change(m()[0])} />}
                  </Each>
                </View>
              </If>
            </View>
          );
        }}
      </Each>
      <If when={fields().some((f) => f.secret)}>
        <Text style={{ fontSize: 12, color: colors().muted }}>
          凭据按原版方式明文保存在本机 profiles.toml，请勿分享此文件。
        </Text>
      </If>
      <If when={!!error()}>
        <Text role="alert" style={{ fontSize: 13, color: colors().gold }}>
          {error()}
        </Text>
      </If>
      <View class="flex-row justify-end gap-2">
        <Button label="测试连接" press={() => void submit(true)} />
        <Button label={busy() ? "处理中…" : "保存并连接"} primary press={() => void submit(false)} />
      </View>
    </View>
  );
}
