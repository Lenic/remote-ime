#!/bin/bash
# 装到 ~/Library/Input Methods 并注册、启用输入源。只影响当前用户，删掉见 uninstall.sh。
# 已经装过、正在用着也可以直接装，不用先卸载。
set -euo pipefail
cd "$(dirname "$0")"
DEST="$HOME/Library/Input Methods"
NEW="$DEST/.RemoteIme.new"
[ -d build/RemoteIme.app ] || { echo "先运行 ./build.sh"; exit 1; }
# 先把新的整个放好，再结束旧的：正用着 remote-ime 时，系统会马上重新启动它，那时程序要是完整的
rm -rf "$NEW"
mkdir -p "$NEW"
cp -R build/RemoteIme.app "$NEW/"
rm -rf "$DEST/RemoteIme.app"
mv "$NEW/RemoteIme.app" "$DEST/RemoteIme.app"
rmdir "$NEW"
pkill -x RemoteIme 2>/dev/null || true
"$DEST/RemoteIme.app/Contents/MacOS/RemoteIme" --register
echo "已安装。到菜单栏的输入法菜单里选“remote-ime”；列表里没有的话，去 系统设置 > 键盘 > 文本输入 > 编辑 里在简体中文下添加，或者注销重新登录一次。"
