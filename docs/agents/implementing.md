# 實作子對話的環境與規則

實作票（`/implement`）的 agent 開工前讀一次。派工單只寫這份文件沒有的值：主幹分支名、`npm_config_cache`、冒煙用的 port、migration 編號區段。快取目錄固定是 `${XDG_CACHE_HOME:-$HOME/.cache}/rent-poc`，環境文件 `docs/agents/environment.md` 有說明。

開發機只有 16 GB 記憶體，資料磁碟約 460 GB。多個重命令同時執行會讓整台機器停止回應，磁碟滿了系統會強制結束程式（2026-12-19 當機，根因在 #940 留言），所以重命令必須經過排程（下一節），而且預設交給 CI。

## 本機與 CI 的分工（#1007）

- CI 會跑的檢查，本機不重跑。PR 開了之後，CI 跑型別檢查、lint、分片的完整 vitest（含真實 PostgreSQL；只改畫面的 PR 只跑有關的測試，見 `docs/deployment.md` 的「依風險分級」）、可用性的 E2E 與部署用映像的冒煙。本機不重跑這些的完整版；只有要先在本機重現 CI 的失敗時才跑，而且只跑失敗的那個檔案。完整測試交給 CI，合併前必須通過 CI 的完整檢查；這條規則只寫在這裡，其他地方引用。
- 重任務預設由 CI 跑：完整 vitest、E2E、真實 PostgreSQL 測試、正式建置。本機只做讀檔、改檔、`npm run verify`（下一節）與動到的單一測試檔。
- 必須在本機跑的重任務，一次一個，而且經 `scripts/heavy.sh`。不得開第二個終端同時跑另一個重任務。
- 同時開工的工人名額是 2 個，兩條線各 1 個（#845，使用者定的）。以工人名額為準：兩個名額都有人在用時，新的工作等前面的結束。
- 工作對話（同時開著的 worktree 與子代理，含已做完、等合併的）的常駐上限是 3 個。它不是工人名額：它限制記憶體與磁碟的常駐佔用，兩個數字管不同的事，衝突時以工人名額為準。理由：
  - 記憶體：16 GB 扣掉常駐的 Docker 虛擬機約 5 GB，再扣系統與瀏覽器，剩的給重任務只夠一個。每個工作對話本身（Claude 與編輯用的 node 行程）常駐約 1 GB。
  - 磁碟：每個 worktree 含 `node_modules` 與 `.next` 約 1.3 GB，2026-12-19 的 17 GB 來自 13 個多數已合併的 worktree。
  - 超過 3 個時，新的工作等前面的合併或封存。已合併的 worktree 當下清掉：只清自己用的；在使用那個工作資料夾的對話結束後，從主工作目錄執行 `npm run worktree:clean -- <路徑>`（對話還開著時，行程檢查會擋下；一次一個，條件與限制見 `docs/agents/practices.md`「對話、worktree 與 git」；清單用 `npm run worktree:list`）。

## 本機驗證：`npm run verify`（#1006）

| 指令 | 跑什麼 | 本機要不要跑 |
|---|---|---|
| `npm run verify` | 型別檢查、和這個分支的改動有關的 vitest、整組 node 測試（有任何改動就跑）、改到的 `.sh` 對應的 shell 測試、改到的檔案的 lint（呼叫 `npm run lint`，有警告就失敗）、被忽略檔案檢查 | 跑，時機照「回報前」一節 |
| `npm run verify:full` | 型別檢查、完整 vitest、完整 lint、被忽略檔案檢查 | 不要求，CI 會跑 |

