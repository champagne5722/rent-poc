#!/bin/sh
# 完成檢查 hook 的入口。找不到 node 時放行。
PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
command -v node >/dev/null 2>&1 || exit 0
# 載入紀錄與完成檢查必須讀同一個目錄。目錄由腳本所在的 repo 根決定，與 load-recorder 的 SKILL_FLOW_ROOT 一致。
SKILL_FLOW_ROOT="${SKILL_FLOW_ROOT:-$(cd "$(dirname "$0")/../../.." && pwd)}"
export SKILL_FLOW_ROOT
exec node "$(dirname "$0")/completion-gate.mjs"
