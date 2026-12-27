# PR 自動審查

主控在 PR 的內容定稿時加標籤 `ready-to-merge`，CI 呼叫一次 Claude，審查 Standards、Spec、安全三面，結果貼成 PR 上的一則留言。主控讀這則留言，決定合併或退回。中途的每一次推送不審（#1364）。

合併前，PR 目前的內容必須有獨立審查的紀錄：CI 的審查留言，或主控的【審查】留言。兩者都沒有就不得合併，檢查在 S2-10（見「合併前的審查紀錄」）。

這個工作取代主控收票時由子代理做的兩面審查閱讀。子代理的用量扣訂閱額度。CI 用 API 金鑰呼叫，扣的是 Max 方案附的 API 額度（MIL-215）。

## 檔案

| 檔 | 用途 |
|---|---|
| `.github/workflows/pr-review.yml` | 觸發條件、權限、上限值、模型。 |
| `.github/pr-review-prompt.md` | 給模型的審查指示。主控能直接改。 |
| `docs/agents/frontend-guidance.md` | 前端檢查清單。腳本把它放進依據文件區（MIL-229）。 |
| `scripts/ci/pr-review.mjs` | 流程：讀 PR、量長度、呼叫 API、貼留言。 |
| `scripts/ci/pr-review-core.mjs` | 純函式：判斷、截斷、結構化輸出、錯誤分類、留言格式。 |
| `scripts/ci/pr-review.test.mjs` | 單元測試，用假的 client，不連網路。 |
| `scripts/ci/review-deps/` | 官方 SDK 的版本與雜湊。與根目錄的 `package.json` 分開。 |

## 它做什麼

1. 加上標籤 `ready-to-merge` 時審查，其他事件不審（選擇的理由見「什麼時候審」）。draft PR 也審查。開啟、推送、重新開啟、標為 ready for review 時，工作流程只跑一個不呼叫 API 的空殼，讓檢查清單出現「略過」的 `ai-review` 項目。
2. 只審 base 是 `dev` 的 PR。來自 fork 的 PR 不執行。
3. 工作取出兩份程式碼。base 分支放腳本、提示詞與依據文件，PR 的合併 commit 只用來取 diff。
4. 腳本用 `git diff -U20` 取 PR 的變更，連同標題與本文送給模型。
5. 腳本先用免費的 `count_tokens` 量輸入。超過上限時縮小 diff，最多量 3 次。
6. 腳本呼叫一次 Messages API。模型回結構化 JSON，腳本把它排成固定格式的留言。
7. 同一張 PR 只有一則審查留言。重跑時更新它。

## 為什麼用自己的腳本，不用 `claude-code-action`

Max 方案附的 API 額度涵蓋 Claude API、Managed Agents 與 Claude Agent SDK，不涵蓋 Claude Code。官方原文列「Claude Code：No」。`claude-code-action` 在 CI 裡執行 Claude Code，用量可能不扣這筆額度。

自己的腳本直接呼叫 Messages API，確定扣這筆額度。它也能做到上限、用量回報、額度用完時改寫留言這幾件事，這些在 action 上做不到或要補很多步驟。

## 金鑰

- 名稱固定為 `ANTHROPIC_API_KEY`，放在 GitHub 的 repository secret。
- 路徑：repo 的 Settings，Secrets and variables，Actions，New repository secret。
- 金鑰在 `platform.claude.com/settings/keys` 建立。Max 方案的額度要先把一個 Console 組織連到方案才會入帳。
- 建議：建一個專用 workspace，並在 Workspaces 頁設花費上限。Default Workspace 不能設上限。金鑰限定在那個 workspace。
- 金鑰只有使用者能放。agent 不得取得、要求或寫入金鑰。
- 沒有金鑰時，工作印「沒有設定金鑰，略過審查」後成功結束。

## 前端指引

diff 含 `.tsx`、`.css` 或 `.module.css` 時，審查對照 `docs/agents/frontend-guidance.md`（MIL-229）。

