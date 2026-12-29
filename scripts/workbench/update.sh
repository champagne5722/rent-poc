#!/bin/sh
# 更新看板。這一支放在看板資料夾裡執行（從程式庫的 scripts/workbench/update.sh 複製過去），旁邊要有 設定.sh，寫一行 REPO=<程式庫的完整路徑>。
#   update.sh                  成功 0；另一次正在跑 3；失敗 1
#   update.sh --for-schedule   給排程的執行前檢查用，反過來：成功 1（安靜結束），失敗 0（叫人來看）；另一次正在跑也是 1
#   其他參數原樣交給 update.mjs。
# 為什麼多這一層：排程把「非 0」一律當成沒事。更新程式自己掛掉、找不到程式庫、沒裝 node 時也是非 0，沒有這一層就沒有人會知道。
# 這一支自己不見、不能執行、被 kill -9 時，它沒辦法替自己說話，所以排程要寫成：
#   sh -c '<看板資料夾>/update.sh --for-schedule; [ $? -ne 1 ]'
# 失敗的原因在 last-error.txt。

RC=1
SCHEDULE=0
CHILD=
# 不管從哪裡結束，都從這裡出去：排程只有真的成功（或另一次正在跑）才安靜
leave() {
  trap - EXIT
  [ "$SCHEDULE" = 0 ] && exit "$RC"
  [ "$RC" = 1 ] && exit 0
  exit 1
}
stopped() {
  trap '' TERM INT HUP
  RC=1
  [ -n "$CHILD" ] && kill -TERM "$CHILD" 2> /dev/null && wait "$CHILD"
  explain "更新到一半被中斷"
  leave
}
explain() {
  echo "$(date '+%-m/%-d %H:%M') 沒有更新完：${1}。看板還是完整的，是幾點的資料看頁面上寫的。" > "$BOARD/.last-error.sh.new" && mv -f "$BOARD/.last-error.sh.new" "$BOARD/last-error.txt"
  cat "$BOARD/last-error.txt" >&2
}

for a in "$@"; do
  shift
  if [ "$a" = --for-schedule ]; then SCHEDULE=1; else set -- "$@" "$a"; fi
done
trap leave EXIT
trap stopped TERM INT HUP

BOARD=$(cd "$(dirname "$0")" && pwd)
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH:/Applications/Orca.app/Contents/Resources/bin"
export PATH
unset NODE_OPTIONS

# 設定檔只讀那一行字，不執行它：寫壞了也不會讓這一支提早結束
REPO=$(sed -n "s/^REPO=//p" "$BOARD/設定.sh" 2> /dev/null | tail -n 1 | tr -d "\"'\r")
if [ -z "$REPO" ] || [ ! -f "$REPO/scripts/workbench/update.mjs" ]; then
  explain "找不到更新程式，設定.sh 寫的位置不對，或那個資料夾被移走了"
elif ! command -v node > /dev/null 2>&1; then
  explain "這台電腦找不到 node"
else
  # 放到背景再等：這樣自己被要求結束時，才來得及處理
  node "$REPO/scripts/workbench/update.mjs" --board "$BOARD" "$@" &
  CHILD=$!
  wait "$CHILD"
  CODE=$?
  CHILD=
  case $CODE in
    20) RC=0 ;;
    3) RC=3 ;;
    10) RC=1 ;;
    *) explain "更新程式沒有跑完就結束了（結束碼 ${CODE}）" ;;
  esac
fi
leave
