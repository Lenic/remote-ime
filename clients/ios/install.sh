#!/bin/bash
# 编译 iOS 客户端，装到连着的 iPhone 上。照 README.md 第 1 节做完准备再跑；免费的苹果账号每 7 天要重跑一次。
#
#   ./install.sh                 只连着一台 iPhone 时
#   ./install.sh "我的 iPhone"    连着几台时写名字（或者标识）
set -euo pipefail
cd "$(dirname "$0")"

fail() { echo "$1" >&2; exit 1; }

command -v python3 >/dev/null || fail "找不到 python3：先打开一次 Xcode，让它装完命令行工具"
XCODE="$(xcodebuild -version 2>&1)" || fail "Xcode 还不能用：先打开一次 Xcode，同意许可。它说：${XCODE}"
MAJOR="$(echo "$XCODE" | sed -n 's/^Xcode \([0-9]*\).*/\1/p')"
[ "${MAJOR:-0}" -ge 26 ] || fail "要 Xcode 26 以上，现在是 ${XCODE}"

# 签名用哪个账号（Team ID）：写在 Config/Local.xcconfig 里，没有就从钥匙串里的开发证书读出来写进去
LOCAL=Config/Local.xcconfig
if ! grep -q '^DEVELOPMENT_TEAM' "$LOCAL" 2>/dev/null; then
  TEAMS="$(security find-certificate -a -c 'Apple Development' -p 2>/dev/null | python3 -c '
import re, subprocess, sys
for pem in re.findall(r"-----BEGIN.*?-----END CERTIFICATE-----", sys.stdin.read(), re.S):
    r = subprocess.run(["openssl", "x509", "-noout", "-subject", "-checkend", "0"], input=pem, capture_output=True, text=True)
    team = re.search(r"OU ?= ?([A-Z0-9]{10})", r.stdout)
    if r.returncode == 0 and team: print(team.group(1))
' | sort -u)"
  [ -n "$TEAMS" ] || fail "没有开发证书：在 Xcode > Settings > Accounts 里登录苹果账号，再点 Manage Certificates 建一个 Apple Development（README 1.1）"
  [ "$(echo "$TEAMS" | wc -l)" -eq 1 ] || fail "有几个账号的证书：
${TEAMS}
选一个，写进 clients/ios/${LOCAL}：DEVELOPMENT_TEAM = 上面的一个"
  echo "DEVELOPMENT_TEAM = $TEAMS" >>"$LOCAL"
  echo "签名用的账号写进了 ${LOCAL}（不进仓库）"
fi

# 挑连着的 iPhone。列表里也有模拟器，要去掉
LIST="$(mktemp)"
trap 'rm -f "$LIST"' EXIT
xcrun devicectl list devices --json-output "$LIST" >/dev/null
PHONE="$(python3 - "$LIST" "${1:-}" <<'PY'
import json, sys
want = sys.argv[2]
phones = []
for d in json.load(open(sys.argv[1]))["result"]["devices"]:
    hardware, name = d.get("hardwareProperties", {}), d.get("deviceProperties", {}).get("name", "")
    if hardware.get("deviceType") != "iPhone" or hardware.get("reality") == "simulated":
        continue
    if want and want not in (name, hardware.get("udid"), d.get("identifier")):
        continue
    if not want and d.get("connectionProperties", {}).get("tunnelState") == "unavailable":
        continue  # 以前连过，现在不在
    phones.append((hardware.get("udid", ""), name))
if len(phones) == 1:
    print("\t".join(phones[0]))
else:
    print("没找到 iPhone：用线连上、解锁、点“信任”，再打开开发者模式（README 1.2）" if not phones else
          "有几台 iPhone，写上要装哪台：" + "、".join(f"./install.sh \"{name}\"" for _, name in phones), file=sys.stderr)
    sys.exit(1)
PY
)"
UDID="${PHONE%%$'\t'*}"
echo "装到：${PHONE#*$'\t'}"

LOG=build/install.log
mkdir -p build
# 手机自己转换用的引擎、词库和模型：每次都重新做，不然更新了代码，装进去的引擎还是旧的
echo "正在准备手机自己转换的数据，第一次要下载约 80 MB……"
if ! node Engine/build.mjs >"$LOG" 2>&1; then
  tail -5 "$LOG" >&2
  fail "手机自己转换的数据没做成：先在仓库目录里跑过 pnpm install 和 pnpm data，再看能不能连上 huggingface.co"
fi
echo "正在编译，第一次要几分钟……"
if ! xcodebuild -project RemoteIme.xcodeproj -scheme RemoteIme -configuration Release -destination "id=$UDID" \
  -derivedDataPath build/DerivedData -allowProvisioningUpdates -allowProvisioningDeviceRegistration build >"$LOG" 2>&1; then
  grep -E "error:" "$LOG" | sort -u >&2 || tail -20 "$LOG" >&2
  fail "没编译成。常见的原因见 README 第 4 节，全部输出在 clients/ios/${LOG}"
fi
xcrun devicectl device install app --device "$UDID" build/DerivedData/Build/Products/Release-iphoneos/RemoteIme.app
echo "装好了。第一次装的，接着做 README 1.4；7 天后打不开了，再跑一次这个脚本，设置都还在"