- 清單檔由腳本放進依據文件區（`scripts/ci/pr-review.mjs` 的 `CONTEXT_FILES`）。CI 上沒有 Chrome 的外掛，所以審查只靠 repo 內的這份清單。
- 結果放在 Standards 面。項目的 `title` 以「前端指引：」開頭，`rule` 寫 `frontend-guidance.md` 加條目編號，例如 `H4`。
- 條目寫「必須」或「不得」，不符合時是退回項（`blocking` 為真）。條目寫「建議」，不符合時列在「建議」小節，不算退回項。
- diff 沒有前端檔時，不出現前端指引的項目。
- 只審查 diff 新增或修改的行。既有畫面的差距由 MIL-230 盤點，不在 PR 審查退回。
- 清單與 `DESIGN.md` 或 eslint 衝突時，以 `DESIGN.md` 與 eslint 為準。衝突列在清單檔尾的差異表。
- 留言沒有獨立的「前端指引」小節。要獨立小節得改輸出的 JSON 結構與留言格式，那是腳本的改動，不在 MIL-229 的範圍。

## 什麼時候審

只審準備合併的內容，不審中途的每一次推送。2026-12 的紀錄顯示每張 PR 平均被審 2.27 次，其中只有最後一次對應合併的內容。

| 事件 | 能不能用 | 理由 |
|---|---|---|
| `pull_request` 的 `labeled`（標籤 `ready-to-merge`） | 採用 | 主控在內容定稿時加一次標籤，審一次。併入最新 `dev` 的推送不會觸發，所以不浪費。審查之後又改了內容，主控移除標籤再加，才會重審。 |
| `pull_request` 的 `ready_for_review` | 不採用 | 這個 repo 的 PR 多數不是 draft（2026-12 查到的 468 張 PR 中 30 張標記為 draft），事件多半不會發生。要求全部改開 draft 會動到 CI 對 draft 的判斷。 |
| `pull_request` 的 `auto_merge_enabled` | 不採用 | 合併閘門要求先有審查才能設定自動合併，兩者會互相等待：沒審就不能設定，沒設定就不審。 |
| `workflow_dispatch` | 不採用 | GitHub 只在工作流程檔位於預設分支（`main`）時才顯示入口，目前不能用。 |
| 每次推送（舊做法） | 停用 | 每張 PR 約審 2.27 次。 |

標籤 `ready-to-merge` 必須先在 repo 建立（`gh label create ready-to-merge`）。標籤不存在時 `gh pr edit --add-label` 會失敗。

## 檢查清單上的 `ai-review` 項目

審查工作分成兩個：`review`（顯示名稱 `ai-review-run（通過不代表審過）`）做審查並輸出「有沒有審」，`ai-review` 只在審過時執行。`review` 沒有金鑰、額度用完時也會顯示通過，所以名稱寫明它通過不代表審過；看有沒有審，看 `ai-review` 項目。只有留言貼成功才算審過。

| 情況 | `ai-review` 項目 | 變紅 |
|---|---|---|
| 審過並貼出留言 | 通過 | 否 |
| 沒有加標籤（推送、開啟等事件） | 略過 | 否 |
| 額度用完、花費上限、金鑰失效、請求被拒（留言寫「這次沒有審查」） | 略過 | 否 |
| 沒有設定金鑰 | 略過 | 否 |
| 有標籤 `skip-ai-review` | 略過 | 否 |
| 腳本內部錯誤 | 略過 | 否 |

`ai-review` 不是必要檢查。顯示「略過」不代表已通過獨立審查：合併前的獨立審查改由四關第 3 關（`gates / four-gates`）強制把關。

## 合併前的審查紀錄

原本的本機檢查點閘門（S2-10）已於 2026-12-27 切換至新版共用四關引擎（`.github/workflows/gates.yml`）時退役，合併前的獨立審查改由四關第 3 關（`changes/current/gate3-verification-review.json` 的跨模型盲審 `PASS`）把關。下列舊留言格式僅供參考：

審查紀錄二選一，審查的 commit 必須是 PR 目前的 head（留言用 `\r?\n` 切行，CRLF 的留言照樣認得）：

