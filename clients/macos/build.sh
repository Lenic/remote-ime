#!/bin/bash
# 编译 macOS 客户端，打成 build/RemoteIme.app。需要 Xcode 或命令行工具（xcode-select --install）。
set -euo pipefail
cd "$(dirname "$0")"
swift build -c release --product RemoteIme
BIN="$(swift build -c release --show-bin-path)/RemoteIme"
APP=build/RemoteIme.app
rm -rf build
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/RemoteIme"
cp Info.plist "$APP/Contents/Info.plist"
cp Resources/icon.png "$APP/Contents/Resources/icon.png"
# 输入法菜单的标题、输入源的名字（InfoPlist.strings）
cp -R Resources/*.lproj "$APP/Contents/Resources/"
# 没有开发者证书，用临时签名；每次重新编译签名都会变（第 3 个 PR 的键盘拦截权限要重新给）
codesign --force --sign - "$APP"
echo "已编译：$APP"
