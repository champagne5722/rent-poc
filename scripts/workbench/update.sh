#!/bin/sh
# 更新看板。這一支放在看板資料夾裡執行（從程式庫的 scripts/workbench/update.sh 複製過去），旁邊要有 設定.sh，寫一行 REPO=<程式庫的位置>。
#   update.sh                  成功 0；另一次正在跑 3；失敗 1
#   update.sh --for-schedule   給排程的執行前檢查用，反過來：成功 1（安靜結束），失敗 0（叫人來看）；另一次正在跑也是 1
#   其他參數原樣交給 update.mjs。
# 為什麼多這一層：排程把「非 0」一律當成沒事。更新程式自己掛掉、找不到程式庫、沒裝 node 時也是非 0，沒有這一層就沒有人會知道。
# 失敗的原因一定在 last-error.txt。
BOARD=$(cd "$(dirname "$0")" && pwd)
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH:/Applications/Orca.app/Contents/Resources/bin"
export PATH
unset NODE_OPTIONS

SCHEDULE=0
for a in "$@"; do
  shift
  if [ "$a" = --for-schedule ]; then SCHEDULE=1; else set -- "$@" "$a"; fi
done

explain() {
  echo "$(date '+%-m/%-d %H:%M') 沒有更新：${1}。看板留著原本那一份。" > "$BOARD/.last-error.sh.new" && mv -f "$BOARD/.last-error.sh.new" "$BOARD/last-error.txt"
  cat "$BOARD/last-error.txt" >&2
}

REPO=
[ -f "$BOARD/設定.sh" ] && . "$BOARD/設定.sh"
if [ -z "$REPO" ] || [ ! -f "$REPO/scripts/workbench/update.mjs" ]; then
  explain "找不到更新程式，設定.sh 寫的位置不對，或那個資料夾被移走了"
  RC=1
elif ! command -v node > /dev/null 2>&1; then
  explain "這台電腦找不到 node"
  RC=1
else
  node "$REPO/scripts/workbench/update.mjs" --board "$BOARD" "$@"
  RC=$?
  case $RC in
    20) RC=0 ;;
    3) ;;
    10) RC=1 ;;
    *) explain "更新程式沒有跑完就結束了（結束碼 ${RC}）"; RC=1 ;;
  esac
fi

[ "$SCHEDULE" = 0 ] && exit "$RC"
[ "$RC" = 1 ] && exit 0
exit 1
