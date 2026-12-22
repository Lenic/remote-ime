#!/bin/bash
# 删掉输入法。偏好设置（服务端地址和密码）不删，要删：defaults delete com.github.lenic.inputmethod.RemoteIme
set -euo pipefail
pkill -x RemoteIme 2>/dev/null || true
rm -rf "$HOME/Library/Input Methods/RemoteIme.app"
echo "已删除。输入法菜单里的条目在注销重新登录后消失。"
