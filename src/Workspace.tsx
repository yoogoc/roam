import { cleanup, signal, Text, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup, TitleBar } from "nsh/base";
import { Window } from "nsh/desktop";
import { client, preferences, type Client, type Init, type PreferencesFile } from "./connections";
import { controller } from "./session";
import { sidebarSizes, sidebarWidth } from "./navigation";
import { Sidebar } from "./Sidebar";
import { BrowserHeader, Files } from "./Browser";
import { Inspector } from "./Inspector";
import { Panels } from "./Panels";
import { Transfers } from "./Transfers";
import { colors, titleBarHeight } from "./ui";

type Boot = { bridge: Client; init: Init; prefs: PreferencesFile };
function Workspace(p: { data: Boot; onQuit: (quit: () => void) => void }) {
  const s = controller(p.data.bridge, p.data.init, p.data.prefs);
  p.onQuit(() => void s.quit());
  const narrow = signal(false);
  const { compact, prefs } = s.n;
  return (
    <>
      <View class="flex-1" style={{ backgroundColor: colors().surface }}>
        <ResizablePanelGroup
          disabled={compact()}
          handleAccessibilityLabel="调整侧边栏宽度"
          handleStyle={{ backgroundColor: compact() ? colors().bg : colors().line }}
          handleThumbClass="h-10 w-[3px] rounded-full opacity-0 group-hover:opacity-70 group-active:opacity-100 group-focus-visible:opacity-100"
          handleThumbStyle={{ backgroundColor: colors().fill }}
        >
          <ResizablePanel
            size={compact() ? sidebarSizes.compact : prefs().sidebarWidth}
            minSize={compact() ? sidebarSizes.compact : sidebarSizes.min}
            maxSize={compact() ? sidebarSizes.compact : sidebarSizes.max}
            onResize={({ size }) => {
              if (!compact()) prefs.update((v) => ({ ...v, sidebarWidth: sidebarWidth(size) }));
            }}
          >
            <Sidebar
              nav={s.n}
              transfers={s.overview()}
              add={() => s.openEditor()}
              sidebarMenu={s.sidebarMenu}
              showTransfers={s.transfers}
              settings={() => s.panel.set("settings")}
            />
          </ResizablePanel>
          <ResizablePanel minSize={sidebarSizes.browserMin}>
            <View class="flex-1" onLayout={(e) => narrow.set(e.bounds.size.width < 630)}>
              <BrowserHeader s={s} />
              <View class="flex-row flex-1">
                <Files s={s} />
                <If when={s.tab().preview}>
                  <View
                    style={{
                      width: narrow() ? "100%" : "43%",
                      position: narrow() ? "absolute" : "relative",
                      top: 0,
                      bottom: 0,
                      right: 0,
                    }}
                  >
                    <Inspector s={s} />
                  </View>
                </If>
              </View>
            </View>
            <If when={!!s.notice()}>
              <View
                class="absolute bottom-4 px-4 py-2 rounded-lg"
                style={{
                  pointerEvents: "none",
                  left: 12,
                  right: 24,
                  backgroundColor: colors().ink,
                }}
              >
                <Text style={{ fontSize: 13, color: colors().surface, numberOfLines: 3 }}>{s.notice()}</Text>
              </View>
            </If>
          </ResizablePanel>
        </ResizablePanelGroup>
        <Panels s={s} />
      </View>

      <Transfers s={s} />
    </>
  );
}

export function Desktop(p: { demo: boolean }) {
  const config = signal<Boot>(),
    error = signal("");
  const bridge = client();
  let alive = true;
  cleanup(() => {
    alive = false;
    if (!config()) bridge.dispose();
  });
  void bridge
    .call<Init>("init", { demo: p.demo })
    .then(async (init) => {
      const prefs = await preferences(init);
      if (alive) config.set({ bridge, init, prefs });
    })
    .catch((e) => error.set(String(e)));
  let quit = () => Window.get("main")?.close();
  return (
    <Window
      id="main"
      title={p.demo ? "Roam · 示例" : "Roam"}
      titleBar={{ style: "hidden", height: titleBarHeight }}
      defaultSize={{ width: 1150, height: 750 }}
      minSize={{ width: 640, height: 470 }}
      closeOnPress={false}
      onClosePress={() => quit()}
    >
      <If
        when={config()}
        else={
          <View class="flex-1" style={{ backgroundColor: colors().surface }}>
            <TitleBar style={{ height: titleBarHeight, backgroundColor: colors().bg }} />
            <View class="flex-1 items-center justify-center p-4">
              <Text style={{ color: colors().ink }}>{error() || "正在打开 Roam…"}</Text>
            </View>
          </View>
        }
      >
        {(value) => (
          <Workspace
            data={value()}
            onQuit={(fn) => {
              quit = fn;
            }}
          />
        )}
      </If>
    </Window>
  );
}