- 範圍由程式算，不由工人挑：`scripts/ci/verify-scope.mjs`。「改動」是這個分支相對 `origin/dev` 的共同祖先的差異，含已提交、已暫存、未暫存與未追蹤的檔。
- 基準固定是 `origin/dev`，沒有環境變數或旗標可以改它。改名算「舊路徑刪掉、新路徑新增」。檔案還在磁碟上、只是不在版控裡的，不當成刪除。
- 改到 `src`、`e2e`、`eslint-rules` 的檔：vitest 用 CI 的 `test-related` 工作同一份算法（`scripts/ci/affected.mjs` 的 `relatedInputs`）。和 CI 的差別：verify 用在所有改動，所以不只改畫面時，多收 `src/app/api` 與 `src/lib/pg` 的讀檔測試（CI 的 `test-related` 不變）。`relatedInputs` 不把 `.pg.test.ts` 當讀檔測試收進來；改到的 `.pg.test.ts` 本身仍交給 vitest，沒有 `TEST_DATABASE_URL` 時它靜默跳過，所以不算驗過，由 CI 與驗證者執行（見「真實 PostgreSQL 測試」）。只改測試檔時，守門測試也跑。
- node 測試不猜哪些有關：只要有任何改動（含只改文件），就跑整組。清單與旗標只有一份定義，是 `package.json` 的 `test:scripts` 裡 `node --test` 的那幾個 glob 與 `--` 開頭的旗標，`npm run test:scripts` 與 `npm run verify` 讀同一份（`scripts/ci/node-test-globs.mjs`）。旗標只認 `--旗標=值` 的寫法。整組不因為慢而改成只跑一部分：超過 60 秒時照實回報秒數，不改回用猜的選測試。
- 整組 node 測試的暫存（#1457）：旗標 `--test-global-setup=scripts/ci/test-tmp-root.mjs` 在整組開始時建這次執行專用的根目錄（名稱 `rent-poc-test-run-<pid>-…`，在原本的系統暫存底下），並把 `TMPDIR` 指過去；跑完、失敗、收到 `SIGINT`、`SIGTERM`、`SIGHUP` 時整個刪掉。`SIGKILL` 收不到訊號，所以每次開始時會刪掉 pid 已不存在或超過 24 小時的舊根目錄（別條線還活著的根目錄不動）。結束時列出系統暫存與 `/tmp` 新增的項目：`CI=true` 或 `TEST_TMP_STRICT=1` 時有殘留就讓整組失敗並列出名稱；本機預設只警告，因為開發機同時有許多條線在寫系統暫存，分不出是誰建的。`TEST_TMP_WATCH_DIRS` 換掉監看的資料夾。殘留檢查只比對監看資料夾的第一層：測試把暫存建在既有資料夾的子層（例如 `/tmp/某個已存在的資料夾/新資料夾`），檢查看不到，這是做不到的情況。verify 讀不到旗標時照舊跑 node 測試，但在輸出最前面印一行「警告：」，這次的暫存不會被收掉。殘留警告的每一行以 `[test-tmp-root]` 開頭，verify 的輸出過濾會留下。直接執行單一測試檔（`node --test <檔>`）不經過這個旗標，暫存仍留在系統暫存。
- 測試暫存的自動清理（#1019）：整組結束後仍留在系統暫存第一層的資料夾，由 `scripts/ci/test-tmp-sweep.mjs` 自動清掉，不必問使用者。下列條件全部成立才刪：
  - 名稱符合這個 repo 的測試程式建立暫存的樣式，後面接 6 個英數字的尾碼。樣式由程式從目前 checkout 的測試檔（`*.test.mjs`、`*.test.js`、`*.test.ts`、`*.test.tsx`、`*.test.sh`）與檔名含 `kit` 的 `.mjs`、`.ts` 推導：`os.tmpdir()` 後面的字串，以及 shell 測試的 `mktemp -d "${TMPDIR:-/tmp}/<名稱>.XXXXXX"`。`${…}` 當成一段英數、`_`、`.`、`-`；固定開頭少於 4 個字元的不納入。沒有手寫清單，所以新測試照「寫新測試時暫存放哪裡」的寫法（`mkdtemp(path.join(os.tmpdir(), '<名稱>-'))`）就會被涵蓋；把暫存名稱組在變數裡、推導不到時，這個機制清不到它。
  - 擁有者是執行的人，而且是真的資料夾，不是符號連結。
  - 整棵樹最新的修改時間超過 1 小時。
  - 沒有行程開啟裡面的檔案，也沒有行程以它為工作目錄。查不到行程時（沒有 `lsof`、逾時、輸出少到不可信）一個都不刪。
  - 不動：`rent-poc-test-run-*` 根目錄（上一條的機制處理）、`/tmp`、各對話的草稿區、名稱不符合樣式的任何東西。
  - 掃的資料夾本身是系統暫存時一個都不刪，也不讀那個資料夾的內容：真實路徑是 `/tmp`、`/private/tmp`、`/var/tmp`、`/private/var/tmp` 或檔案系統根目錄，紀錄寫「掃的是系統暫存，一個都不動」。開發機沒有設 `TMPDIR` 時，`os.tmpdir()` 回 `/tmp`，這時清理不會刪東西；整組 node 測試用 `TMPDIR` 指到專用根目錄，不受影響。
  - 不擋人：開對話的掛鉤（`scripts/hooks/test-tmp-sweep-hook.mjs`）與整組 node 測試結束時只啟動清理就返回，清理在獨立的行程執行。整體上限 90 秒：期限在資料夾與資料夾之間檢查，單一資料夾的刪除不中斷，所以實際結束時間最多比 90 秒多一個資料夾的刪除時間；沒有計時器當最後防線（同步執行時計時器不會觸發）。超過期限就自己結束，剩下的留到下次。同一時間只有一個（鎖；超過 10 分鐘視為失效）。距離上次完成不到 15 分鐘不跑。清理的錯誤不影響開對話，也不改變測試的通過與否。`CI=true` 或環境變數 `TEST_TMP_SWEEP=0` 時不啟動。
  - 紀錄：每次實際執行在 `${XDG_STATE_HOME:-$HOME/.local/state}/rent-poc/test-tmp-sweep.log` 加一行（時間、這次掃的資料夾的真實路徑、刪了幾個、略過幾個與原因分類、花了幾秒），只留最後 200 行。
  - 合併後第一次執行時，從紀錄那一行的「掃 <路徑>」確認開對話的掛鉤掃的是哪個資料夾。
  - 環境變數 `TEST_TMP_SWEEP_SCRIPT` 換掉背景行程要執行的腳本，只供測試使用，平常不得設定。
  - 手動：`npm run test-tmp:sweep` 在前景執行並印出那一行（不看 15 分鐘的間隔，仍取鎖）；`npm run test-tmp:sweep -- --dry-run` 只列不刪、不寫紀錄。
  - 測試怎麼寫：用替身（行程查詢、時間、私有的暫存資料夾），不依賴真的 `lsof`，不刪真的系統暫存。本機跑會經過整組結束的啟動點的指令（`npm run verify`、`npm run test:scripts`）時，建議加 `TEST_TMP_SWEEP=0`，避免在驗證當下刪到真的暫存。
- 寫新測試時暫存放哪裡：用 `os.tmpdir()`，例如 `mkdtemp(path.join(os.tmpdir(), '<名稱>-'))`，不寫死 `/tmp`；測試啟動的子行程不把 `env` 整個換掉，用 `{ ...process.env, ... }` 保留 `TMPDIR`。不必為了清暫存另寫 `afterEach`，根目錄整個刪；測試要驗證「清理」本身時才自己清。
- shell 測試（`scripts/heavy.test.sh`、`scripts/scratch-data.test.sh`、`scripts/pg-test.test.sh`）：改到對應的 `.sh`（`scripts/heavy.sh`、`scripts/heavy-orphans.sh`；`scripts/lib/scratch-data.sh`；`scripts/pg-test.sh`、`scripts/lib/pg-test-container.sh`、兩支 `rehearse-local.sh`、`deploy/smoke-test.sh`）或測試本身時，跑那一個。它們全程用替身的 `docker`，不碰真的 Docker。對不到任何 shell 測試的 `.sh`（例如 `scripts/verify.sh`），以及新增或改到不在對應表的 `.test.sh`，verify 印出「另跑 `npm run test:scripts`」並判成範圍無法判斷。
- 改到 lint 規則（`eslint-rules/`、`eslint.config.mjs`）：跑完整 lint，其餘只 lint 改到的檔（含 `.mts`、`.cts`）。
- 算不出範圍時（改到共用設定、資料庫結構、測試環境、CI 設定，刪掉或改名程式類的檔，改到對不到 shell 測試的 `.sh`，或讀不到改動清單與整組 node 測試的清單），印出「範圍無法判斷，完整測試交給合併前檢查」和原因，並照跑已經算得出的有關 vitest 與整組 node 測試。
- 沒有任何改動時，印出「沒有相關的測試」，結束碼 0。型別檢查照跑。有改動時一定跑整組 node 測試，所以不會出現「範圍無法判斷又沒跑到任何測試」。
- 任何一項實際失敗，結束碼非 0；其餘項照樣跑完，讓一次看到全部的失敗。
- 本機驗證腳本判讀：`npm run verify` 跑有關測試，`npm run verify:full` 跑完整測試；輸出末行 `RESULT mode=` 若有任何一項 `名稱=數字` 不為 0、`ran=no`（未實際跑測試），或 node／shell 測試結束碼為 0 卻缺少摘要（`tests N`、「通過 N，失敗 M」），皆不得視為驗證通過。原舊本機完成檢查掛鉤已於 2026-12-27 退役，合併前的自動化測試改由 GitHub Actions `gates.yml`（`script-tests`）與 `ci-deploy` 強制把關。

## 久的命令與背景行程（#1006）

這一節是這條規則的唯一正本，其他文件引用這裡。

