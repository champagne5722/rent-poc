#!/bin/sh
# PermissionRequest hook 的入口。固定搜尋路徑、清空其餘環境變數再執行，避免執行環境帶進來的設定或假的 node 改掉判斷結果。
# 找不到 node 時沒有輸出，照原本的方式詢問，不會放行。
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
command -v node >/dev/null 2>&1 || exit 0
exec env -i PATH="$PATH" CLAUDE_CODE_REMOTE="$CLAUDE_CODE_REMOTE" node "$(dirname "$0")/no-human-prompt.mjs"
