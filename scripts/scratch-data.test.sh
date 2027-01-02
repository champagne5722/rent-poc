#!/usr/bin/env bash
# scripts/lib/scratch-data.sh 的測試（#1007）。執行：scripts/scratch-data.test.sh（npm run test:scripts 會跑）
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/scratch-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
passed=0; failed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1"; shift; [ $# -gt 0 ] && echo "     $*"; }
expect_eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "預期「$2」，實際「$3」"; fi; }

# shellcheck source=lib/scratch-data.sh
. "$HERE/lib/scratch-data.sh"

mkdir -p "$TMP/rent-poc-data-old.x"; touch -t 202001010000 "$TMP/rent-poc-data-old.x"
scratch_data_init e2e-3410 "$TMP"
[ ! -e "$TMP/rent-poc-data-old.x" ] && ok "init 掃掉超過 1 天的舊目錄" || bad "init 掃掉舊目錄"
dir=$SCRATCH_DATA_PATH
[ -d "$dir" ] && ok "init 建出目錄" || bad "init 建出目錄"
expect_eq "init 設定 APP_DATA_DIR" "$dir" "${APP_DATA_DIR:-}"
case "$dir" in "$TMP"/rent-poc-data-e2e-3410.*) ok "目錄在暫存根目錄下、名稱含標記" ;; *) bad "目錄名稱" "$dir" ;; esac

# 模擬伺服器寫入
mkdir -p "$dir/files/signed-document/org1" "$dir/mock-signing"
head -c 1048576 /dev/zero > "$dir/files/signed-document/org1/a.pdf"
echo x > "$dir/mock-signing/b.pdf"

scratch_data_clean
[ ! -e "$dir" ] && ok "clean 後整個目錄（含檔案）不在" || bad "clean 後整個目錄不在"
expect_eq "clean 後 TMP 底下沒有殘留" 0 "$(find "$TMP" -mindepth 1 -maxdepth 1 -name 'rent-poc-data-*' | wc -l | tr -d ' ')"

# 沒 init 就 clean：不報錯、不刪別的東西
mkdir -p "$TMP/keep"; echo k > "$TMP/keep/f"
scratch_data_clean
expect_eq "沒 init 時 clean 不動其他檔案" k "$(cat "$TMP/keep/f")"

# 路徑被改成不含標記的目錄時拒絕刪除
SCRATCH_DATA_PATH="$TMP/keep"
scratch_data_clean
expect_eq "路徑不含標記時不刪" k "$(cat "$TMP/keep/f" 2>/dev/null)"

# 呼叫端異常結束時，trap 仍會清掉（外殼用 trap cleanup EXIT）
out=$(bash -c ". '$HERE/lib/scratch-data.sh'; scratch_data_init trap '$TMP'; trap scratch_data_clean EXIT; echo \"\$SCRATCH_DATA_PATH\"; exit 3")
rc=$?
expect_eq "異常結束碼原樣" 3 "$rc"
[ ! -e "$out" ] && ok "exit 觸發 trap 後目錄已刪" || bad "exit 觸發 trap 後目錄已刪" "$out"

echo
echo "通過 ${passed}，失敗 $failed"
[ "$failed" -eq 0 ]
