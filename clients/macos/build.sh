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
# 菜单栏图标和应用图标，由 tools/src/macos-icon.ts 生成
cp Resources/menu-icon.pdf Resources/AppIcon.icns "$APP/Contents/Resources/"
# 输入法菜单的标题、输入源的名字（InfoPlist.strings）
cp -R Resources/*.lproj "$APP/Contents/Resources/"
# 签名：钥匙串里有叫 remote-ime 的代码签名证书（README 1.3 节，自己建的自签名证书就行）就用它，
# 这样重新编译后签名的“身份”不变，键盘拦截的权限不用每次删掉重加；没有就用临时签名（每次编译都会变）。
IDENTITY="${REMOTE_IME_SIGN_IDENTITY:-remote-ime}"
if security find-identity -p codesigning 2>/dev/null | grep -q "\"$IDENTITY\"" &&
   codesign --force --sign "$IDENTITY" "$APP" 2>/dev/null; then
  # 变量名后面紧跟中文时要写成 ${…}：macOS 自带的 bash 3.2 会把中文的头几个字节当成变量名的一部分
  echo "签名：证书 ${IDENTITY}（重新编译后权限不用重加）"
else
  codesign --force --sign - "$APP"
  echo "签名：临时签名。重新编译后要到“输入监控”等列表里把旧的 remote-ime 删掉（-）再加（+），只关了再开不算数"
fi
echo "已编译：$APP"
