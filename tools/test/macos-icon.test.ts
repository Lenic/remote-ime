// macOS 输入法的图标：仓库里的两个文件和脚本画的一致，Info.plist 和 build.sh 用的是它们。
// 在 macOS 上画出来清不清楚在 clients/macos/Tests/RemoteImeUITests/IconTests.swift 里测。

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

import { APP_SIZES, appPixels, IOS_SIZE, menuPdf } from '../src/macos-icon.ts';

const client = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'clients', 'macos');
const read = (name: string) => readFileSync(join(client, name));
const HINT = '改了 tools/src/macos-icon.ts 以后要跑一次：node tools/src/macos-icon.ts';

/** 拆开 icns：每个尺寸的类型和 PNG。 */
function blocks(icns: Buffer): [string, Buffer][] {
  assert.equal(icns.toString('latin1', 0, 4), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  const out: [string, Buffer][] = [];
  for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) {
    out.push([icns.toString('latin1', at, at + 4), icns.subarray(at + 8, at + icns.readUInt32BE(at + 4))]);
  }
  return out;
}

/** 解开 PNG 的像素。只认脚本写出来的那种：一个 IDAT。压缩后的字节随 zlib 版本变，所以比像素，不比文件。 */
function pixels(png: Buffer): Buffer {
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT')
      return inflateSync(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  throw new Error('没有 IDAT');
}

test('仓库里的图标和脚本画的一致', () => {
  assert.ok(read('Resources/menu-icon.pdf').equals(menuPdf()), HINT);
  const found = blocks(read('Resources/AppIcon.icns'));
  assert.deepEqual(
    found.map(([type]) => type),
    APP_SIZES.map(([type]) => type),
  );
  for (const [i, [type, size]] of APP_SIZES.entries()) {
    assert.ok(pixels(found[i]![1]).equals(appPixels(size)), `${type}：${HINT}`);
  }
});

test('iOS 的图标和脚本画的一致，不带透明', () => {
  const icon = read('../ios/App/Assets.xcassets/AppIcon.appiconset/ios-icon.png');
  assert.ok(pixels(icon).equals(appPixels(IOS_SIZE, true)), HINT);
  assert.equal(icon[25], 2, 'App Store 不收带透明的图标');
});

test('Info.plist 里每一处图标都指向打进 .app 的文件', () => {
  const plist = read('Info.plist').toString();
  const files = [...plist.matchAll(/<key>\w*IconFile(?:Key)?<\/key>\s*<string>([^<]+)<\/string>/g)].map((m) => m[1]);
  assert.deepEqual(files.sort(), ['AppIcon', 'menu-icon.pdf', 'menu-icon.pdf', 'menu-icon.pdf', 'menu-icon.pdf']);
  assert.match(plist, /<key>TISIconIsTemplate<\/key>\s*<true\/>/);
  assert.match(read('build.sh').toString(), /^cp Resources\/menu-icon\.pdf Resources\/AppIcon\.icns /m);
});
