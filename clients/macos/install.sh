#!/bin/bash
# 装到 ~/Library/Input Methods 并注册、启用输入源。只影响当前用户，删掉见 uninstall.sh。
set -euo pipefail
cd "$(dirname "$0")"
DEST="$HOME/Library/Input Methods"
[ -d build/RemoteIme.app ] || { echo "先运行 ./build.sh"; exit 1; }
mkdir -p "$DEST"
pkill -x RemoteIme 2>/dev/null || true
rm -rf "$DEST/RemoteIme.app"
cp -R build/RemoteIme.app "$DEST/"
"$DEST/RemoteIme.app/Contents/MacOS/RemoteIme" --register
echo "已安装。到菜单栏的输入法菜单里选“remote-ime”；列表里没有的话，去 系统设置 > 键盘 > 文本输入 > 编辑 里在简体中文下添加，或者注销重新登录一次。"