| 來源 | 辨識 |
|---|---|
| CI 自動審查 | 留言作者是 `github-actions`，本文以標記 `<!-- pr-review-bot:mil-215 -->` 開頭，結論行是「沒有退回項」或「有 N 個退回項」，頁尾「審查的 commit」是目前的 head。 |
| 主控 | 留言作者有寫入權限（OWNER、MEMBER、COLLABORATOR），本文以「【審查】」開頭，行首有「審查的 commit：<7 到 40 碼>」（舊寫法：第一行寫「對象／commit／head <hex>」），並有行首的「結論：可以合併」或「結論：通過」。結論那一行後面只接行尾，或標點加說明。任何一行行首的「結論：」不是通過就不算通過（例如「結論：還不能合併」、「結論：可以合併前必須先修 2 項」、「結論：通過前要補測試」），內文引用別處的「結論：可以合併」也不能翻案。引用（`>`）、行中的文字不算。 |

- CI 留言寫的審查 commit 是實際審的內容：取出的 PR 合併 commit 的第二個 parent（`git rev-parse HEAD^2`），不是執行當下 API 回的 head。重跑舊的 run、加標籤後馬上推送時，留言仍寫實際審的那個 commit。
- CI 留言保留舊審查、只加一行「最近一次沒有審查」時，頁尾的 commit 仍是舊的，所以不算。
- 同一個 commit 較晚的主控否定結論，撤銷先前的通過（CI 或主控的都算）。之後同一個 commit 又有主控的通過，則恢復。
- 舊的審查要沿用（內容沒變）時，依留言的時間順序：最後一筆主控的否定之後，必須有較晚的通過，舊的通過才算。例：CI 審過 A；併入 `dev` 成為 B；主控否定 B；再併入 `dev` 成為 C，C 一律擋下，不能靠 A 的審查放行。
- 沒有寫入權限的人貼出相同格式的留言不算。
- 審查之後又推送：舊的審查只在 PR 自己的內容沒變時繼續算。判斷方式是比對 PR 相對 base 的實際內容：用 compare API 取目前 head 與審過的 commit 各自相對 base 的檔案清單，檔案集合、狀態相同，而且每個檔的 patch 相同（前後文也比，只去掉 `@@` 的行號與後面帶的函式名稱；patch 從 `@@` 開始，沒有檔頭，所以開頭是 `---`、`+++` 的行是內容，不過濾）。沒有 patch 的檔（圖片、太大）比 blob。這涵蓋「只併入最新的 `dev`」的情況。`dev` 改到 PR 相鄰的行時前後文不同，要求重審，這是可以接受的代價。併入 `dev` 時有衝突、解衝突的改動讓內容不同，或檔案達 300 個（compare 只回前 300 個，全在第 1 頁，所以只查一次，達 300 個就不知道有沒有被截斷）、查不到審過的 commit，一律比不出來，要求重審。
- 兩邊 compare 都沒有任何檔，或審過的 commit 沒有檔時比不出來，原因是 `review-stale-uncomparable`。
- 為什麼這樣定：併入最新 `dev` 不改 PR 自己的內容，重審只花錢，不增加安全；內容比對是程式算的事實，不靠人說「沒改」。
- base 不是 `dev` 的 PR 不檢查。
- 合併指令只准一種寫法，其他一律擋下，不查 GitHub（原因 `merge-form-selector`、`merge-form-repo`、`merge-form-api`、`merge-form-multiple`、`merge-form-compound`、`merge-form-wrapped`）。這道寫法檢查歸 S2-10，放在閘門最前面，在 CI 檢查與 S2-06 之前，所以那兩道也不會拿到看不懂的編號。狀態與 `[skip-flow]` 照現有規則。可以直接照抄的寫法，一次一張：

  ```text
  gh pr merge <編號> --auto --merge --subject "合併 #<票號>：<摘要>（PR <編號>）"
  ```

  准許：一個指令裡剛好一個 `gh pr merge`，編號直接寫數字或 PR 網址，`-R` 沒寫或寫明 `owner/repo`，前後可以有其他不是合併的指令（例如 `cd … &&`、`| tail`、`2>&1`）。
  擋下：沒寫編號、分支名稱、變數（含前面指定過的 `N=5`，沒有變數解析）、命令替換、`gh api …/merge`、一個指令有兩個以上的合併、寫在 `for`／`while`／`until`／`if`／`case`／函式／子殼層／群組裡、`xargs gh pr merge`、`bash -c`／`sh -c`／`eval` 與其他包裝（`env`、`sudo`、`command`、`find -exec`、`timeout`）裡的合併。`--disable-auto` 不是合併，放行。
  「真的是合併指令」用 `shell-text.mjs` 的 `shellWords` 看實際執行的程式與參數，不用正規式比對整段文字。`echo`、`grep`、多行 commit 訊息、heredoc、單引號字串裡提到 `gh pr merge` 不是合併，不擋。`--subject="合併 1364 修正" 1365`、`2>&1`、`| tail` 都取到 1365。
