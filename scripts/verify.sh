#!/usr/bin/env bash
# 用法：scripts/verify.sh [--full]（在要驗證的 worktree 根目錄執行，或 npm run verify、npm run verify:full）
# 預設（npm run verify）：型別檢查、和這個分支的改動有關的 vitest、整組 node 測試、改到的 .sh 對應的 shell 測試、改到的檔案的 lint、被 .gitignore 排除的檔案檢查。
#   範圍由 scripts/ci/verify-scope.mjs 算，「改動」含已提交與還沒提交的。只要有任何改動，就跑整組 node 測試（清單是 package.json 的 test:scripts）。
#   算不出範圍時印出訊息，仍照跑已經算得出的測試與整組 node 測試。
# --full（npm run verify:full）：型別檢查、完整測試、完整 lint、被忽略檔案檢查（#1006）。分工見 docs/agents/implementing.md。
# 任何一項失敗就回傳非 0。整段只佔一個排程名額（成本 4 GB），內部的 npm script 因為重入不再排隊。
set -u
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
here=$(cd "$(dirname "$0")" && pwd)
if [ -z "${HEAVY_HELD:-}" ] && [ "${CI:-}" != "true" ]; then
  exec "$here/heavy.sh" verify "$here/verify.sh" "$@"
fi
cd "$here/.." || exit 2

# 被 .gitignore 排除的檔案不會進版控。測試若讀到它們，在這個 worktree 會過、在別處會失敗（MIL-88 的 .pem）。
ignored=$(git status --short --ignored src db scripts docs 2>/dev/null | grep '^!!')
if [ -n "$ignored" ]; then
  echo "IGNORED FILES（不會進版控，確認測試沒有依賴它們）："
  echo "$ignored"
  ign=1
else
  ign=0
fi

node scripts/ci/verify-local.mjs "$@"; run_rc=$?
echo "RESULT run=$run_rc ignored=$ign head=$(git rev-parse --short HEAD)"
[ "$run_rc" = 0 ] && [ "$ign" = 0 ]