1. 預期要 2 分鐘以上的命令，用 Claude Code 的背景執行（Bash 工具的 `run_in_background`），由完成通知接續。命令跑完時對話會收到通知；收到之前去做別的事。例外：回報前最後一次 `npm run verify` 在前景跑，Bash 的 `timeout` 設 `600000`，確保確認完整輸出再回報。前景的 verify 逾時（超過 `600000`）時，再跑一次；仍逾時就照第 7 點「排隊逾時兩次」處理：不再重試，直接推送由 CI 驗，回報寫「verify 逾時兩次，本機沒有驗，由 CI 驗」，CI 通過前不算完成。
2. 不用 `sleep` 或迴圈等結果，不得用 `nohup` 或 `&` 把命令丟到背景。這兩種做法沒有完成通知，行程也不在對話的管理之內，結束時容易殘留。例外：`scripts/ci/test-tmp-sweep.mjs` 的 `launchSweep` 由程式啟動獨立行程，有時間上限與鎖，不在此限；代理自己執行命令時仍不得用 `nohup` 或 `&`。
3. 預期不到 2 分鐘的命令在前景跑完。
4. 推送後不在原地輪詢 CI。用背景指令執行 `gh pr checks <編號> --watch`，由完成通知接續。檢查還在排隊時，這個指令可能立刻結束，而且結束碼是 0：結果行沒有 `check` 的結論時，再執行一次。
5. 回報前收掉自己啟動的行程：背景命令、dev server、瀏覽器、vitest。先執行 `npm run heavy:orphans` 查（唯讀，只列出 next、vitest、playwright、無頭瀏覽器與 PGlite 的行程與是否孤兒），確認是自己啟動的才結束。回報寫明收掉了哪些，沒有殘留就寫「沒有殘留行程」。
6. 不得結束不是自己啟動的行程。
7. `scripts/heavy.sh` 回傳 75（排隊逾時）兩次就不再重試，也不在原地反覆重試（重試會一直占排隊的位置，#1006 的 C 線逾時就是這樣）。直接推送，由 CI 驗，回報寫「排隊逾時兩次，本機沒有驗，由 CI 驗」，CI 通過前不算完成。（原本的本機完成檢查掛鉤已隨四關切換退役，改由 GitHub Actions `gates.yml` 與 `ci-deploy` 統一把關。）

## 開工

1. 執行 `git status --short`，確認工作區乾淨。
2. 執行 `git fetch origin && git reset --hard origin/<主幹分支>`。主幹分支名由派工單提供。
3. 派工單說 `main` 已凍結時，不要併 `origin/main`。
4. 執行 `export PATH=/opt/homebrew/bin:$PATH`，並把 `npm_config_cache` 設成派工單提供的目錄。其他環境事實看 `docs/agents/environment.md`。
5. 執行 `ls node_modules/@electric-sql/pglite`。目錄不存在時，執行 `cp -Rc ${XDG_CACHE_HOME:-$HOME/.cache}/rent-poc/node_modules ./node_modules`。

worktree 自帶的 `node_modules` 可能缺套件，特別是 `@electric-sql/pglite` 與 `pglite-socket`。`package.json` 有變動時才用 `npm install`。

## 重命令

重命令有五種：vitest、eslint、tsc、`next dev`、`next build`。直接執行它們會被專案的 PreToolUse hook 擋下（`.claude/settings.json`，判斷邏輯在 `scripts/hooks/guard-heavy.mjs`）。被擋時，訊息會寫出正確的命令。

雲端工作階段裡，走 `PermissionRequest` 事件的允許詢問（包含改 `.claude/` 的設定檔）由 `scripts/hooks/no-human-prompt.mjs` 自動拒絕並說明怎麼繼續。它只拒絕、不放行；本機與 `AskUserQuestion`、`ExitPlanMode` 不受影響。有人正在看那個雲端對話時也一樣拒絕，需要人允許的事改在本機做。

