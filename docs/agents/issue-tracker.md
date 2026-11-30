# Issue tracker：GitHub

此 repo 的 issue 與 PRD 都放在 GitHub Issues，repo 是 `champagne5722/rent-poc`。所有操作一律用 `gh` CLI。

2026-12-01 起，issue tracker 從 Linear 改成 GitHub。原因是 Linear 的工作區到了免費方案的 issue 上限，不能再開新票。舊的 `MIL-<n>` 編號見本文最後一節。

## 慣例

- **建立 issue**：`gh issue create --title "..." --body "..."`。多行內文用 heredoc 或 `--body-file`。已知標籤時用 `--label` 在建立當下一併套用。
- **讀取 issue**：`gh issue view <編號> --json number,title,body,labels,comments`。
- **列出 issue**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`。用 `--label` 與 `--state` 篩選。
- **建立子 issue**：`gh issue create --parent <母票編號> ...`。已存在的 issue 用 `gh issue edit <編號> --parent <母票編號>`，或用 `gh issue edit <母票編號> --add-sub-issue <子票編號>`。需要 `gh` 2.94 以上。
- **在 issue 留言**：`gh issue comment <編號> --body "..."`。
- **套用與移除標籤**：`gh issue edit <編號> --add-label "..."` 與 `--remove-label "..."`。需要的標籤還不存在時，用 `gh label create` 建立。不要拿近似的標籤充數。
- **結案**：`gh issue close <編號> --comment "..."`。不做的 issue 加 `wontfix` 標籤，並用 `--reason "not planned"` 結案。

`gh` 在 clone 內執行時會自動推斷 repo。在 worktree 以外的目錄執行時，加 `-R champagne5722/rent-poc`。

在文字與 commit 訊息中一律用 `#<n>` 稱呼 issue，不要用網址或內部 ID。

此 repo 是公開的。issue 內文與留言不得放密碼、金鑰、token、email 與個資。

## PR 是否作為 triage 來源

**PR 作為需求來源：否。** 此 repo 的 PR 不納入 triage 佇列。triage 只處理 issue。

GitHub 的 issue 與 PR 共用同一個編號空間。`#42` 可能是 issue，也可能是 PR。不確定時先用 `gh issue view 42`，失敗再用 `gh pr view 42`。

## 當 skill 說「發佈到 issue tracker」

建立一個 GitHub issue。

## 當 skill 說「取得相關 ticket」

用 `gh issue view <編號> --json number,title,body,labels,comments` 讀取，包含留言。

## Wayfinding 操作

供 `/wayfinder` 使用。**地圖（map）**是一個 issue，其**子 issue** 就是各個 ticket。

- **地圖**：一個帶有 `wayfinder:map` 標籤的 issue，內容包含 Notes、Decisions-so-far、Fog。建立時用 `gh issue create --label wayfinder:map`。
- **子 ticket**：地圖的 GitHub 子 issue。建立時用 `--parent <地圖編號>`。標籤是 `wayfinder:<type>`，type 有 `research`、`prototype`、`grilling`、`task`。被認領後，指派給負責的開發者。
- **阻擋關係**：用 GitHub 原生的「blocked by」關聯。命令是 `gh issue edit <子票> --add-blocked-by <阻擋者>`。移除用 `--remove-blocked-by`。原生功能不可用時，在子 issue 內文最上方寫一行 `被阻擋：#<n>、#<n>`。所有阻擋者都結案後，該 ticket 即解除阻擋。
- **前緣查詢（frontier）**：列出地圖尚未結案的子 issue，排除仍有未結案阻擋者或已有指派人的項目。依地圖順序取第一個。子 issue 的清單用 `gh issue view <地圖編號> --json subIssues`。阻擋者的狀態用 `gh issue view <編號> --json blockedBy`。查不到時，讀子 issue 內文最上方的「被阻擋」行。
- **認領**：`gh issue edit <編號> --add-assignee @me`。這是該 session 的第一個寫入動作。
- **結案**：用 `gh issue comment <編號> --body "<答案>"` 留言寫下答案，用 `gh issue close <編號>` 結案，再把 context 指標補到地圖的 Decisions-so-far。

## 舊的 Linear issue

`MIL-<n>` 是 2026-12-01 之前的 Linear 編號。規則如下：

- 已結案的 `MIL-<n>` 留在 Linear，只供查閱。程式碼註解、ADR、handover 文件與 commit 裡的 `MIL-<n>` 不改寫。
- 還沒結案的 issue 已搬到 GitHub。每張的內文最上方寫「原 Linear 編號：MIL-<n>」，Linear 的原票有留言指向新網址。
- 新的 issue 一律開在 GitHub，不再開在 Linear。文字與 commit 用 `#<n>` 稱呼。
- 搬移的對照表在 `docs/agents/linear-to-github.md`。查到 `MIL-<n>` 時先查這張表。表裡沒有的編號是已結案的票。
- 查閱已結案的 Linear 票時，用 `.mcp.json` 的 `linear-rent-poc` 伺服器，工具是 `get_issue` 與 `list_comments`。這個伺服器只用來讀，不寫入新票。
