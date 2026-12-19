#!/usr/bin/env bash
# E2E 與冒煙用的暫存資料目錄（#1007）。用法：source 這個檔，再呼叫函式。
#
# 為什麼：應用程式的本機檔案儲存與 mock 簽署的 PDF 寫在 DATA_DIR（預設 worktree 的 data/）。
# 每次 E2E 與冒煙都往同一個目錄寫，不會被清掉。2026-12-19 一個 worktree 的 data/files 累積到 4.3 GB，
# 與其他來源一起把資料磁碟用滿，開發機當機（#940 留言）。
# 做法：每次執行建一個暫存目錄，用環境變數 APP_DATA_DIR（src/lib/db.ts）指給伺服器，結束時整個刪掉。
#
# scratch_data_init <名稱> [暫存根目錄]   建目錄並 export APP_DATA_DIR。根目錄預設 ${TMPDIR:-/tmp}
# scratch_data_clean                      刪掉 scratch_data_init 建的目錄。沒建過就什麼都不做
SCRATCH_DATA_MARK="rent-poc-data"
SCRATCH_DATA_PATH=""

scratch_data_init() {
  local root=${2:-${TMPDIR:-/tmp}}
  # 被強制收掉的前次執行來不及清，這裡順手掃掉超過 1 天的舊目錄
  find "${root%/}" -maxdepth 1 -type d -name "$SCRATCH_DATA_MARK-*" -mtime +1 -exec rm -rf {} + 2>/dev/null
  SCRATCH_DATA_PATH=$(mktemp -d "${root%/}/$SCRATCH_DATA_MARK-$1.XXXXXX") || return 1
  export APP_DATA_DIR=$SCRATCH_DATA_PATH
}

scratch_data_clean() {
  # 只刪自己建的目錄：名稱必須含標記，避免變數被改成別的路徑時誤刪。
  case "$SCRATCH_DATA_PATH" in
    */"$SCRATCH_DATA_MARK"-*) rm -rf "$SCRATCH_DATA_PATH" ;;
  esac
  SCRATCH_DATA_PATH=""
}