它管不到、仍會停下來問人的情況（依[官方設定文件](https://code.claude.com/docs/en/settings)與 [hook 文件](https://code.claude.com/docs/en/hooks)）：

- 工作階段有第二個 repo（開始時就有或中途加入），或是專案的雲端討論串：repo 的 hook 不會讀。
- 沙盒指令的網路許可：不走這個事件。
- 找不到 node 或腳本、腳本出錯、逾時：沒有輸出，回到原本的允許流程，不會放行。
- 有其他程式代替使用者回答允許時（例如 Agent SDK 的宿主）：兩邊誰先回答就算誰的。

是不是雲端、專案在哪裡，都看 Claude Code 給的環境變數（名稱在腳本裡）。本機若自己設成雲端，也會被拒絕。

| 要做的事 | 命令 | 成本 |
|---|---|---|
| 完整測試 | `npm test` | 4 GB |
| 指定檔案或目錄的測試 | `npm test -- <路徑>` | 3 GB |
| eslint | `npm run lint` | 3 GB |
| 型別檢查 | `npm run typecheck` | 1 GB |
| 有關的測試、型別檢查、改到的檔案的 lint 加被忽略檔案檢查 | `npm run verify` | 4 GB |
| 完整的三項加被忽略檔案檢查 | `npm run verify:full` | 4 GB |
| 正式建置 | `npm run build:local` | 3 GB |
| 其他吃記憶體的命令 | `scripts/heavy.sh <標籤> <命令>` | 3 GB |

lint 的標準（#1374）：有警告就失敗。這個標準只寫在 `package.json` 的 `lint` 指令（`--max-warnings=0`），CI 的 static 工作與本機的 `npm run verify` 都呼叫 `npm run lint`，不另外帶旗標。`scripts/ci/lint-standard-1374.test.mjs` 確認兩邊一致。

排程的規則在 `scripts/heavy.sh` 的檔頭註解，那裡也有所有環境變數。重點如下：

- 預算 8 GB。命令的成本加上已佔用的成本超過預算時，命令排隊。
- 回傳 75 代表排隊逾時。不要繞過排程；處理照「久的命令與背景行程」第 7 點。
- 回傳 76 代表系統空閒記憶體不足。停下來回報。
- 回傳 77 代表資料磁碟可用空間不足。停下來回報。
- 回傳 78 代表命令的行程群組實際用量超過「成本加 2 GB」，整組已被收掉。回報，不要重跑。
- 回傳 79 代表執行中系統空閒記憶體掉到 10% 以下，整組已被收掉。回報。
- 回傳 80 代表標籤含 `e2e` 的命令在同一目錄已連續失敗 2 次，不再執行。回報失敗原因，不要重跑；修好後用 `HEAVY_RESET_FAILS=1` 歸零。失敗計數的規則：以「標籤加目錄」計，成功一次歸零，超過 1 小時也自動歸零。理由：連續兩次失敗代表原因不是偶發，再跑一次只是多占一個 9 GB 的名額（2026-12-19 一小時內重跑 9 次）；1 小時後占用的記憶體與 port 已經不同，原因可能已消失，所以讓計數自然過期，不必每次人工歸零。
- 命令執行期間排程用 `caffeinate` 綁住睡眠。
- 結束或被收掉時，命令的整個行程群組（dev server、瀏覽器、vitest）一起收掉。懷疑還有殘留時，照「久的命令與背景行程」第 5 點查。
- 回傳 124 代表命令超過逾時，整個行程群組已被收掉。
- 排程能重入。`scripts/heavy.sh x npm test` 的內層不會再排隊。
- `CI=true` 時直接放行。
- 名額目錄在所有 worktree 共用的位置。用 `HEAVY_DIR` 覆寫。
- Docker 虛擬機在跑時，預算扣掉它的常駐記憶體 5 GB（`HEAVY_DOCKER_GB`）。預算 8 GB 時剩 3 GB，重命令一次只能跑一個，成本超過可用預算的命令降到可用預算。
- 放行前檢查資料磁碟可用空間。低於 10 GB（`HEAVY_DISK_MIN_GB`）先等最多 2 分鐘；仍不足回傳 77，命令不執行。看到 77 時，先清掉自己用的已合併 worktree（`npm run worktree:clean -- <路徑>`）、`data/` 底下可重建的檔案與自己啟動的容器的建置快取，再重試或改由 CI 跑。不得停止或刪除不是自己啟動的程式、容器或 volume。例外：`npm run test:pg` 依登記管理自己的測試容器（見「真實 PostgreSQL 測試」），那個容器由它刪除。

使用規則：

- 久的命令與背景行程怎麼處理，照「久的命令與背景行程」一節。
- 開發中只跑動到的目錄。
- 完整測試與回報前跑什麼，照「本機與 CI 的分工」與「回報前」兩節。
- 新增大量 PGlite 測試後，用 `scripts/measure/measure-full-run.sh` 重新量測尖峰。逐檔量測用 `scripts/measure/measure-test-mem.sh`。兩者的用法在檔頭，都要經過 `scripts/heavy.sh`。

## 冒煙：PGlite dev server 與 API

冒煙用 Node 的 `fetch` 腳本打 dev server。不用任何互動式瀏覽器，包括 `mcp__Claude_Browser__*`、`preview_*`、`mcp__claude-in-chrome__*`、`mcp__computer-use__*`。

啟動 dev server、跑冒煙、關閉 dev server 必須寫在同一個腳本，dev server 不留在背景。外殼已經寫好：

```bash
scripts/heavy.sh smoke scripts/smoke/run-smoke.sh <port> <冒煙腳本.mjs> | tee <輸出檔>
```

- `<port>` 由派工單提供，每個子對話不同。
- 冒煙腳本從環境變數 `BASE_URL` 取得 dev server 位址。
- 外殼把檔案儲存與 mock 簽署的 PDF 寫到這次執行專用的暫存目錄（環境變數 `APP_DATA_DIR`，`scripts/lib/scratch-data.sh`），結束時整個刪掉，不在 worktree 的 `data/` 累積（#1007）。
- 外殼用 `scripts/smoke/pg-socket-server.mjs` 啟動 PGlite 加 socket，當作 PostgreSQL。它是單一連線，所以外殼設定 `PG_POOL_MAX=1`。
- 這個伺服器需要 `@electric-sql/pglite-socket`，已在 devDependencies（#792）。
- 外殼結束時只殺自己 port 的 LISTEN 行程，並刪除自己的 `.next-smoke-<port>`。最後一行 `LISTEN <port>: 0` 代表已清乾淨。

## E2E 安全網（Playwright）

> **暫停（2026-11-28 起）。** UI 與功能還在開發，穩定後再處理。
>
> - 不新增、不更新 E2E 流程與截圖基準。
> - 不執行 `npm run e2e`、`npm run e2e:visual` 與 `e2e/baseline/` 的腳本。
> - 既有的 `e2e/` 檔留著，壞了也不修。
> - 畫面的驗證改成元件與頁面的單元測試、型別檢查與 lint。
> - 例外：前台找租屋地圖截圖（#1324）與示範租屋的照片截圖（#1327）。用途：前台列表頁、租屋頁與地圖是電腦版 1440 寬與手機版 iPhone 14 各一張，後台照片區四張只有電腦版，圖上方註明「測試環境，示範資料」，給人看畫面，因為示範站有密碼保護，不在示範站拍。獨立的 Playwright 專案 `map-shots`（`e2e/map-shots/`），外殼 `scripts/e2e/run-e2e.sh map-shots` 先在記憶體資料庫灌示範種子（`scripts/e2e/seed-demo-in-process.mjs`，和示範站同一份種子）。啟動方式：到 GitHub Actions 執行 `map-shots`，或只在截圖相關檔案有改動的 PR 自動執行（範圍以 `.github/workflows/map-shots.yml` 的 `paths` 為準）；不在開發機執行。圖磚載不到、地圖顯示失敗、公開刊登有漏標或頁面上有照片沒解碼成功時，測試失敗而且不留截圖（判斷在 `scripts/ci/map-shots-core.mjs`）。#1327 加拍前台找租屋列表與租屋頁的實景照片，以及後台刊登照片區的上傳前、上傳後、換封面後、移除後（`e2e/map-shots/listing-photos.shot.ts`）：前台沒有登入，後台用示範種子的刊登者帳號登入，登入頁與驗證碼頁不截，不留 trace。成品保存 3 天。
> - 下面各節是暫停前的做法，保留作為恢復時的參考。其中「必須」的要求在暫停期間不適用。
> - 例外：可用性的渲染檢查 `e2e/flows/usability.e2e.ts`（#792）照常執行並維護。它只開頁面量測（axe、觸控目標、焦點），不驗證操作流程，所以 UI 改版不會讓它失效；CI 的 `usability` 工作會跑它與 `design-system-*.e2e.ts`，這兩者用到的 `e2e/helpers/` 與 `e2e/baseline/session.ts` 也照常維護。新增或改版頁面時，照 `usability-baseline` skill 的流程更新它的頁面清單與基準。
> - 例外：走查（#1278），有兩條。五種業務走查（`five-businesses.walk.ts`）：把租賃、委託管理、包租、轉租、委託租賃各從入口走到合約生效。屋主自租走查（`self-rental.walk.ts`）：屋主自己出租，從登錄物件走到雙方簽完。兩條都是每一步留截圖，給人看畫面。它們是獨立的 Playwright 專案 `walkthrough`（`e2e/walkthrough/`），不在 `npm run e2e` 與 `e2e:visual` 裡。啟動方式：到 GitHub Actions 執行 `walkthrough`（分支任選），手動執行時得用 `only` 輸入只跑名稱符合的走查；或只在走查相關檔案有改動的 PR 自動執行；不是必要檢查，不在開發機執行。成品（截圖與摘要）保存 3 天。摘要列出目前用 API 代替、還沒走畫面的步驟。
> - 例外：示範站走查（#1278）。屋主自租那一條對真的示範站走一次：簽署走點點簽沙盒，地圖用真的圖資，每一步記下示範站的版本並留截圖。啟動方式只有到 GitHub Actions 執行 `demo-walkthrough`，分支選 `demo`，再選走到送簽前（預設，不用點點簽沙盒額度：`gh workflow run demo-walkthrough.yml --ref demo`）或九步全走（用 1 份額度：`gh workflow run demo-walkthrough.yml --ref demo -f "until=九步全走（用 1 份點點簽額度）"`）；其他分支執行時明確失敗。開發機不得對示範站發請求，也不在開發機執行。成品（截圖與摘要）保存 3 天，共用清單頁只拍自己那一列或那張卡。做法與資料的規定見 `docs/deployment.md` 的「示範站走查」。
> - 例外：刊登照片的畫面測試（#1326）。使用者 2026-12-22 要求從畫面測完。用途：刊登者在後台上傳、換封面、移除、下架、重新上架照片，每個動作後用沒有登入的瀏覽器（桌機與手機）確認前台的列表與租屋頁，並留後台與前台的截圖。流程檔是 `e2e/flows/listing-photos.e2e.ts`。啟動方式：到 GitHub Actions 執行 `listing-photos`（分支任選），或只在照片相關檔案有改動的 PR 自動執行；不是必要檢查，不在開發機執行。成品（截圖）保存 3 天。

E2E 是 UI 重構的安全網（MIL-167、ADR-0090）。它驗證使用者看得到的行為。E2E 不在 CI 的 `check` 工作裡，也不在 `npm run verify` 裡。

### 內容

- 流程（`e2e/flows/`）：建約精靈建立草稿、合約送簽進入簽署中、物件列表建立物件、物件的出租權源文件核對（`ownership-review.e2e.ts`，含平台營運者在審核台判定）。
- 截圖基準（`e2e/visual/`）：合約列表、合約詳情、建約精靈的第一、二、四步、物件列表。基準圖在 `e2e/screenshots/`。
- 流程測試與截圖比對是兩個 npm script。恢復後，重構票改外觀時，流程測試必須通過，截圖比對失敗是預期的。

### 執行

1. 確認 `node_modules/@playwright/test` 存在。不存在時執行 `npm install`。
2. 確認 chromium 已安裝。沒有時執行 `npx playwright install chromium`。
3. 跑流程測試：

```bash
npm run e2e
```

4. 跑截圖比對：

```bash
npm run e2e:visual
```

- 兩個指令都經過 `scripts/heavy.sh`，成本 9 GB（2026-12-19 實測 dev server 7.7 GB 加瀏覽器 1.4 GB；成本超過可用預算時，E2E 獨佔排程）。每次約 70 秒。
- 外殼 `scripts/e2e/run-e2e.sh` 把 PGlite、伺服器與瀏覽器包在同一個腳本。伺服器 port 是 3410，PGlite port 是 54410。
- 外殼預設先跑正式建置（`next build`），再用 `next start` 起伺服器（#940）。`next dev` 邊跑邊編譯，記憶體會漲到觸發自動重啟，重啟中的請求斷線，長流程每次隨機失敗一題。要測 `next dev` 專有的熱更新時，在命令前加 `E2E_SERVER=dev`。CI 的可用性檢查用 `E2E_SERVER=dev`。
- 檔案儲存與 mock 簽署的 PDF 寫到這次執行專用的暫存目錄（`APP_DATA_DIR`），結束時整個刪掉。通過時 PGlite、建置與伺服器的 log 也刪掉，失敗時留著查。
- 結束時外殼只清自己的 port 與 `.next-e2e-3410`。最後一行 `LISTEN 3410: 0` 代表已清乾淨。
- 外殼啟動前，如果 port 3410 或 54410 已被占用，會直接停止（結束碼 65）。
- 資料庫每次都是全新的記憶體 PGlite，不依賴既有資料，也不需要 Docker。
- 簽署走 mock 模式。外殼清掉 `DOTTEDSIGN_CLIENT_ID` 與 `DOTTEDSIGN_CLIENT_SECRET`，不呼叫點點簽。
- 登入走 email 驗證碼流程。Mailer 用 log adapter，測試從 `/demo/otp` 取碼。應用程式碼沒有為測試開後門。
- 失敗時的 trace 與截圖在 `e2e-results/`。用 `npx playwright show-trace <trace.zip>` 查看。
- 用 `E2E_SERVER=dev` 執行 `next dev` 時，Next 會改寫 `tsconfig.json` 的 `include`。跑完 E2E 後，執行 `git checkout tsconfig.json`，不要把這個變動 commit。

### 更新截圖基準

只有主控在階段驗收時更新基準。重構票不更新。

1. 先跑 `npm run e2e:visual`，確認差異都是預期的外觀變動。
2. 執行下列指令更新基準：

```bash
npm run e2e:visual -- --update-snapshots
```

3. 檢查 `e2e/screenshots/` 的新圖，再 commit。

### 讓截圖能重現的做法

- 視窗 1440x900、台北時區、繁體中文、亮色，設定在 `playwright.config.ts`。
- 瀏覽器端的時間固定在 2026-11-10 10:00（台北）。
- 截圖前等字型載入完成，並關閉動畫與游標。
- 伺服器端產生的合約 ID 與時間戳每次不同。截圖前把這些文字換成固定樣本（`normalizeVolatileText`）。
- 截圖時隱藏 Next 的開發工具浮動按鈕（`e2e/visual/screenshot.css`）。
- 基準圖在 macOS 上產生。換作業系統或字型後，需要重建基準。

### 寫新測試的規則

- 只用角色、文字與 label 找元素。不用 class 名稱或 DOM 結構。UI 重構會大改 DOM。
- 測試資料在測試內建立（`e2e/helpers/api.ts`），名稱帶隨機尾碼。測試不得依賴執行順序。
- 物件通過平台的文件核對後才能建立合約與送簽（MIL-205）。要建合約的測試用 `seedVerifiedProperty`，它走同意告知、上傳謄本、營運者判定。單元與 route 測試用 `src/lib/ownership/test-kit.ts` 的 `createVerifiedProperty`。測「未通過」時才用 `seedProperty` 或 `createPropertyAt`。
- dev server 剛編譯完時，頁面可能還沒 hydrate。第一下點擊用 `clickUntil`（`e2e/helpers/ui.ts`）重試，不用固定等待。
- antd Select 的選項用 `chooseOption`。下拉是虛擬清單，`role=option` 的節點是隱藏的。
- 恢復後，重構票改了畫面文字或版面時，同一張票必須更新對應的流程測試。暫停期間改為更新對應的元件或頁面單元測試。

### 現況基準（baseline）

`docs/ui/baseline/` 是 UI 重構前的基準：每頁截圖、6 項評分、impeccable audit、靜態統計，以及積欠票的畫面驗收（MIL-170）。階段驗收時重跑，與這份基準比較。

1. 跑量測與截圖，約 8 分鐘：

```bash
HEAVY_COST=9 scripts/heavy.sh e2e-baseline scripts/e2e/run-e2e.sh baseline
```

2. 重跑靜態統計、評分與報告：

```bash
node e2e/baseline/static-stats.mjs && node e2e/baseline/score.mjs && node e2e/baseline/build-report.mjs
```

- 腳本在 `e2e/baseline/`。它沒有斷言，不在 `npm run e2e` 與 `npm run e2e:visual` 裡。
- 外殼替 dev server 設 `PLATFORM_OPERATOR_EMAILS`，所以測試能登入平台營運者。`baseline`、`flows` 與 `visual` 都會設。
- 測試自己啟動 Chromium 並開 CDP port 9333，給 `impeccable detect --cdp` 掃渲染後的頁面。
- 重跑後要看新截圖，更新 `e2e/baseline/score.mjs` 裡手填的「一致」「狀態」「回饋」。
- 只重跑資料準備與驗收，加參數 `--grep "準備資料|前置|驗收|承租人端截圖"`。

### 量記憶體

```bash
HEAVY_COST=9 scripts/heavy.sh measure-e2e scripts/measure/measure-e2e.sh flows
```

它每秒取一次整棵行程樹的 RSS 總和，結束時印出尖峰與耗時。

## 真實 PostgreSQL 測試

`*.pg.test.ts` 在沒有 `TEST_DATABASE_URL` 時會靜默跳過，結果仍是綠燈。實作子對話預設不啟動 Docker，不跑這些測試。新增的 `*.pg.test.ts` 列在回報裡，由驗證者執行。派工單明說這張票得用真實 PostgreSQL 時，才啟動派工單指定的容器。

### 本機一條指令

前提是本機有 Docker。在 worktree 根目錄執行：

```bash
npm run test:pg
```

- 它使用容器 `rentpoc-pg-test`（PostgreSQL 18，port 54399）。容器不存在就啟動，已存在就重用。跑所有 `*.pg.test.ts`。
- 容器的移除由「還有沒有別的執行在用」決定，不看是誰啟動的（#1191）：每次執行開始時在 `~/.local/state/rent-poc/pg-test/`（所有 worktree 共用，環境變數 `PG_TEST_STATE_DIR` 可改）登記自己，結束時取消登記。取消後沒有別的執行在用，才刪除容器。
  - 兩個 worktree 同時執行會共用同一個容器：先跑完的不刪除，最後跑完的刪除。
  - 這次修改之前留下的同名容器，也在下一次沒設 `PG_TEST_KEEP=1` 的執行結束時移除。
  - 登記以行程編號加啟動時間判斷還在不在。Ctrl-C 與 kill（TERM）會照常取消登記並刪除容器。`kill -9` 與當機來不及清理：容器會留下，已死的登記會在下一次執行清掉，容器在下一次沒設 `PG_TEST_KEEP=1` 的執行結束時移除；不會因此誤刪還有別的執行在用的容器。
- 移除容器一律帶 `-v`，匿名儲存區（postgres 映像的資料目錄）一起清，不然每跑一次多留一個，累積在磁碟上（#1308）。`-v` 不動有名稱的儲存區。補資料演練（`scripts/demo-backfill/rehearse-local.sh`）、重建演練（`scripts/demo-reset/rehearse-local.sh`）與映像冒煙測試（`deploy/smoke-test.sh`）的結束清理與中途失敗的清理也一樣。兩支演練先 `docker create`、成功後才記為自己的，再 `docker start`：撞名時不動對方的容器，啟動失敗時仍清掉自己建的。
- 它不碰 `rentpoc-pg-verify`（port 54329），那是驗證者共用的。
- 它用 `scripts/ci/check-pg-tests-ran.mjs` 確認每個 pg 測試檔都有執行，沒有被跳過，通過數量不低於 100。
- 它經過 `scripts/heavy.sh` 排程，成本 4 GB。整組約 15 秒。
- 已設定 `TEST_DATABASE_URL` 時，它直接用該資料庫，不啟動容器。
- 設定 `PG_TEST_KEEP=1` 時，它跑完保留容器，並印出容器名稱與移除指令（`docker rm -f -v rentpoc-pg-test`）。下一次沒設 `PG_TEST_KEEP=1` 的執行結束時會移除它。
- 派工不得使用 `PG_TEST_KEEP=1`，除非派工指令寫明由誰在什麼時候移除容器（2026-12-20 的容器因此多跑 27 小時，#1191）。
- 它拒絕使用 `rentpoc-pg-verify` 當容器名稱（結束碼 2），也不碰以 `TEST_DATABASE_URL` 指定的資料庫。
- 找不到可用的 Docker 時，它回傳 69，並說明原因。

CI 的 `test (N/12)` 工作把同一組測試分成 12 片跑，每一片連自己的 PostgreSQL。`check` 工作合併 12 份報告，並用同一個檢查腳本。變數沒設、某個 pg 測試檔沒有執行或有測試被跳過、報告少於 12 份時，`check` 失敗。

`check` 要多久看 `docs/deployment.md` 的「測試分片」。`gh pr checks <編號> --watch` 的執行方式照「久的命令與背景行程」一節，不設 10 分鐘以內的上限。工作名稱固定：`check` 是彙整工作，要等的是它。分片與加片數的做法見 `docs/deployment.md` 的「測試分片」。

### 只跑一個檔案

```bash
docker run --name rentpoc-pg-verify -d -p 54329:5432 -e POSTGRES_PASSWORD=pw postgres:18
```

```bash
TEST_DATABASE_URL=postgres://postgres:pw@localhost:54329/postgres npm test -- <路徑>
```

```bash
docker stop rentpoc-pg-verify
```

### 系統目錄檢查與滲透測試

組織隔離由三組檢查把關（MIL-89，ADR-0012 決議 6）。它們自己從系統目錄找出所有表、view 與定義者函式，不靠手寫的表名清單。

| 檢查 | 檔案 | 跑在 |
|---|---|---|
| 系統目錄檢查 | `src/lib/pg/rls-catalog-kit.ts`（查詢）、`rls-catalog-suite.ts`（測試本體） | PGlite（`rls-catalog.test.ts`）與真實 PostgreSQL（`rls-catalog.pg.test.ts`） |
| 跨組織滲透探測 | `src/lib/pg/rls-penetration-suite.ts` | PGlite（`rls-penetration.test.ts`）與真實 PostgreSQL（`rls-penetration.pg.test.ts`） |
| 案件成員入口的滲透 | `src/lib/case-store/member-tx.pg.test.ts` | 真實 PostgreSQL |

系統目錄檢查涵蓋的項目：

1. 每張表都登記在所屬 schema 的清單。不認得的 schema 有表就失敗。
2. `org` 的每張表：`org_id` 不為空、`ENABLE` 與 `FORCE` RLS、至少一條政策。
3. `audit` 的每張表：歸 `audit_owner`、`FORCE` RLS、`app_rw` 的權限與登記一致。
4. `app_owner`、`app_rw`、`audit_owner`、`vault_owner` 不是 superuser，沒有 `BYPASSRLS`。`app_rw` 不擁有任何物件。
5. 所有 view 設 `security_invoker = true`，`app_rw` 對 view 只有 `SELECT`，不用 materialized view。
6. 參照 `org` 表的外鍵都含成對的 `org_id`。
7. `org` 表的唯一鍵都含 `org_id`，主鍵是 `(id)` 或含 `org_id`。
8. 所有定義者函式固定 `search_path`，PUBLIC 不能執行，擁有者不繞過 RLS。

## Docker 規則（#1006）

2026-12-23，#1327 的工人用 `osascript -e 'quit app "Docker"'` 結束 Docker Desktop，虛擬機被當成意外停止，畫面跳出錯誤視窗。規則如下：

1. 不得結束、重新啟動或重設 Docker Desktop。用完只移除自己建立的容器與它的儲存區。沒有容器在跑時，Docker 會自己進入省電模式。
2. Docker 同時只給一條線用。開始前先用 `docker ps` 確認沒有別人的演練或測試在跑；有的話改用 CI，或等它結束。
3. 能在 CI 跑的測試一律送 CI。本機只跑 CI 沒有的演練（例如補資料演練）。
4. 派工單沒有寫要用 Docker 時，工人不得開啟它。

## 開發階段的資料

開發階段的舊資料得依狀況清除或調整，不必寫資料轉移（#617 的定案）。決策紀錄或票對某一批資料另有規定時，照那一條。例如 ADR-0092 決議 9 規定設備搬成動產時不得遺失資料。

## 前端畫面

動到畫面（`.tsx`、`.css`、`.module.css`）的票必須遵守 `docs/agents/frontend-guidance.md`（MIL-229）。

1. Skill 清單裡有 `modern-web-guidance:modern-web-guidance` 時，實作畫面前先載入它查對應的指南。沒有時讀 `docs/agents/frontend-guidance.md`。
2. 清單與 `DESIGN.md` 或 `impeccable` 衝突時，以 `DESIGN.md` 為準，並在回報寫明。
3. 瀏覽器支援的目標是 Baseline Widely available。較新的功能必須有後備。
4. 「必須」與「不得」的條目不符合時，PR 的自動審查會列為退回項（見 `docs/agents/pr-review.md`）。
5. 驗證畫面用元件與頁面的單元測試、型別檢查與 lint。不跑 E2E（2026-11-28 起暫停）。回報寫明每個畫面對應的元件與測試檔。

## commit 前

1. 執行 `git status --short --ignored src db scripts docs`。
2. 看到 `!!` 開頭的檔案時，確認測試沒有依賴它們。被 `.gitignore` 排除的檔案不會進版控，測試在別處會失敗（例如 `*.pem`）。
3. 小步 commit。每完成一個階段就 commit，不留未提交的檔案。

## 回報前

1. 執行 `git fetch origin && git merge origin/<主幹分支>`。
2. 在前景執行 `npm run verify`（Bash 的 `timeout` 設 `600000`；內容與範圍見「本機驗證」一節）。它跑的每一項都必須通過。
3. PR 本文必須有「驗收條件對照」一節：把票上的驗收條件逐條列出，每條寫做到了沒有與對應的檔或測試。CI 的自動審查靠這一節對照 Spec（MIL-215，見 `docs/agents/pr-review.md`）。
4. 單一步驟卡住超過 10 分鐘時，放棄那一步並寫進回報。

## 新增東西時的登記位置

這裡只放指標。步驟寫在各彙總檔的檔頭，以檔頭為準。

登記檔已拆成每個模組一個檔。新增自己模組的檔，再在彙總檔加一行 import 與一行清單。既有模組的內容改自己模組的檔，不用動彙總檔。

- 新的 org 表或 registry 表：新增 `src/lib/pg/rls-cases/<模組>.ts`，在彙總檔 `src/lib/pg/rls-cases.ts` 登記。缺登記時 `rls-penetration.test.ts` 與 `rls-catalog.test.ts` 會失敗。
- 新的 `control` 表：在自己模組檔的 `controlTables` 登記，寫明理由與 `app_rw` 的直接 DML 權限。新的 `audit` 表用 `auditTables`，新的 `registry` 或 `vault` 表用 `definerOnlyTables`。
- 新的 schema：先在 `src/lib/pg/rls-catalog-kit.ts` 的 `SCHEMA_REGISTRIES` 加一列。沒有加時，有表就失敗。
- 新的 view：必須用 `WITH (security_invoker = true)`，並只 `GRANT SELECT` 給 `app_rw`。`org` schema 有預設權限會自動給 `app_rw` 四種 DML，所以建 view 後要 `REVOKE INSERT, UPDATE, DELETE`。
- 新的定義者函式（`SECURITY DEFINER`）：必須固定 `search_path`，`pg_temp` 必須明寫在最後，並 `REVOKE EXECUTE ... FROM PUBLIC`。只授予需要的角色。不寫 `pg_catalog` 時，PostgreSQL 隱含把它排在最前面，所以 `SET search_path = registry, pg_temp` 是安全的。不得把 `pg_temp` 寫在其他 schema 之後。
- 測試要建 Pool、關 Pool 或刪除暫時的資料庫時，必須用 `src/lib/pg/pg-database-kit.ts` 的 `createTestPool`、`closeTestPool`、`dropTestDatabase`。自己寫 `pool.end()` 後立刻 `DROP DATABASE ... WITH (FORCE)`，CI 的 `check` 會偶發 57P01（MIL-218）。`pg-test-teardown.guard.test.ts` 會擋下 `pg-database-kit.ts` 以外的 `DROP DATABASE` 與測試檔的 `new Pool(`。
- 新的外鍵參照 `org` 表：用 `(org_id, x_id)` 複合外鍵。
- 新的 `org` 表唯一鍵：必須含 `org_id`。需要跨組織唯一時（只有 registry 與主要出租權源），把索引登記在 `rls-cases.ts` 的 `CROSS_ORG_UNIQUE_KEY_EXCEPTIONS`，並寫一句理由。
- 新的動作：新增 `src/lib/access/actions/<模組>.ts`，在彙總檔 `src/lib/access/actions.ts` 登記，再在 `decide-access.test.ts` 加預期列。細節見 `src/lib/access/README.md`。
- 新的選單項目：新增 `src/lib/nav/<模組>.ts`，在彙總檔 `src/lib/nav.ts` 登記。新的 key 要在 `src/components/AppShell.tsx` 的 `NAV_ICONS` 補 icon。
- 新的後台頁面：在 `src/lib/ui-structure/route-registry.mjs` 登記版型，並在 `src/lib/ui-structure/page-subjects.mjs` 登記主角（這一頁在看或在處理的東西）。同一個主角已有同一種頁面（列表、詳情、建立）時沿用，不得新增。例外的規則見 `page-subjects.mjs` 的註解。缺登記或有第二頁時 `page-subjects.guard.test.ts`（G7）失敗。
- 新的 route：在 `inOrgTx` 開頭呼叫 `authorize()`。見 `src/lib/authorize/README.md`。
- 被拒絕的請求不得留下寫入（#1720）。規則的正本在 `src/lib/pg/with-tx.ts` 與 `src/lib/pg/tx-refusal.ts` 的檔頭：
  - 交易的 callback 回傳狀態碼 400 以上的回應時，交易自動回滾。不必為了回滾改成丟例外。
  - callback 回傳的不是回應（`{ ok: false }` 這類結果，由呼叫端在交易外轉成 4xx）時，用 `withTxCommitIf` 說明哪些結果才提交。
  - 一個請求開好幾個交易時，不能復原的寫入必須放在會失敗的步驟（外部呼叫、後面的檢查）成功之後，最好和它的結果在同一個交易。
  - 確實必須留下的寫入（例如驗證碼的錯誤次數、被擋下的稽核事件）用 `keepWrites` 或 `keepTxWrites` 標記並寫明理由，再到 `src/lib/pg/kept-writes.guard.test.ts` 登記。沒登記時那個測試失敗。
  - 自動檢查：route 測試裡，回應 400 以上卻有交易提交了寫入時，測試失敗並列出寫了哪些表（`src/lib/pg/half-write-test-kit.ts`）。route 的處理函式必須照 `export async function POST(` 的寫法匯出，檢查才包得到；別的寫法會讓 `scripts/ci/route-audit-plugin.test.mjs` 失敗。
- 案件走進去必須出得來（#1720）。三支出口守門把案件狀態和子流程的狀態相乘，每一格直接做出來，再只用真的 route 走到終態：`src/app/api/cases/case-exits-signing.guard.route.test.ts`（草稿、簽署中）、`case-exits.guard.route.test.ts`（生效後的租賃類）、`case-exits-entrustment.guard.route.test.ts`（委託管理與委託租賃）。
  - 新增案件狀態、規則分類、契約書狀態、附件二狀態、申請狀態、退租點交狀態或點交證明狀態時，格子自動變多；新的格子走不到終態，測試就失敗並列出每個操作被擋的狀態碼與代碼。
  - 「走得到」是走到已結案、已放棄、已終止或已到期。只讓狀態改變不算，兩格互跳不算。走法在 `src/lib/cases/exit-walk-test-kit.ts`。
  - 新增使用者能做的操作（新的 route）時，把它加進對應那一支的操作表。放棄原本流程、改走收尾的操作（終止委託、撤回送簽）標成最後手段。
  - 確定是死路又不能在同一張票修時，登記進那一支的 `KNOWN_DEAD_ENDS`，每一筆必須有議題編號。修好之後登記還在會讓測試失敗。
  - 結論的分布（業者自己走得完、在等誰、靠哪個最後手段）用 inline snapshot 固定：分布變了要看過再更新，不得直接 `-u`。
- 半套寫入的檢查也看兩種不是 4xx 回應的情況：route 丟例外之前已有交易提交寫入；route 回 400 以上之後才有交易提交寫入（沒有等完成的背景寫入，在測試換資料庫或收尾時報出）。
- 案件範圍的寫入：案件成員用 `withCaseMemberTx`，接手的組織用 `withCaseHandlerTx`（ADR-0122）。見 `src/lib/cases/README.md`。
- 新的 migration：用派工單指定的編號區段，照下面的編號規則，不改已存在的 migration 檔，只往後加。例外：#855 重建期間，得直接修改基準檔，直到示範站重建（#860）為止（ADR-0111 決議 6）。
- migration 的編號規則（ADR-0111 之後）：
  - `0001` 到 `0199` 只給基準檔（目前用到 `0130`）。新檔不得用這一段。
  - `0200` 到 `0299` 不再領號。重整前的舊檔用過這一段。`0279`（刊登照片）在重整前已經指定給還沒併入的分支，只有那條線得用。
  - 新檔從 `0300` 起。一條線領一段 10 個連續號碼，第一條線是 `0300` 到 `0309`，下一條線是 `0310` 到 `0319`，依此類推。
  - 由主控領號，寫進派工單的「migration 編號區段」。領號前必須查兩處已用到的最大號碼：`git fetch origin && git ls-tree --name-only origin/dev db/migrations/`，與還開著的 PR 和進行中派工單的區段。新的區段從下一個沒人領的整十號開始。
  - 工人只用自己區段的號碼，從小到大用，不補用別條線的空號。一段不夠時回報主控再領一段。
  - 一條線的 migration 依賴另一條線的表時，自己的號碼必須比較大，而且那條線先併入。空資料庫依檔名順序執行，號碼較小會先跑而失敗。
- 改基準檔時要知道改了什麼：`npm run db:catalog -- compare` 列出系統目錄與 ADR-0111 第一步之前的差異，用法在 `scripts/db/catalog.mjs` 的檔頭。
- 基準併入 `dev` 之前，`dev` 可能再多出 migration。併入最新的 `dev` 後執行 `npm run db:catalog -- refresh --ref origin/dev`：它列出新增的檔、重產舊快照並比對。把新增的內容寫進領域檔、刪掉原檔，再執行到以碼 0 結束。
- migration 的 `RAISE NOTICE` 與 `RAISE WARNING`：這個 repo 是公開的，GitHub Actions 的部署紀錄也是公開的。`npm run db:migrate` 把這兩個等級印到標準輸出，格式是 `[檔名] NOTICE: 文字`（MIL-234）。因此 `NOTICE` 只得印筆數與類別。不得印 ID、姓名、建號、地址或任何個資。要查是哪幾筆資料，由有權限的人連進資料庫自己查。
