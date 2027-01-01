// 画 macOS 输入法的两个图标，放进 clients/macos/Resources，和 iOS 的应用图标（生成的文件进仓库，编译时不用再画）：
//
//   menu-icon.pdf  菜单栏、输入法菜单、切换输入法时的浮层用。黑色加透明的矢量图，系统按深浅色自己上色
//   AppIcon.icns   访达、系统设置的权限列表里的应用图标：蓝底白图
//   ios-icon.png   iOS 的应用图标，在 clients/ios 的 AppIcon.appiconset 里：同一个图形，蓝底铺满、不透明，圆角由系统裁
//
// 图形是并排两个键帽，左空右实：两键打一个字，就是双拼（2026-12-23，Lenic 选的）。
// 要改大小、粗细、颜色，改下面的数字，跑 `node tools/src/macos-icon.ts`，再重新编译安装客户端。

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

/** 菜单栏图标的大小（点）。键帽的边都落在整点上，1x 的屏幕上也不糊。 */
export const MENU = { width: 22, height: 16 };
const KEY = { width: 9, height: 12, radius: 2.5, line: 1.5 };
const LEFT = { x: 1, y: 2 };
const RIGHT = { x: 12, y: 2 };

/** 应用图标按苹果的网格：1024 的画布，中间 824 的圆角方块，四周留白。glyph 是图形放大多少倍。 */
const APP = { canvas: 1024, body: 824, radius: 185, glyph: 26, top: [0x4b, 0x91, 0xff], bottom: [0x1c, 0x5a, 0xe4] };
/** iOS 的铺满画布，图形跟着放大，占的比例和 macOS 的一样。 */
const IOS = { ...APP, body: APP.canvas, radius: 0, glyph: 32 };
/** iOS 只要这一个尺寸，别的系统自己缩。 */
export const IOS_SIZE = 1024;

/** icns 里的各个尺寸。16 和 32 的 1x 不放（PNG 格式的在应用图标里显示不对），系统会拿 2x 的缩小。 */
export const APP_SIZES: readonly [type: string, pixels: number][] = [
  ['ic11', 32],
  ['ic12', 64],
  ['ic07', 128],
  ['ic13', 256],
  ['ic08', 256],
  ['ic14', 512],
  ['ic09', 512],
  ['ic10', 1024],
];

/** PDF 里的圆角矩形路径（四段贝塞尔曲线）。 */
function roundedPath(x: number, y: number, w: number, h: number, r: number): string {
  const k = r * (1 - 0.5523);
  const p = (...n: number[]) => n.map((v) => +v.toFixed(3)).join(' ');
  const [x1, y1] = [x + w, y + h];
  return [
    `${p(x + r, y)} m`,
    `${p(x1 - r, y)} l ${p(x1 - k, y, x1, y + k, x1, y + r)} c`,
    `${p(x1, y1 - r)} l ${p(x1, y1 - k, x1 - k, y1, x1 - r, y1)} c`,
    `${p(x + r, y1)} l ${p(x + k, y1, x, y1 - k, x, y1 - r)} c`,
    `${p(x, y + r)} l ${p(x, y + k, x + k, y, x + r, y)} c h`,
  ].join('\n');
}

export function menuPdf(): Buffer {
  const { width: w, height: h, radius: r, line } = KEY;
  const i = line / 2;
  const content = [
    `0 G 0 g ${line} w`,
    roundedPath(LEFT.x + i, LEFT.y + i, w - line, h - line, r - i),
    'S',
    roundedPath(RIGHT.x, RIGHT.y, w, h, r),
    'f',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${MENU.width} ${MENU.height}] /Resources << >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, n) => {
    const at = out.length;
    out += `${n + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** 点到圆角矩形边的距离，里面是负的。 */
function distance(px: number, py: number, x: number, y: number, w: number, h: number, r: number): number {
  const dx = Math.abs(px - x - w / 2) - w / 2 + r;
  const dy = Math.abs(py - y - h / 2) - h / 2 + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

/** 一个尺寸的应用图标：每行一个 0（PNG 的“不过滤”），后面是 RGBA；iOS 的不带透明，是 RGB。 */
export function appPixels(size: number, ios = false): Buffer {
  const look = ios ? IOS : APP;
  const out = Buffer.alloc(size * (size * (ios ? 3 : 4) + 1));
  const s = look.canvas / size;
  const cover = (d: number) => Math.min(Math.max(0.5 - d / s, 0), 1);
  const edge = (look.canvas - look.body) / 2;
  const { width: w, height: h, radius: r, line } = KEY;
  const g = look.glyph;
  const ox = (look.canvas - MENU.width * g) / 2;
  const oy = (look.canvas - MENU.height * g) / 2;
  const key = (px: number, py: number, at: typeof LEFT) =>
    distance(px, py, ox + at.x * g, oy + at.y * g, w * g, h * g, r * g);
  let o = 0;
  for (let j = 0; j < size; j++) {
    o++;
    const y = (j + 0.5) * s;
    const t = Math.min(Math.max((y - edge) / look.body, 0), 1);
    const back = look.top.map((c, n) => c + (look.bottom[n]! - c) * t);
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * s;
      const left = key(x, y, LEFT);
      const white = Math.max(cover(left) - cover(left + line * g), cover(key(x, y, RIGHT)));
      for (const c of back) out[o++] = Math.round(c + (255 - c) * white);
      if (!ios) out[o++] = Math.round(255 * cover(distance(x, y, edge, edge, look.body, look.body, look.radius)));
    }
  }
  return out;
}

function crc32(data: Buffer): number {
  let c = ~0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

export function png(size: number, ios = false): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, ios ? 2 : 6, 0, 0, 0], 8); // 每色 8 位，RGB 或 RGBA
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', ihdr),
    chunk('sRGB', Buffer.from([0])),
    chunk('IDAT', deflateSync(appPixels(size, ios), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function appIcns(): Buffer {
  const block = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.write(type, 'latin1');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  };
  return block('icns', Buffer.concat(APP_SIZES.map(([type, size]) => block(type, png(size)))));
}

if (import.meta.main) {
  const clients = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'clients');
  const dir = join(clients, 'macos', 'Resources');
  const ios = join(clients, 'ios', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
  writeFileSync(join(dir, 'menu-icon.pdf'), menuPdf());
  writeFileSync(join(dir, 'AppIcon.icns'), appIcns());
  writeFileSync(join(ios, 'ios-icon.png'), png(IOS_SIZE, true));
  console.log(`已写进 ${dir}：menu-icon.pdf、AppIcon.icns；${ios}：ios-icon.png`);
}