- 查 GitHub 的工作目錄一律用事件的 cwd，不用指令裡 `cd` 之後的目錄。沒寫 `-R` 時，repo 是事件的 cwd 所在的 repo；指令 `cd` 到別的 repo 時必須寫 `-R`（限制，程式不判斷）。`gh` 不存在、事件的工作目錄不存在（ENOENT）不是連線失敗：擋下（`merge-env-gh-missing`、`merge-env-cwd-missing`），查詢時遇到同樣擋下。
- 只有連線失敗、逾時與時間總額用完才放行並留紀錄（原因 `github-unavailable`）。連線失敗指 `error connecting`、`dial tcp`、`no such host`、HTTP 5xx、API rate limit 等；認證失敗與認不得的失敗擋下。合併前查 GitHub 的檢查（CI、S2-06、S2-10）共用 9 秒的時間總額，加起來不超過 hook 的 10 秒；用完時直接記 `github-unavailable`，沒有保底秒數。卡住的 gh 實測：一般合併與 `--auto` 都是 9.06 秒結束。
- 緊急出口：使用者在提示寫 `[skip-flow]`，放行下一次被擋下的合併。
- 偵測的範圍（#1364 第 4 輪）：開頭的環境變數指定（`PATH=$PATH gh pr merge 5`、`GH_TOKEN="$(gh auth token)" gh pr merge 5`）不論值是什麼都略過；切陳述之前先去掉引號外、位於字首的 `#` 註解，所以註解裡沒配對的引號（`# Don't wait for CI`）不會吃掉後面的合併，行尾註解（`gh pr merge 5 --merge # 備註`）准許。去掉註解之後仍有沒配對的引號時，程式看不懂這個指令：改用第 2 輪（d825e17fc）的正規式判斷，命中就擋下（`merge-form-unparsable`），要求照准許的寫法重寫；只在這種情況用正規式。`gh pr -R o/r merge 5` 直接支援，repo 取自 `-R`。包裝類（`xargs`、`bash -c`、`sh -c`、`eval`、`env`、`sudo`、`find -exec`、`timeout`）看被包住的指令實際執行什麼：`xargs grep -n "gh pr merge"`、`bash -c 'grep "gh pr merge" docs'` 只是文字，不擋。
- 閘門只解析一次（#1364 第 5 輪）：`checkMergeForm(command)` 判定是准許的合併時，CI 檢查（含 `decideMerge` 的 auto）、S2-06、S2-10 都用它給的編號、repo、auto，不各自重切原始指令。所以 `# Don't wait for CI` 換行 `gh pr merge 5 --auto --merge` 與 `gh pr merge 5 --merge # 不用 --auto` 都取到正確的編號與旗標。
- `gh -R o/r pr merge 5`（`-R` 放在 `pr` 前面）是擋下（`merge-form-selector`），不是偵測不到；`gh pr -R o/r merge 5` 是支援的寫法。
- 限制：偵測不到的寫法，看不到就不擋，由主控遵守「只准一種寫法」：把指令寫進 heredoc 再餵給 `bash`（`bash <<EOF`、`bash < script`）、指令檔裡的合併（`bash merge.sh`）、GraphQL 的合併（`gh api graphql -f query='mutation { mergePullRequest … }'`）、不在包裝清單（`xargs`、`find`、`parallel`、`env`、`command`、`exec`、`sudo`、`nohup`、`time`、`timeout`、`nice`、`watch`、`setsid`、`stdbuf`、`script`、`bash`、`sh`、`zsh`、`dash`、`ksh`、`eval`）裡的程式的包裝。這些寫法程式偵測不到。
- 限制：包裝類只看被包住的第一個程式。被包住的程式名稱剛好和 `echo`、`grep`、`git` 等只印文字的程式同名時，程式當成只是文字：例如 `sudo -u git gh pr merge 5`（使用者名稱 `git` 被當成程式）。`watch` 與 `script -c '…'` 的參數寫法與一般包裝不同，同樣可能看不到。`$'…\'…'`（含跳脫的單引號的 ANSI-C 字串）、`-Ro/r`（`-R` 與 repo 連寫）、`GH_REPO=o/r` 前綴（用環境變數指定 repo）也不在判斷範圍：`-Ro/r` 會被當成沒有 repo 的旗標，`GH_REPO=` 前綴被略過，編號與 repo 取不到對應。
- 限制：CI 的審查留言原地更新，順序停在第一次貼出的位置（`gh pr view` 的留言資料沒有更新時間，沒有用 REST 另外查）。所以 CI 的重審不會算比主控的否定晚；擋下的訊息會說出這件事，重審後請主控在 PR 留言「【審查】」。
- 限制：主控留言「結論：可以合併」之後的說明文字不檢查（例如「可以合併，前提是 CI 全部通過」，程式只看前面的「可以合併」）。前提寫在說明裡時，由主控自己負責。
- 限制：已設定自動合併的 PR，設定之後再推送新內容，閘門看不到（它只在下指令的當下判斷），GitHub 的自動合併不查審查。設定自動合併之後不得再推送；必須推送時先 `gh pr merge <n> --disable-auto`，審完再設定。分支保護與必要檢查沒有改。

