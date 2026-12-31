import { colorScheme, Image, Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import type { Backend } from "./navigation";

const light = {
  bg: "#F5F8F8",
  surface: "#FFFFFF",
  ink: "#213037",
  muted: "#63737A",
  icon: "#51646C",
  line: "#DCE4E5",
  hover: "#E6EDEE",
  tint: "#D9EEEA",
  green: "#006F64",
  fill: "#0A8073",
  blue: "#357AC4",
  gold: "#B96B17",
  purple: "#7559BB",
  folder: "#6E8DA1",
};
const dark = {
  bg: "#202628",
  surface: "#191F21",
  ink: "#EDF4F3",
  muted: "#A1AFB4",
  icon: "#AEC1C8",
  line: "#3A4448",
  hover: "#303A3F",
  tint: "#164640",
  green: "#8BE2CE",
  fill: "#6CCAB5",
  blue: "#7DB4F0",
  gold: "#F0B35B",
  purple: "#BAA4FA",
  folder: "#96ACBE",
};
export const colors = () => (colorScheme() === "dark" ? dark : light);
export const titleBarHeight = 52;

const shapes = {
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.5"/>',
  up: '<path d="M12 20V4m-6 6 6-6 6 6"/>',
  hidden: '<path d="M3 3 21 21M8 6Q15 2 22 12l-3 4M16 18Q8 22 2 12l3-4M9 10a3 3 0 0 0 4 4"/>',

  next: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  upload: '<path d="M12 16V3m-6 6 6-6 6 6M4 20h16"/>',
  eye: '<path d="M2 12Q12 -3 22 12Q12 27 2 12z"/><circle cx="12" cy="12" r="3"/>',
  more: '<path stroke-width="3" d="M5 12h.1M12 12h.1M19 12h.1"/>',
  addfolder:
    '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v7m-3.5-3.5h7"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2"/>',
  paste:
    '<rect x="5" y="5" width="14" height="16" rx="2"/><rect x="9" y="2" width="6" height="4" rx="1"/><path d="M9 11h6m-6 4h4"/>',
  remove: '<path d="M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7m4-7v7"/>',
  square: '<rect x="3" y="3" width="18" height="18" rx="4"/>',
  selected: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m7 12 3 3 7-7"/>',

  fs: '<rect x="4" y="4" width="16" height="13" rx="2"/><path d="M4 17 2 20h20l-2-3"/>',
  s3: '<path d="M6 19a5 5 0 0 1-1-9.9A7 7 0 0 1 18 8a5.5 5.5 0 0 1 .5 11Z"/>',
  webdav:
    '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.1M7 17.5h.1"/>',
  star: '<path d="m12 2 3 6.5 7 1-5 5 1 7L12 18l-6 3.5 1-7-5-5 7-1z"/>',
  pin: '<path d="m15 3 6 6m-1-1-6 7v4l-9-9h4l7-6M9 15l-6 6"/>',
  unpin: '<path d="m15 3 6 6m-1-1-4 5m-2 3v3l-9-9h4m3-3 4-3M9 15l-6 6M3 3l18 18"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  opened: '<path d="M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2M3 19l3-8h16l-3 9H4z"/>',
  file: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M9 14h6M9 17h4"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M5 20h14"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="M20 12H4m6-6-6 6 6 6"/>',
  plus: '<path d="M4 12h16M12 4v16"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
  panel: '<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="M10 4v16m6-11-3 3 3 3"/>',
  reveal: '<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="M10 4v16m4-11 3 3-3 3"/>',
  settings:
    '<path d="M3 7h10m5 0h3M3 17h3m5 0h10"/><circle cx="15.5" cy="7" r="2.5"/><circle cx="8.5" cy="17" r="2.5"/>',
  transfer: '<path d="M7 20V4L3 8m4-4 4 4m6-4v16l-4-4m4 4 4-4"/>',
  refresh: '<path d="M20 9a8 8 0 1 0 0 6m0-12v6h-6"/>',
};
export type Glyph = keyof typeof shapes;
export function serviceIcon(kind?: Backend): Glyph {
  if (!kind) return "folder";
  if (kind === "fs") return "fs";
  return kind === "webdav" || kind === "sftp" || kind === "nfs" ? "webdav" : "s3";
}

const icons = new Map<string, string>();
function image(body: string, color: string) {
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" stroke="' +
        color +
        '" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
        body +
        "</svg>",
    )
  );
}
function url(name: Glyph, color: string) {
  const key = name + color;
  if (!icons.has(key)) icons.set(key, image(shapes[name], color));
  return icons.get(key)!;
}

export const logo = image(
  '<rect x="0" y="0" width="24" height="24" rx="7" fill="#0A8073"/><path d="M19 5 14 16 5 19l5-11Z" fill="white"/><path d="m12 12 5-5-4 8-6 2z" fill="#0A8073"/><circle cx="12" cy="12" r="1.6" fill="white"/>',
  "none",
);

export function Icon(p: { name: Glyph; color?: string; size?: number }) {
  return (
    <Image src={url(p.name, p.color ?? colors().icon)} style={{ width: p.size ?? 17, height: p.size ?? 17 }} />
  );
}

export function Hint(p: { label: string }) {
  return (
    <Tooltip class="rounded-md px-2 py-1" style={{ backgroundColor: colors().ink, maxWidth: 360 }}>
      <Text style={{ fontSize: 12, color: colors().surface, numberOfLines: 3 }}>{p.label}</Text>
    </Tooltip>
  );
}

export function Action(p: {
  name: Glyph;
  label: string;
  press: () => void;
  id?: string;
  active?: boolean;
  disabled?: boolean;
  showLabel?: boolean;
}) {
  return (
    <View
      role="button"
      testID={p.id}
      onPress={() => {
        if (!p.disabled) p.press();
      }}
      tooltip={<Hint label={p.label} />}
      accessibilityLabel={p.label}
      accessibilityState={{ disabled: !!p.disabled }}
      class="flex-row items-center justify-center rounded-lg gap-1.5"
      style={{
        width: p.showLabel ? undefined : 30,
        paddingHorizontal: p.showLabel ? 7 : 0,
        height: 30,
        opacity: p.disabled ? 0.4 : 1,
        backgroundColor: p.active ? colors().tint : undefined,
      }}
      hoverStyle={{ backgroundColor: p.disabled ? undefined : colors().hover }}
      activeStyle={{ opacity: 0.65 }}
    >
      <Icon name={p.name} color={p.active ? colors().green : colors().icon} />
      <If when={p.showLabel}>
        <Text style={{ color: colors().ink, fontSize: 13 }}>{p.label}</Text>
      </If>
    </View>
  );
}

export function Button(p: { label: string; press: () => void; primary?: boolean; id?: string }) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      testID={p.id}
      class="justify-center items-center rounded-lg px-3"
      style={{ height: 34, backgroundColor: p.primary ? colors().tint : colors().bg }}
      onPress={() => p.press()}
      hoverStyle={{ opacity: 0.8 }}
      activeStyle={{ opacity: 0.6 }}
    >
      <Text style={{ fontSize: 13, fontWeight: "500", color: p.primary ? colors().green : colors().ink }}>
        {p.label}
      </Text>
    </View>
  );
}

export function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  const i = Math.min(4, Math.floor(Math.log2(bytes) / 10));
  return (bytes / 1024 ** i).toFixed(1) + " " + ["B", "KB", "MB", "GB", "TB"][i];
}
