import { List, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { type Session, type Task } from "./session";
import { Action, Button, colors, size, Hint } from "./ui";

function Row(p: { s: Session; t: Task }) {
  const s = p.s,
    t = () => p.t,
    group = () => !!t().files;
  const open = () => s.expanded().includes(t().id);
  function toggle() {
    s.expanded.update((ids) => (open() ? ids.filter((id) => id !== t().id) : [...ids, t().id]));
    void s.poll();
  }
  return (
    <View
      class="flex-row items-center gap-2 pr-3"
      style={{ height: 74, paddingLeft: t().child ? 52 : 16, borderBottomWidth: 1, borderColor: colors().line }}
    >
      <If when={group()}>
        <Action name={open() ? "down" : "right"} label={"展开传输 " + t().name} press={toggle} />
      </If>
      <View class="flex-1 gap-1">
        <View class="flex-row items-center gap-2">
          <Text style={{ fontSize: 12, color: colors().green }}>{t().action}</Text>
          <Text
            style={{
              flex: 1,
              fontSize: 14,
              color: colors().ink,
              numberOfLines: 1,
              textOverflow: "ellipsis-middle",
            }}
          >
            {t().name}
          </Text>
          <Text style={{ fontSize: 12, color: t().error ? colors().gold : colors().muted }}>{t().state}</Text>
        </View>
        <View class="rounded" style={{ height: 4, backgroundColor: colors().line }}>
          <View
            class="rounded"
            style={{
              height: 4,
              backgroundColor: colors().fill,
              width: (Math.round((t().fraction ?? 0) * 100) + "%") as `${number}%`,
            }}
          />
        </View>
        <Text
          style={{ userSelect: "text", fontSize: 12, color: colors().muted, numberOfLines: 1 }}
          tooltip={<Hint label={t().error || t().name} />}
        >
          {t().error ||
            (group() ? t().completed + " / " + t().files + " 个文件   " : "") +
              size(t().done) +
              (t().total != null ? " / " + size(t().total!) : "") +
              (t().active && t().speed ? " · " + size(t().speed!) + "/s" : "")}
        </Text>
      </View>
      <If when={t().active}>
        <Button label="取消" press={() => void s.poll(group() ? "cancelGroup" : "cancel", t().id)} />
      </If>
      <If when={t().retry}>
        <Button label="重试" press={() => void s.poll(group() ? "retryGroup" : "retry", t().id)} />
      </If>
    </View>
  );
}

export function Transfers(props: { s: Session }) {
  const s = props.s;
  return (
    <Window
      id="transfers"
      title="传输任务"
      open={s.taskWindow()}
      onOpenChange={(e) => s.taskWindow.set(e.open)}
      defaultSize={{ width: 680, height: 470 }}
      minSize={{ width: 500, height: 320 }}
    >
      <View class="flex-1" style={{ backgroundColor: colors().surface }}>
        <View class="flex-row items-center p-3 gap-2" style={{ backgroundColor: colors().bg }}>
          <Text class="flex-1" style={{ fontSize: 14, fontWeight: 600, color: colors().ink }}>
            {s.overview().count + " 项进行中 · " + size(s.overview().speed) + "/s"}
          </Text>
          <Button label="重试失败" press={() => void s.poll("retryAll")} />
          <Button label="全部取消" press={() => void s.poll("cancelAll")} />
          <Button label="清理已结束" press={() => void s.poll("clear")} />
        </View>
        <List
          each={s.overview().rows}
          keyExtractor={(t) => (t.files ? "g" : "t") + t.id}
          style={{ flex: 1 }}
          estimatedItemSize={74}
          empty={() => (
            <Text class="py-8" style={{ fontSize: 14, textAlign: "center", color: colors().muted }}>
              暂无传输任务
            </Text>
          )}
        >
          {(t) => <Row s={s} t={t()} />}
        </List>
      </View>
    </Window>
  );
}