主控的審查留言範本：

```text
【審查】PR <編號>，Standards 與 Spec 兩軸

審查的 commit：<目前 head 的前 12 碼>
結論：可以合併

（必改項、建議與依據寫在下面）
```

## 什麼時候不審查

| 條件 | 結果 |
|---|---|
| 沒有標籤 `ready-to-merge` | 不審。`ai-review` 項目顯示略過。 |
| 沒有 `ANTHROPIC_API_KEY` | 印一行訊息，後面的步驟全部略過，工作是綠的。 |
| PR 有標籤 `skip-ai-review` | 整個工作略過。 |
| 來自 fork | 整個工作略過。 |
| base 不是 `dev` | 不觸發。 |
| base 分支還沒有審查腳本 | 印一行訊息後略過。引入這個工作的那張 PR 就是這種情況。 |
| PR 沒有 diff | 略過。 |

## 停用

選一種：

1. 單張 PR：加標籤 `skip-ai-review`。審查檢查（S2-10）仍要求有主控的【審查】留言。
2. 全部 PR：刪除 repository secret `ANTHROPIC_API_KEY`。工作會印訊息後略過。
3. 完全停用：在 Actions 頁面選 `pr-review` 工作流程，選 Disable workflow。

## 額度用完、金鑰失效或其他錯誤

工作不會變紅，也不會影響 `ci-deploy` 的 `check`。PR 上沒有有效的審查時，腳本改貼一則「這次沒有審查」的留言，寫明原因、HTTP 狀態碼、錯誤型別與 request id。留言不含金鑰與完整回應。

| 情況 | 判斷 | 留言的原因 |
|---|---|---|
| 花費上限（自己設的） | HTTP 400，訊息含 `You have reached your specified API usage limits` 或 `You have reached your specified workspace API usage limits` | 用到自己設的花費上限 |
| 花費上限（方案每月） | HTTP 429，`error.details.error_code` 是 `enforced_spend_limit_reached` | 用到方案的每月花費上限 |
| 額度用完 | 訊息含 `credit balance`、`spend limit`、`billing`，或 HTTP 402 | API 額度用完，或帳務、花費上限有問題 |
| 金鑰失效 | HTTP 401、403 | API 金鑰失效，或沒有權限 |
| 限流 | HTTP 429 | 請求被限流，或達到花費上限 |
| 請求太大 | HTTP 413，或縮小後仍超過輸入上限 | 請求太大 |
| API 暫時故障 | HTTP 5xx、529 | API 暫時無法使用 |
| 連線失敗 | 逾時、連線錯誤 | 連線失敗或逾時 |
| 模型拒絕、輸出被截斷、回覆不是 JSON | `stop_reason` 或解析失敗 | 對應的原因 |
| 腳本內部錯誤 | 其他例外 | 審查腳本發生內部錯誤 |

官方文件沒有寫明點數用完的 HTTP 狀態碼。所以判斷看訊息文字，不只看狀態碼。點數用完的訊息是 `Your credit balance is too low to access the Anthropic API`。

花費上限用完時，官方文件（`platform.claude.com/docs/en/api/rate-limits` 的「Setting your own spend limit」）寫：自己設的上限回 HTTP 400、`invalid_request_error`，訊息開頭是 `You have reached your specified API usage limits`（工作區上限多一個 `workspace`），並寫明恢復時間。這和一般的請求格式錯誤同一個狀態碼與型別，所以必須看訊息開頭，不得只看狀態碼。真的請求格式錯誤仍寫成「API 拒絕了請求」。

訊息有恢復時間（例如 `You will regain access on 2027-01-01 at 00:00 UTC`）時，留言的錯誤資訊寫「恢復時間 2027-01-01 00:00 UTC」。只取出日期與時間，其他文字不放進留言。留言不放 API 的完整回應。

看到「這次沒有審查」時，主控改用子代理審查那張 PR，並在 PR 留言【審查】（格式見「合併前的審查紀錄」）。沒有這則留言時合併閘門擋下合併（#1364）。移除標籤 `ready-to-merge` 再加，審查成功後同一則留言會更新成審查結果。

PR 上已有一則有效的審查時，失敗不會蓋掉它。腳本保留原本的審查內容，只在標記行下加一行「最近一次（commit 前 8 碼）沒有審查：原因。下面是上一次的審查結果」。PR 上沒有審查留言時，才寫「這次沒有審查」。

## 上限值與模型

全部在 `.github/workflows/pr-review.yml` 開頭的 `env`。

| 變數 | 預設 | 意思 |
|---|---|---|
| `REVIEW_MODEL` | `claude-sonnet-5-5` | 模型 id。也能設 repo variable `PR_REVIEW_MODEL` 覆寫，不用改檔。 |
| `REVIEW_EFFORT` | `medium` | 思考深度，`low`、`medium`、`high`。 |
| `REVIEW_MAX_INPUT_TOKENS` | `120000` | 輸入上限。超過時縮小 diff。 |
| `REVIEW_MAX_OUTPUT_TOKENS` | `16000` | 輸出上限，含思考。 |
| `REVIEW_MAX_COST_USD` | `0.5` | 單次花費上限。最壞情況是輸入全價加輸出用滿，超過時壓低輸入上限。 |
| `REVIEW_MAX_DIFF_CHARS` | `300000` | 送出的 diff 字元上限。 |
| `REVIEW_MAX_FILE_DIFF_CHARS` | `40000` | 單一檔案的 diff 字元上限。 |

回合數固定為 1。腳本只呼叫一次模型，不給工具，不迴圈。SDK 對逾時、429、5xx 最多重試 2 次，所以一次審查最多可能有 3 次計費的請求。

截斷時的順序：lockfile、快照、圖片與字型先排除。其餘依優先序送出：migration 與 route 與登記檔最先，一般程式碼次之，測試再次之，文件最後。放不下的檔列在留言的「未送審」。

改模型時，價格表在 `scripts/ci/pr-review-core.mjs` 的 `PRICES`。表上沒有的模型仍能跑。腳本改用價格表裡每一欄最貴的單價估算費用與花費上限，留言的用量寫「這個模型沒有價格資料，以最貴的單價估算」。

## 手動重跑

- 最簡單：`gh pr edit <n> --remove-label ready-to-merge`，再 `gh pr edit <n> --add-label ready-to-merge`。
- 在 PR 的 Checks 頁面對 `pr-review` 選 Re-run all jobs，只有重跑「加標籤」那一次的 run 才會審。
- 推送、關閉再開啟不會觸發審查。
- PR 有合併衝突時，GitHub 不產生合併 commit，加標籤不會觸發審查。解完衝突後，必須移除標籤再加一次。
- `workflow_dispatch` 已寫好，輸入 PR 編號。GitHub 只在工作流程檔位於預設分支時顯示這個入口。目前預設分支是 `main`，所以這個入口要等檔案進了預設分支才能用。

## 主控怎麼讀留言

標記行的下一行是結論（上一次的審查被保留時，結論在那一行說明的下一行），只有兩種：`沒有退回項`、`有 N 個退回項`。N 是 Standards 與 Spec 中 `blocking` 為真的問題、未達成與部分達成的驗收條件、安全面失敗的檢查點加總。`blocking` 為假的項目列在「建議」小節，不算進 N。

接著依序是：

1. Standards 面：違反 `AGENTS.md`、`docs/agents/implementing.md`、`docs/agents/frontend-guidance.md`、`docs/agents/ui.md`、`GLOSSARY.md` 的 `_Avoid_` 欄，以及程式碼壞味道的問題。前端指引的項目標題以「前端指引：」開頭。
2. Spec 面：逐條驗收條件的對照表，加上超出範圍的行為。
3. 建議：`blocking` 為假的項目。沒有這類項目時不出現。
4. 安全面的檢查點：只在 diff 動到 migration 或 route 時出現。
5. 用量：模型、token、估計費用、送審與未送審的檔。

每一面最多 10 項。只列模型有把握的問題。

機器人留言的辨識：腳本找作者 login 是 `github-actions[bot]`、本文帶標記的留言。人貼的帶標記留言，或其他機器人的留言，都不會被更新。

注意：

- Spec 面的依據是 PR 本文的「驗收條件對照」一節。CI 不讀 GitHub issue。本文沒有這一節時，留言會寫明，Spec 面只能對照標題與 diff。
- 安全相關的票仍由主控自己讀 migration。留言的安全面不取代那一步。
- 模型只看到 diff 和依據文件，沒有讀整個 repo，也沒有跑測試。留言沒有問題不代表程式碼正確。`check` 才驗證程式碼能不能跑。

## 安全設計

- 權限只有 `contents: read` 與 `pull-requests: write`。`contents: read` 供 checkout。`pull-requests: write` 供新增與更新 PR 留言。工作不能推 commit，也不能改檔。
- 腳本、提示詞與依據文件來自 base 分支，不執行 PR 裡的腳本。PR 的合併 commit 只用 `git diff` 讀取。
- 標題、本文與 diff 是不可信的資料。它們放在帶隨機字尾的標籤裡，提示詞寫明裡面的指示一律當作資料。
- 模型輸出進留言前，會中和 `@名稱`、HTML 註解與金鑰樣式的字串。
- 官方 SDK 固定版本，`npm ci --ignore-scripts` 依 `package-lock.json` 的雜湊安裝。
- 第三方 action 固定到完整的 commit SHA。
- 已知限制：`pull_request` 事件使用 PR 自己的工作流程檔。有寫入權限的人能在自己的分支改這個檔並讀到金鑰。這與 repo 內任何其他工作流程相同。要擋這一點，必須改用 `pull_request_target`，代價是引入這個工作的那張 PR 看不到執行結果。

## 費用估算

單價（2026-11-10，`platform.claude.com/docs/en/about-claude/pricing`）：

| 模型 | 輸入 | 快取讀取 | 輸出 |
|---|---|---|---|
| `claude-sonnet-5-5` | US$2 / 百萬 token | US$0.10 | US$10 |
| `claude-haiku-5-5`（提示詞 100K 以內） | US$0.10 | US$0.01 | US$0.50 |

假設：

- 這個 repo 最近 30 張合併的 PR，中位數約新增 1600 行、28 個檔。
- 加上前後各 20 行的上下文，估計 diff 約 14 萬字元，約 5.5 萬 token。
- 依據文件與提示詞約 1.4 萬 token。
- 輸出含思考，估計 6000 token。

| 情況 | 輸入 | 輸出 | Sonnet 5.5 | Haiku 5.5 |
|---|---|---|---|---|
| 小 PR（新增 300 行） | 3 萬 | 3000 | 約 US$0.09 | 約 US$0.005 |
| 中位數 PR | 7 萬 | 6000 | 約 US$0.17 到 0.21 | 約 US$0.010 |
| 上限（預設值） | 12 萬 | 16000 | 約 US$0.40 | 不適用（超過 100K 單價較高） |

Max 方案每月 US$100。以中位數 US$0.21 計，每月約 470 次。以上限 US$0.40 計，每月約 250 次。2026-12 以前每次推送都審，所以次數算的是推送。#1364 起只在加標籤時審，次數算的是標籤次數，見下一節。

實測（MIL-215 自己的 PR，2026-11-10，3 次真實呼叫）：

| 項目 | 數值 |
|---|---|
| 送審 | 9 個檔，新增約 1500 行（程式碼、文件、測試各占一部分） |
| 輸入 | 約 4.4 萬 token，另有約 1.7 萬 token 的依據文件寫入快取 |
| 輸出 | 1555 到 2000 token |
| 費用 | US$0.145 到 0.149 |

依據文件加提示詞約 1.7 萬 token，是每次的固定成本。5 分鐘內連續審查時，這一段改收快取讀取價（0.1 倍），每次省約 US$0.03。

以實測值 US$0.15 計，每月約 650 次。輸出只用到上限的一成，因為留言限制每面 10 項。其餘估計值仍是估計，以留言的「用量」一節為準。

## 新的審查時機的每月費用（#1364）

資料：2026-12-01 到 2026-12-23 的 `pr-review` run 紀錄（686 次審查完成，估計費用加總 US$98.96，平均 US$0.144）、同期 GitHub 的 PR 清單（376 張合併）。算法：

1. 每張在 12 月合併的 PR，取它合併前最後一次審查的估計費用（代表「只審準備合併的內容」那一次）。376 張裡 342 張有審查紀錄，合計 US$45.99，平均 US$0.1345。
2. 沒有審查紀錄的 34 張（2026-12-21 21:32 起 API 拒絕了請求，沒有任何審查），用平均值估：34 × 0.1345 = US$4.57。23 天合計 US$50.57。
3. 換成每月：× 31 / 23 = US$68.15。
4. 加重審：假設 25% 的 PR 在審查後改了內容、主控移除標籤重審一次：US$68.15 × 1.25 = US$85.19。
5. 重審比例超過約 47%，或每天審超過約 24 張時，超過 US$100。

| 情況 | 每月估計 |
|---|---|
| 舊做法（每次推送都審），12 月實際 | US$98.96（23 天）。月底前會超過 100 |
| 新做法，12 月 1 到 23 日的合併量，每張審一次 | 約 US$68 |
| 同上，加 25% 重審 | 約 US$85 |
| 12 月 17 到 23 日那一週的合併量（227 張）持續整個月，每張審一次 | 約 US$135 |

結論：照最近一週的合併量，每月約 US$135，會超過 US$100。超過時 API 回 HTTP 400，留言寫「用到自己設的花費上限」，審查自動略過，改由獨立審查補上（主控派沒有參與實作的審查者並留【審查】留言），合併照常進行。小而單純的 PR 本來就可以直接用子代理審查，不必加標籤。這個數字是估計，以每個月 Console 的實際用量為準。

## 金鑰放入後的實測步驟

使用者：

1. 在 `platform.claude.com` 把 Console 組織連到 Max 方案，確認 Promotional credits 有餘額。
2. 建專用 workspace，設花費上限。
3. 在該 workspace 建 API 金鑰。
4. 在 repo 建 secret `ANTHROPIC_API_KEY`。

主控：

MIL-215 的實作者已用暫時的設定（讓 base 的 checkout 改用 PR 自己的腳本，之後已還原）做過 3 次真實呼叫。結果：留言出現、格式正確、第二次起更新同一則、用量一節有 token 與費用。

這個工作合併進主幹之後，腳本才來自 base 分支，以下步驟在那時做：

1. 對主幹開一張小 PR，本文寫「驗收條件對照」一節。確認留言出現。
2. 移除標籤 `ready-to-merge` 再加，確認同一則留言被更新，沒有新增第二則。
3. 開一張故意違規的 PR（例如用了 `_Avoid_` 欄的詞，或漏了 `org_id`），確認留言抓得到。
4. 暫時把 secret 改成無效的值，確認留言變成「這次沒有審查」，工作仍是綠的。測完改回。
5. 與子代理審查同一張 PR 的結果比較品質。

已知的品質特性：模型偶爾會列出項目，又在內文自己否定。腳本會丟掉這類項目，提示詞也有對應的規則。
