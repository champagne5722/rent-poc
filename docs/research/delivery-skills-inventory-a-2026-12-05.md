# 實作與交付 skill 的步驟盤點（#606）

日期：2026-12-05。一手來源：本機檔案。沒有用網路。

- Matt 原檔：`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/`
- 檢查程式：`scripts/hooks/skill-flow/`
- hook 設定：`.claude/settings.json`
- CI：`.github/workflows/`

## 結論

1. 16 個 skill 共 144 個步驟。有檢查看做了什麼的 7 個，只查載入的 10 個，沒有檢查的 127 個。
2. 做了什麼的檢查集中在 4 處：規格 issue 的章節與標籤（`to-spec`）、拆票的父子與阻擋關係（`to-tickets`）、測試執行紀錄（`implement`、`tdd`）、PR 本文章節（`pr`）。
3. 完成檢查只對「有指派的工人」執行，而且 `CHECKLISTS` 只有 7 個 skill。主控自己做的工作不經過完成檢查（`completion-gate.mjs` 的 `decide`，沒有指派就放行）。這是主控犯錯最大的洞。
4. 12 個 skill 完全沒有完成檢查：`tdd`（單獨指派時）、`implement-spec`、`code-review`、`handoff`、`research`、`prototype`、`grilling`、`domain-modeling`、`diagnosing-bugs`、`codebase-design`、`wizard`、`writing-for-agents`。其中 `codebase-design` 與 `wizard` 連對照表（`skill-map.json`）都沒有，載入也不會被記錄。
5. 對話長度與階段邊界（`ask-matt` 的 150k token、`/clear`、`/compact`）沒有任何程式檢查。

## 總表

| skill | 誰啟動（原檔 disable-model-invocation／專案 runIn） | 步驟數 | 有，查做了什麼 | 只查載入 | 沒有 | 最大的缺口 |
|---|---|---|---|---|---|---|
| to-spec | true／工作對話 | 7 | 2 | 0 | 5 | 主控自己做時只查載入，不查規格章節；測試接縫與使用者確認沒有證據 |
| to-tickets | true／工作對話 | 13 | 2 | 1 | 10 | 不查票的 `ready-for-agent` 標籤、驗收條件章節與「不改父 issue」 |
| implement | true／工作對話 | 7 | 1 | 2 | 4 | 不查有沒有讀票與說出標題；`code-review` 只查載入，不查有沒有真的審查 |
| implement-spec | true／工作對話 | 13 | 0 | 2 | 11 | 完成檢查表沒有它，整合分支、合併、審查、清理全沒有檢查 |
| tdd | 無（模型可呼叫）／工作對話 | 8 | 1 | 0 | 7 | 「先確認接縫」沒有證據；紅燈檢查只在同時指派 `implement` 時才跑 |
| code-review | 無（模型可呼叫）／CI | 6 | 0 | 0 | 6 | 兩個平行子代理有沒有派出，沒有任何檢查；CI 的 ai-review 是另一支程式，不是這個 skill |
| pr | 無（模型可呼叫）／工作對話 | 6 | 1 | 1 | 4 | 本文章節只在指派 `pr` 時查；一般走 `implement` 時不查本文，內容全沒有檢查 |
| handoff | true／主對話 | 5 | 0 | 0 | 5 | 交接檔放哪裡、有沒有建議 skill 段、有沒有遮蔽敏感資訊，都沒有檢查 |
| research | 無（模型可呼叫）／子代理 | 4 | 0 | 0 | 4 | 只查派工指令有寫報告位置，不查報告檔存在與引用來源 |
| prototype | 無（模型可呼叫）／工作對話或子代理 | 18 | 0 | 0 | 18 | 原型分支、issue 上的指標、main 只留決定，全沒有檢查 |
| grilling | 無（模型可呼叫）／主對話 | 8 | 0 | 1 | 7 | 只在寫「【定案】」留言時查載入；逐題追問的過程沒有證據 |
| domain-modeling | 無（模型可呼叫）／主對話或工作對話 | 9 | 0 | 2 | 7 | 改 `GLOSSARY.md` 與 ADR 只查載入，內容與「定案當下就寫」不查 |
| diagnosing-bugs | 無（模型可呼叫）／工作對話或子代理 | 13 | 0 | 0 | 13 | 完成檢查表沒有它；回饋迴路、除錯 log 清理、假設寫入 commit 都沒有檢查 |
| codebase-design | 無（模型可呼叫）／對照表沒有此項 | 10 | 0 | 0 | 10 | 不在對照表，載入不被記錄，用它派工會被擋成未知 skill |
| wizard | 無（模型可呼叫）／對照表沒有此項 | 7 | 0 | 0 | 7 | 不在對照表；腳本驗證與 `set_secret` 名稱對照 CI 都沒有檢查 |
| writing-for-agents | 無（模型可呼叫）／工作對話或子代理 | 10 | 0 | 1 | 9 | 只有改 `AGENTS.md` 時查載入；改 `.claude/skills/` 的 skill 沒有任何保護 |
| 合計 | | 144 | 7 | 10 | 127 | |

## 先後關係（依 ask-matt 與各原檔）

主流程：想法到上線（`ask-matt/SKILL.md`「The main flow: idea → ship」）。

1. `grill-with-docs` 逐題追問。內部用 `grilling`，由 `domain-modeling` 寫 `GLOSSARY.md` 與 ADR。
2. 分支：問題要用可執行的答案才能定案時，走 `handoff`、`prototype`、`handoff` 回來。原文：「detour through a prototype, bridged by **`/handoff`** in both directions」。
3. 分支：多個 session 才做得完時，走 `to-spec`，再 `to-tickets`。原文：「`/to-spec` (turn the thread into a spec), then **`/to-tickets`**」。
4. 接著二選一。逐張票用 `implement`，或整份規格用 `implement-spec`。單一小件直接 `implement`。
5. `implement` 內部呼叫 `tdd`，完成後呼叫 `code-review`。原文：「Call the Skill tool with "tdd" where possible」與「call the Skill tool with "code-review"」。
6. `implement-spec` 的實作子代理各自呼叫 `tdd`，全部票完成後對整合分支呼叫一次 `code-review`。
7. 開 PR 時用 `pr`。原文：「It's model-invoked, so the agent reaches for it whenever it writes a PR.」
8. `tdd` 在介面形狀有疑問時呼叫 `codebase-design`。原文：「call the Skill tool with "codebase-design"」，並說它「is a reference to consult, not a session to run」。
9. 上述之外：`research`、`wizard`、`writing-for-agents` 是獨立 skill。`research` 的結果帶進 `grill-with-docs`。`diagnosing-bugs` 是入口之一，修完後在同一個 session 跑 `retro`。

對話長度的規定（`ask-matt/SKILL.md`「Context hygiene」）：

- 「Keep steps 1–3 in **one unbroken context window**」，也就是 `grill-with-docs`、`to-spec`、`to-tickets` 同一個視窗。
- 「(don't compact or clear until after `/to-tickets`)」。
- 「Each `/implement` then starts fresh」，另外「**`/clear`ing context between each one**」。
- 上限是 smart zone，約 150k token。「don't push on degraded; `/compact` at the nearest phase boundary」。
- 「Run `/retro` in the session it's looking back on, before you clear」。

階段邊界（`PHASE-BOUNDARIES.md`）：

- 「Mid-phase there is no decision to make: continue, or split the work that's left into subagents.」
- 順序是五問，第一個答「是」的勝出：能不能繼續、是否可 `/clear`、是否需要 `handoff`、能不能交給子代理 AFK 做、否則 `/compact`。
- `/handoff` 只用於四種情況：新 harness、新目錄、同事、做到一半分出支線。

專案與 Matt 設計不一致的地方（兩邊都寫）：

- `skill-map.json` 把 `to-spec` 與 `to-tickets` 的 `runIn` 設成「工作對話」。Matt 要求 `grill-with-docs` 到 `to-tickets` 留在同一個視窗。MEMORY.md 索引寫「to-spec 與 to-tickets 由主控照 SKILL.md 做」。兩邊矛盾，我沒有讀該記憶檔全文。
- `skill-map.json` 把 `code-review` 的 `runIn` 設成「CI」。Matt 的 `code-review` 是 agent 啟動兩個平行子代理。CI 的 `pr-review.yml` 呼叫 `scripts/ci/pr-review.mjs`，是單次 API 呼叫，分 Standards、Spec、安全三面，不是這個 skill。
- Matt 的 `handoff` 把檔存到 `$TMPDIR` 並寫「not the current workspace」。這個專案的交接檔放在 repo 外的共用筆記與 `docs/handover/`。
- Matt 的 `research` 存到 repo 內放同類筆記的地方。這個專案放在 repo 外的共用筆記，由派工指令的「報告位置」指定。
- 對話長度、`/clear`、`/compact` 與階段邊界，專案內沒有任何程式檢查。我用 `grep` 搜尋 `compact`、`smart zone`、`150k`，在 `scripts/hooks/skill-flow/` 沒有相關程式。

## 現有檢查總覽

依據代號（下表與各節「依據」欄使用）：

| 代號 | 程式 | 掛在哪些事件與工具（`.claude/settings.json`） | 查什麼 |
|---|---|---|---|
| D | `dispatch-gate.mjs`，函式在 `dispatch-roles.mjs` 的 `evaluateDispatchRoles`、`dispatch-rules.mjs` 的 `evaluateDispatch`、`precondition-lib.mjs` 的 `checkPreconditions` | PreToolUse，Agent、Task | 派工指令的「skill：」行、SKILL.md 位置、實作要票號、調研要報告位置、主對話限定、調研／原型／規格的票要掛在地圖或規格底下 |
| A | `artifact-gate.mjs`，函式 `artifact-gate-lib.mjs` 的 `decideArtifacts` | PreToolUse，Bash、Edit、Write、MultiEdit、NotebookEdit | 建 issue 前發出者載入過 `to-spec`、`to-tickets`、`wayfinder` 其一；建地圖 issue 另查前置 skill；主控改程式碼時擋下 |
| C | `checkpoint-gate.mjs`，函式 `checkpoint-lib.mjs` 的 `decideCheckpoints` | PreToolUse，Bash、Edit、Write、MultiEdit、NotebookEdit | 階段標記留言要載入對應 skill；關票要載入 `wayfinder`、`implement`、`implement-spec`、`code-review` 其一；開 PR 要載入 `pr`；合併前 `gh pr checks` 要完成（`merge-check.mjs`）；圖的檔案要載入 `diagram-design` |
| K | `completion-gate.mjs` 呼叫 `completion-checks.mjs` 的 `checkCompletion` | Stop、SubagentStop、PreToolUse（SubagentHandback） | 有指派的工人回報前，依 `CHECKLISTS` 查產出物。只有 7 個 skill 有項目：`to-spec`、`to-tickets`、`wayfinder`、`implement`、`pr`、`retro`、`diagram-design` |
| G | `protected-gate.mjs` 與 `protected-files.mjs` 的 `decideCommit` | PreToolUse，Bash（只處理 `git commit`） | commit 含受保護檔案時，負責的 skill 要載入。`GLOSSARY.md`、`docs/adr/*.md` 是 `domain-modeling`；`AGENTS.md` 是 `writing-for-agents`；畫面檔是 `backoffice-ui`；`DESIGN.md`、`PRODUCT.md` 是 `impeccable` |
| R1 | `load-recorder.mjs` | PostToolUse，Read、Skill | 寫載入紀錄。只認對照表內 27 個 skill 的 `SKILL.md` 路徑，或 Skill 工具的名稱 |
| R2 | `tool-run-recorder.mjs` 與 `test-run-lib.mjs` | PostToolUse 與 PostToolUseFailure，Bash | 記測試、型別檢查、`gh pr create`、圖的檢查腳本的執行與結果，不記指令全文與輸出 |
| M | `mark-worker.mjs`、`skill-deliver.mjs` | SubagentStart | 綁定指派，交付 SKILL.md 全文，並寫一筆 `via: hook-inject` 的載入紀錄（`skill-deliver.mjs` 的 `recordDelivery`） |
| CI1 | `skill-flow-check.yml` 呼叫 `ci-protected-check.mjs` | PR 對 `dev` | 受保護檔案的 commit trailer（`Skill-Loaded`）。`dev` 的必要檢查 |
| CI2 | `ci-deploy.yml` 的 `check` | PR 與 push | 型別檢查、ESLint、vitest 8 片、真實 PostgreSQL 測試有執行（`check-pg-tests-ran.mjs`）、映像冒煙 |
| CI3 | `pr-review.yml` 呼叫 `scripts/ci/pr-review.mjs` 與 `.github/pr-review-prompt.md` | PR 對 `dev` | 單次 API 審查，分 Standards、Spec、安全。不是必要檢查（`continue-on-error: true`）。依據文件是 AGENTS.md 等，不含 Matt 的 skill |

共通事實，後面各節直接引用：

- F1：載入只記 `SKILL.md`。`lib.mjs` 的 `extractLoad` 用 `matchesSkillMd` 比對路徑，Skill 工具則比對名稱。讀同資料夾的其他 `.md`（例如 `tests.md`、`SKILL-MECHANICS.md`）不會記錄。
- F2：完成檢查只對有指派的工人執行。`completion-gate.mjs` 的 `decide`：`!ctx.assigned` 時放行，事件沒有 `agent_id`（主控的 Stop）連紀錄都不留。
- F3：派工時，`skill-deliver.mjs` 把被指派的 skill 全文交給工人並寫載入紀錄，所以被指派的 skill 本身一定「已載入」。巢狀 skill（`tdd`、`code-review`）要工人自己載入，或派工指令一起列出。
- F4：原檔設了 `disable-model-invocation: true` 的 skill（`to-spec`、`to-tickets`、`implement`、`implement-spec`、`handoff`），模型不能用 Skill 工具啟動。`writing-for-agents/SKILL-MECHANICS.md` 寫「only the human typing its name can invoke it」。所以在這個專案，主控載入它們只能讀 `SKILL.md`（F1 的 Read 路徑）。
- F5：`enforce` 目前是 `true`（`skill-map.json`）。擋下用結束碼 2。`[skip-flow]` 由使用者放行。
- F6：`verifier.mjs`（驗收者）有 `to-spec`、`to-tickets` 的驗收提示，但沒有任何 hook 呼叫它（用 `grep` 找 `verifier.mjs` 只有 `verifier.mjs` 與其測試引用自己）。它是手動工具。我只讀了檔頭與 `VERIFIED_SKILLS`，沒有讀全文。

## to-spec

原檔：`engineering/to-spec/SKILL.md`。

### 1. 誰啟動

- 原檔：`disable-model-invocation: true`。只有使用者能啟動。
- 專案：`skill-map.json` 的 `runIn` 是「工作對話」。主控要用 `to-spec`，只能讀 `SKILL.md`（F4）。
- 上層：`ask-matt` 主流程步驟 3。原文：「**`/to-spec`** (turn the thread into a spec)」。前一步是 `grill-with-docs`，或立完地圖的 `wayfinder`（原文：「merge onto the main flow at **`/to-spec`**」）。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| TS-1 | 「Do NOT interview the user; just synthesize what you already know.」 | 沒有 | 沒有 | 無程式。K 的 `to-spec` 項目 `requires: []`，也不看對話 |
| TS-2 | 步驟 1「Explore the repo」，規格用術語表的詞，「respect any ADRs」 | 規格本文的用詞（間接） | 沒有 | `completion-checks.mjs` 的 `checkSpecIssue` 只查章節與標籤，不查用詞。CI3 的 `GLOSSARY.md` `_Avoid_` 檢查只看 PR diff，不看 issue |
| TS-3 | 步驟 2「Sketch out the seams at which you're going to test the feature」，偏好既有接縫、越少越好 | 規格的 `Testing Decisions` 章節（章節存在可查，內容不可靠） | 沒有 | `checkSpecIssue` 只查章節標題存在。README「步驟查證表」也標「靠主控看」 |
| TS-4 | 步驟 2「Check with the user that these seams match their expectations.」 | 沒有（只在對話內） | 沒有 | 無程式。工人不能問使用者，README 說由派工指令的完成條件代替 |
| TS-5 | 步驟 3「Write the spec using the template below」，七個章節 | 規格 issue 的本文標題 | 有，查做了什麼 | `completion-checks.mjs` 的 `checkSpecIssue`（`SPEC_SECTIONS` 七項）。條件：工人有指派 `to-spec`，報告有「產出物：#n」（F2） |
| TS-6 | 步驟 3「publish it to the project issue tracker. Apply the `ready-for-agent` triage label」 | GitHub issue 與標籤 | 有，查做了什麼 | 同上，`checkSpecIssue` 查 `ready-for-agent`。建 issue 當下另有 A 的 `decideArtifacts`，只查發出者載入 `to-spec`、`to-tickets`、`wayfinder` 其一 |
| TS-7 | 範本「A LONG, numbered list of user stories」、「Do NOT include specific file paths or code snippets」 | 規格本文 | 沒有 | `checkSpecIssue` 只查標題。沒有程式查 User Stories 的數量、編號格式或檔案路徑 |

### 3. 缺口

能直接做成檢查（有證據，沒檢查）：

- TS-2：對規格本文跑 `GLOSSARY.md` 的 `_Avoid_` 詞比對。
- TS-3：查 `Testing Decisions` 章節非空，並列出至少一個接縫。
- TS-7：查 User Stories 有編號、至少 N 條，並掃描本文有沒有檔案路徑與程式碼區塊。
- TS-5、TS-6 只有工人路徑有檢查。主控自己建規格時只有載入檢查。可把章節與標籤檢查放進 A 的建 issue 流程（讀 `--body` 或 `--body-file`，A 已有 `commentBodyHead` 可用）。

沒有可觀察證據：

- TS-1：要靠對話紀錄。可以先讓它在規格留一行「來源：對話，未訪談」之類的標記。
- TS-4：使用者確認只在對話內。可讓規格本文寫「測試接縫已與使用者確認：日期」，或用「【定案】」留言當證據。

### 4. 做完時應該更新的東西

- 原檔要求：發佈規格到 issue tracker，加 `ready-for-agent` 標籤。
- 原檔沒有要求：進度試算表與儀表板、設計圖冊、demo、決策紀錄（ADR）、術語表、來源地圖或對話票的狀態。

## to-tickets

原檔：`engineering/to-tickets/SKILL.md`。

### 1. 誰啟動

- 原檔：`disable-model-invocation: true`。
- 專案：`runIn` 是「工作對話」。主控要用只能讀 `SKILL.md`（F4）。
- 上層：`ask-matt` 步驟 3。原文：「then **`/to-tickets`** to split it into tracer-bullet tickets」。前一步是 `to-spec`。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| TT-1 | 步驟 1「fetch it and read its full body and comments」 | 沒有（讀取不留紀錄） | 沒有 | 無程式。R2 只記測試、型別檢查、`gh pr create` |
| TT-2 | 步驟 2「Look for opportunities to prefactor the code」 | 沒有（只在思考中） | 沒有 | README 步驟查證表標「靠主控看」 |
| TT-3 | 步驟 3「Each slice cuts a narrow but COMPLETE path through every layer」，「sized to fit in a single fresh context window」 | 各票本文 | 沒有 | `completion-checks.mjs` 的 `checkTicketIssues` 不讀票本文 |
| TT-4 | 「Give each ticket its **blocking edges**」 | 票的原生 blocked-by 與 blocking | 有，查做了什麼 | `checkTicketIssues`：票多於一張時，每張票的 `blockedBy` 與 `blocking` 不能同時為空。注意比原檔嚴：原檔寫「A ticket with no blockers can start immediately」，完全獨立的票會被這個檢查擋下 |
| TT-5 | 「Wide refactors are the exception to vertical slicing」，用 expand、migrate、contract 排序 | 票的順序與阻擋關係 | 沒有 | 無程式 |
| TT-6 | 步驟 4「Present the proposed breakdown as a numbered list」，「Iterate until the user approves the breakdown.」 | 沒有（只在對話內） | 沒有 | 無程式。工人不能問使用者，由派工完成條件代替（README） |
| TT-7a | 步驟 5「publish one issue per ticket」 | GitHub 上的 issue | 只查載入 | A 的 `decideArtifacts`：建 issue 前載入 `to-spec`、`to-tickets`、`wayfinder` 其一。另 K 的 `checkTicketIssues` 查父層，見 TT-8 |
| TT-7b | 「in dependency order (blockers first)」 | issue 編號先後 | 沒有 | 無程式比對編號順序與阻擋關係 |
| TT-8 | 「make each ticket its sub-issue」 | 票的父 issue | 有，查做了什麼 | `checkTicketIssues`：有來源票時，`t.parent` 必須等於來源票編號 |
| TT-9 | 「Apply the `ready-for-agent` triage label unless instructed otherwise」 | 票的標籤 | 沒有 | `checkTicketIssues` 沒有查標籤。對照：`checkSpecIssue` 有查規格的標籤 |
| TT-10 | 「Do NOT close or modify any parent issue.」 | 父 issue 的狀態與本文 | 沒有 | 無程式。C 的關票檢查只要求載入 `wayfinder`、`implement`、`implement-spec`、`code-review` 其一，載入 `to-tickets` 的工人關票會被擋，但那是副作用，載入 `code-review` 的工人仍然能關 |
| TT-11 | 票範本的 `## Parent`、`## What to build`、`## Acceptance criteria`、`## Blocked by` | 票的本文標題 | 沒有 | `checkTicketIssues` 不讀本文。`pr` 的「驗收條件對照」依賴票上有驗收條件，但沒有檢查它存在 |
| TT-12 | 「avoid specific file paths or code snippets」 | 票本文 | 沒有 | 無程式 |

### 3. 缺口

能直接做成檢查：

- TT-9：在 `checkTicketIssues` 加標籤檢查，與 `checkSpecIssue` 一致。
- TT-11：查每張票有 `Acceptance criteria` 章節，且至少一個 `- [ ]`。
- TT-12：掃描票本文的路徑與程式碼區塊。
- TT-7b：比對 issue 編號與 `blockedBy`，被擋的票編號必須大於擋它的票。
- TT-10：收工時比對父 issue 的 `updatedAt` 與狀態有沒有在工人執行期間改變。
- TT-4：把「完全獨立的票」改成允許（與原檔一致），或在 README 寫明偏離。

沒有可觀察證據：

- TT-1、TT-2：讀取與探索只在對話內。
- TT-3、TT-5：切片好壞需要判斷。這兩項可先交給 `verifier.mjs`，但它目前沒有掛 hook（F6）。
- TT-6：使用者核准只在對話內。建議在父 issue 留「【定案】拆票」留言當證據。

### 4. 做完時應該更新的東西

- 原檔要求：發佈票，加 `ready-for-agent`，設阻擋關係。「Do NOT close or modify any parent issue.」所以父 issue 的狀態與清單不會因 `to-tickets` 更新。
- 原檔沒有要求：進度試算表與儀表板、設計圖冊、demo、ADR、術語表。

## implement

原檔：`engineering/implement/SKILL.md`。

### 1. 誰啟動

- 原檔：`disable-model-invocation: true`。
- 專案：`runIn` 是「工作對話」。
- 上層：`ask-matt` 主流程步驟 3。原文：「**`/implement`** per ticket, **`/clear`ing context between each one**」。它呼叫 `tdd` 與 `code-review`。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| IM-1 | 「fetch it from the issue tracker and state its title before starting」 | 沒有（`gh issue view` 不記錄，說出標題只在對話內） | 沒有 | D 的 `evaluateDispatch` 只查派工指令有票號（`missing-ticket`），不查工人有沒有讀票 |
| IM-2a | 「Call the Skill tool with "tdd" where possible」 | 載入紀錄 | 只查載入 | `completion-checks.mjs` 的 `CHECKLISTS.implement.requires = ['tdd', 'code-review']`，經 `checkRequired` 查載入 |
| IM-2b | 「at pre-agreed seams」 | 沒有 | 沒有 | 無程式 |
| IM-3 | 「Run typechecking regularly, single test files regularly」 | R2 記 `typecheck` 與 `test`（範圍 `partial`） | 沒有 | 有紀錄（`test-run-lib.mjs`），但 `checkImplement` 沒有使用型別檢查，也不要求 `partial` 的測試 |
| IM-4 | 「the full test suite once at the end」 | R2 的 `test` 紀錄與結果 | 有，查做了什麼 | `checkImplement`：至少一次測試，最後一次通過。較弱：不分 `full` 與 `partial`，所以只跑單檔也算過。辨識的指令有限（`test-run-lib.mjs` 的 `TEST_HEAD`）；接 `\|\| true` 又沒有失敗摘要時會記成通過 |
| IM-5 | 「call the Skill tool with "code-review" to review the work」 | 載入紀錄 | 只查載入 | 同 IM-2a。不查是否派出兩個子代理，也不查審查結果有沒有處理。README 寫「審查本身在 CI」，CI3 不是必要檢查 |
| IM-6 | 「Commit your work to the current branch.」 | git commit | 沒有 | G 只在 commit 含受保護檔案時查載入，不查有沒有 commit。`checkImplement` 要求報告的 PR 編號存在，但那是專案加的步驟，見下方 |

此專案在原檔以外加的步驟（不列入統計）：

- 開 PR 前載入 `pr`，並比對載入與 `gh pr create` 的時間（`checkImplement`，C 的 `pr` 檢查點）。
- 報告寫「產出物：#PR 編號」，編號必須是 GitHub 上的 PR（`fetchPrStateWithGh`）。
- 被指派 `tdd` 時，測試執行必須先失敗後通過（`checkImplement`，`skills.includes('tdd')`）。
- 票只改文件時可寫「沒有可測試的變更：理由」（`NO_TESTABLE_RE`）。

### 3. 缺口

能直接做成檢查：

- IM-1：記錄 `gh issue view <票號>` 這類指令（在 R2 加一種 `ticket-read`），收工時查有沒有讀過派工指令的票。
- IM-3：把 `typecheck` 紀錄列為必要，或至少檢查它存在。
- IM-4：要求最後一次通過的測試是 `scope: full`，與原檔一致。
- IM-5：在 R2 或 D 記錄 `code-review` 的兩個子代理派工（`parsed_skills` 已有，見 README「#389」），收工時查兩個子代理都出現。
- IM-6：查 commit 數大於 0，並且最後一次測試的時間晚於最後一次程式變更。
- tdd 的紅燈檢查只在指派同時列出 `tdd` 時才跑。可改成指派 `implement` 一律檢查。

沒有可觀察證據：

- IM-2b：接縫先確認，使用者確認只在對話內。可讓工人在回報寫「接縫：…」並逐項對照票。

### 4. 做完時應該更新的東西

- 原檔要求：「Commit your work to the current branch.」
- 原檔沒有要求：關票、更新 issue 狀態、進度試算表與儀表板、設計圖冊、demo、ADR、術語表。

## implement-spec

原檔：`engineering/implement-spec/SKILL.md`。

### 1. 誰啟動

- 原檔：`disable-model-invocation: true`。
- 專案：`runIn` 是「工作對話」。`wraps` 是 `tdd`、`code-review`。
- 上層：`ask-matt` 主流程步驟 3，與 `implement` 二選一。原文：「**`/implement-spec`** for the whole spec in one run」。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| IS-0 | 「Communication to and from subagents should be sparse」，用 context pointer | 派工指令本文 | 沒有 | D 只查「skill：」等欄位，不看指令長度或內容 |
| IS-1 | 步驟 1「Read the spec and tickets to understand the task graph.」 | 沒有 | 沒有 | `CHECKLISTS` 沒有 `implement-spec`（README 步驟查證表也標靠主控看） |
| IS-2 | 步驟 2「(optional) Use an **exploration subagent**」，筆記存在 repo 外 | Agent 派工、repo 外的筆記檔 | 沒有 | D 只查每次派工的格式，不查是否為探索用途 |
| IS-3a | 步驟 3「Create the integration branch.」 | git 分支 | 沒有 | 無程式 |
| IS-3b | 「open a draft PR after the first merge in step 5」，「marked as closing the spec and tickets」 | draft PR 與 closing 關鍵字 | 只查載入 | C 的 `pr` 檢查點：`gh pr create` 前載入 `pr`。不查 draft，也不查 closing 關鍵字 |
| IS-4a | 步驟 4「Use **implementer subagents** to implement each ticket, each in its own worktree on its own branch」 | Agent 派工、worktree、分支 | 沒有 | D 查每次派工格式與票號；不查是否每張票都派了、是否各自 worktree |
| IS-4b | 「calls the Skill tool with `tdd` to build the ticket」 | 實作者的載入紀錄 | 沒有 | 實作者是另一個工人。它的指派若是 `implement` 才有 `tdd` 載入檢查（K 的 `CHECKLISTS.implement`）。以 `implement-spec` 指派時沒有項目 |
| IS-4c | 「confirms its worktree is based on the integration branch」，「merges the integration branch tip into its own branch before reporting done」 | git 紀錄 | 沒有 | 無程式 |
| IS-5 | 步驟 5「merge its work to the integration branch with a **merger subagent**」 | 合併 commit | 沒有 | 無程式 |
| IS-6 | 步驟 6「kick off more **implementer subagents**」 | 新的 Agent 派工 | 沒有 | 無程式 |
| IS-7 | 步驟 7「call the Skill tool with `code-review` on the integration branch」，「Fix all issues raised ... in a single **implementer subagent**」 | 載入紀錄、審查輸出、修正 commit | 沒有 | C 的關票檢查把 `code-review` 當可接受的載入之一，但不查是否對整合分支審查 |
| IS-8 | 步驟 8「mark it ready for review. Otherwise, resolve each ticket the way the issue tracker closes work」 | PR 狀態、票的狀態 | 只查載入 | C 的關票檢查：載入 `implement-spec` 等其一。合併前 `merge-check.mjs` 查 CI 完成（C 的 `decideMerge`），那是專案規則，不是原檔步驟 |
| IS-9 | 步驟 9「Clean up all **implementer subagent** worktrees.」 | worktree 清單 | 沒有 | 無程式 |

### 3. 缺口

能直接做成檢查：

- 在 `CHECKLISTS` 加 `implement-spec`：查整合分支存在、每張子票都有對應的 PR 或 commit、最後有 `code-review` 載入。
- IS-3b：用 `gh pr view --json isDraft,body` 查 draft 與 closing 關鍵字。
- IS-4a：比對規格底下的子票清單與 `assignments.jsonl` 的票號，每張票都要有一次派工。
- IS-9：收工時 `git worktree list` 不再含實作者的 worktree。
- IS-8：收工時規格底下每張子票都已關閉。

沒有可觀察證據：

- IS-0、IS-1、IS-2：只在思考與對話內。IS-2 的筆記放在 repo 外，可要求報告列出筆記路徑。

### 4. 做完時應該更新的東西

- 原檔要求：「the entire spec implemented on a single **integration branch**, with every ticket resolved the way the issue tracker closes work」。draft PR 轉 ready。清理 worktree。
- 原檔沒有要求：進度試算表與儀表板、設計圖冊、demo、ADR、術語表。

## tdd

原檔：`engineering/tdd/SKILL.md`、`tests.md`、`mocking.md`。三份都讀了。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。模型可呼叫。
- 專案：`runIn` 是「工作對話」。
- 上層：`implement`（「Call the Skill tool with "tdd" where possible」）與 `implement-spec` 的實作子代理。也可由使用者單獨使用（`ask-matt`：「Reach for **`/tdd`** on its own」）。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| TD-1 | 「read `GLOSSARY.md` (if it exists) so test names and interface vocabulary match」 | 測試檔的命名（間接） | 沒有 | 讀檔不記錄（F1 只記 SKILL.md） |
| TD-2 | 「Before writing any test, write down the seams under test and confirm them with the user.」「No test is written at an unconfirmed seam.」 | 沒有（對話內） | 沒有 | README 步驟查證表標「靠主控看」 |
| TD-3 | 「Give each proposed seam a one-line note on what it catches and what it misses.」 | 沒有（對話內） | 沒有 | 無程式 |
| TD-4 | 「call the Skill tool with "codebase-design"」（介面形狀有疑問時） | Skill 工具呼叫（只在對話紀錄） | 沒有 | `codebase-design` 不在 `skill-map.json`，R1 不記錄 |
| TD-5 | 反模式：Implementation-coupled、Tautological、Horizontal slicing | 測試檔的差異 | 沒有 | CI3 的提示詞固定檢查項沒有這三類。README 步驟查證表標「審查在 CI」，但 `.github/pr-review-prompt.md` 沒有對應條目 |
| TD-6 | 「**Red before green.** Write the failing test first, then only enough code to pass it.」 | R2 的 `test` 紀錄順序 | 有，查做了什麼 | `completion-checks.mjs` 的 `checkImplement`：先有一次失敗，之後有一次通過。限制：只在 `skill` 解析為 `implement` 時執行（`completion-gate.mjs` 的 `decide`：指派同時含 `implement`）。只指派 `tdd` 時 `hasChecklist('tdd')` 為假，不查。看不出失敗的測試是不是新寫的那一個。README 寫「被指派 `tdd` 時」，程式要求同時有 `implement`，兩邊不一致 |
| TD-7 | 「**One slice at a time.** One seam, one test, one minimal implementation per cycle.」 | commit 順序、測試檔變更 | 沒有 | 無程式 |
| TD-8 | 「**Refactoring is not part of the loop.**」 | commit 內容 | 沒有 | 無程式 |

### 3. 缺口

能直接做成檢查：

- TD-6：把檢查掛到所有含 `tdd` 的指派，不要求同時有 `implement`。或在 README 改成與程式一致。
- TD-6 加強：紅燈時記下失敗的測試名稱，綠燈時比對同一個名稱。
- TD-5：在 `.github/pr-review-prompt.md` 加三條反模式的固定檢查項。
- TD-7：用 commit 的時間序列，查每個 commit 同時含測試與實作的變更。
- TD-1、TD-4：記錄讀 `GLOSSARY.md` 與載入 `codebase-design`（先把 `codebase-design` 加進對照表）。

沒有可觀察證據：

- TD-2、TD-3：接縫確認只在對話內。可要求工人回報列出「接縫：名稱，抓得到什麼，抓不到什麼」，由主控對照規格的 `Testing Decisions`。
- TD-8：重構與實作的界線需要判斷。

### 4. 做完時應該更新的東西

- 原檔沒有要求更新任何東西。這個 skill 只約束寫測試的方式。

## code-review

原檔：`engineering/code-review/SKILL.md`。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。模型可呼叫。
- 專案：`runIn` 是「CI」，階段標記是「審查」。實際上 CI 跑的是 `pr-review.mjs`，不是這個 skill。
- 上層：`implement`（完成後呼叫）與 `implement-spec`（對整合分支呼叫一次）。使用者也可單獨用（`ask-matt`：「`/code-review` on its own whenever you want to review a branch or PR」）。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| CR-1 | 步驟 1「confirm the fixed point resolves (`git rev-parse <fixed-point>`) and the diff is non-empty」，記下 `git diff <fixed-point>...HEAD` | Bash 指令（不被記錄） | 沒有 | R2 只記測試、型別檢查、`gh pr create` |
| CR-2 | 步驟 2 依序找規格來源：commit 訊息的 issue 編號、使用者給的路徑、`docs/`、`specs/`、`.scratch/` | 沒有（只在思考與對話內） | 沒有 | 無程式 |
| CR-3 | 步驟 3「When `CODING_STANDARDS.md` or `CONTRIBUTING.md` exists, it must be on the list.」加 12 項壞味道基準 | 子代理提示內容 | 沒有 | 無程式。D 看不到子代理提示的內容 |
| CR-4 | 步驟 4「Issue both sub-agent calls together, in the foreground」，Standards 與 Spec 各一個，規格缺失時略過 Spec | 兩次 Agent 派工 | 沒有 | D 只查每次派工的格式。沒有程式檢查「兩個子代理都派出」 |
| CR-5 | 步驟 5 以 `## Standards` 與 `## Spec` 兩個標題呈現，「Do **not** merge or rerank findings」，結尾一行摘要 | 審查輸出文字 | 沒有 | C 的階段標記檢查：留言以「【審查】」開頭時要載入 `code-review`。README 寫結論「必須」寫成留言，程式只在有留言且有標記時檢查，不要求一定要留言 |
| CR-6 | 「Report ... Under 400 words」兩個子代理的字數與引用規格行 | 子代理回報 | 沒有 | 無程式 |

### 3. 缺口

能直接做成檢查：

- CR-4：在載入 `code-review` 之後，要求在同一個對話看到兩次派工（用 `assignments.jsonl` 或 `dispatch` 判斷紀錄的描述欄位）。
- CR-5：要求 PR 或票上有一則「【審查】」留言，內含 `## Standards` 與 `## Spec` 兩個標題。掛在 C 的關票或開 PR 檢查點。
- 把 CI3 的 ai-review 改成必要檢查，或另外加一個檢查，查 PR 上有 ai-review 留言。現在它是 `continue-on-error: true`，不是必要檢查。

沒有可觀察證據：

- CR-1 到 CR-3、CR-6：讀取與探索只在對話內。可要求審查輸出的開頭列出固定點、規格來源、標準來源檔。

### 4. 做完時應該更新的東西

- 原檔沒有要求更新任何東西。輸出是一份報告。

## pr

原檔：`engineering/pr/SKILL.md`。`CREDITS.md` 只是來源說明，沒有步驟，未列入。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。描述是「Use when writing a PR body.」。
- 專案：`runIn` 是「工作對話」。
- 上層：`ask-matt`：「It's model-invoked, so the agent reaches for it whenever it writes a PR.」`implement` 與 `implement-spec` 開 PR 時使用。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| PR-1 | 「Use this template for writing the PR body」（先載入 skill 再寫本文） | 載入紀錄與 `gh pr create` 的時間 | 只查載入 | C 的 `pr` 檢查點：`gh pr create` 前載入 `pr`。K 的 `checkImplement` 比對載入時間與 `pr-create` 紀錄的時間。不檢查建立當下的 `--body` 內容 |
| PR-2 | 範本 `## Summary`、`## Evidence`、`## Merge Danger`，加 `**Door:**` 與 `**Blast Radius:**` 欄位 | PR 本文標題與欄位 | 有，查做了什麼 | `completion-checks.mjs` 的 `checkPrBody`（同時要求專案加的「驗收條件對照」章節）。限制：只在指派 skill 是 `pr` 時執行。指派 `implement` 時不查本文（README 步驟查證表與 `checkImplement` 一致） |
| PR-3 | 「Skip all preambles and keep prose brief. Use the user's domain language from `GLOSSARY.md`.」 | PR 本文 | 沒有 | CI3 的提示詞有 `_Avoid_` 與繁體中文項目，涵蓋 PR 本文，但它不是必要檢查，結果也不是確定性的 |
| PR-4 | Summary「Pick the smallest view that makes the key point clear.」 | Summary 章節內容 | 沒有 | `checkPrBody` 只查標題存在 |
| PR-5 | Evidence「Show a before and after.」，執行證據要「Show the exact test that now fails and passes, using pseudocode」 | Evidence 章節內容 | 沒有 | 標題存在查得到，內容不查。R2 的紅綠測試紀錄與本文沒有比對 |
| PR-6 | Merge Danger「**Door:** <one-way or two-way>」，「**Blast Radius:** <one-word description>」 | 欄位的值 | 沒有 | `checkPrBody` 用 `/\*\*Door:\*\*/` 只查欄位存在，不查值是 one-way 或 two-way，也不查 Blast Radius 是一個詞 |

### 3. 缺口

能直接做成檢查：

- PR-2：把 `checkPrBody` 也掛在指派 `implement` 的工人（收工時對報告的 PR 編號跑 `checkPrBody`）。這是最常用的路徑，現在完全沒查本文。
- PR-1：在 C 的 `pr` 檢查點讀 `--body` 或 `--body-file`，開 PR 當下就檢查章節。
- PR-6：`Door` 值必須是 `one-way` 或 `two-way`；`Blast Radius` 後面只有一個詞。
- PR-5：Evidence 章節非空，且含「Before」與「After」。
- PR-3：對 PR 本文跑 `_Avoid_` 詞比對（確定性）。

沒有可觀察證據：

- PR-4：視圖是否「最小」需要判斷。

### 4. 做完時應該更新的東西

- 原檔要求：PR 本文。沒有其他。
- 原檔沒有要求：關聯票的狀態、進度試算表與儀表板、設計圖冊、demo、ADR、術語表。

## handoff

原檔：`productivity/handoff/SKILL.md`。

### 1. 誰啟動

- 原檔：`disable-model-invocation: true`，有 `argument-hint`。
- 專案：`runIn` 是「主對話」。D 的 `mainOnlySkills` 會擋下把 `handoff` 派給工人。
- 上層：`ask-matt` 步驟 2 的 `prototype` 分支用 `handoff` 往返。也可在階段邊界使用。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| HO-1 | 「Save to the temporary directory of the user's OS (`$TMPDIR`, else `/tmp`...) - not the current workspace.」 | 交接檔的位置 | 沒有 | 無程式。專案實際把交接檔放在 repo 外的共用筆記與 `docs/handover/`，與原檔不同 |
| HO-2 | 「Include a "suggested skills" section in the document」 | 交接檔的章節 | 沒有 | 無程式 |
| HO-3 | 「Do not duplicate content already captured in other artifacts」，用路徑或網址引用 | 交接檔內容 | 沒有 | 無程式 |
| HO-4 | 「Redact any sensitive information, such as API keys, passwords」 | 交接檔內容 | 沒有 | 無程式。repo 是公開的，但交接檔放在 repo 外 |
| HO-5 | 「If the user passed arguments, treat them as a description of what the next session will focus on」 | 交接檔的重點 | 沒有 | 無程式 |

專案另有規則但沒有程式：README「規則」要求交接文件提到未合併 PR 時寫分支名稱、最新 commit 編號與 CI 狀態。`skill-map.json` 的 `artifacts` 有「交接文件」，負責 skill 是 `handoff`，但沒有程式使用這一項（`grep artifacts` 只有 `verifier.mjs` 的同名變數）。

### 3. 缺口

能直接做成檢查（有證據，沒檢查）：

- HO-2：交接檔必須有「suggested skills」章節。
- HO-4：對交接檔跑祕密掃描（金鑰樣式、`password`、`token=`）。
- 專案規則：交接檔提到 PR 編號時，每個編號旁必須有分支、commit 與 CI 狀態。
- HO-1：在專案的交接位置有規則時，檢查檔案確實在規定位置，並把偏離原檔的決定寫進 README。

沒有可觀察證據：

- HO-3、HO-5：「不重複」與「依參數調整」需要判斷。

### 4. 做完時應該更新的東西

- 原檔沒有要求更新任何東西。它要求引用而不是複製其他產出物。
- 此專案的規則：MEMORY.md 有「交接時移到頂層並封存前任」等條目，那是另一套流程，原檔沒有要求。

## research

原檔：`engineering/research/SKILL.md`。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。
- 專案：`runIn` 是「子代理」，`reportRequired` 是 `true`。
- 上層：獨立 skill（`ask-matt`「Standalone」）。原文：「The file it produces is something to take *into* the main flow at `/grill-with-docs`」。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| RE-0 | 「Spin up a **background agent** to do the research, so you keep working while it reads.」 | Agent 派工（是否背景執行不被記錄） | 沒有 | D 只在派工發生時查格式、報告位置與票的前置條件。主控自己在對話裡查資料不會觸發任何檢查 |
| RE-1 | 「Investigate the question against **primary sources**」，「Follow every claim back to the source that owns it.」 | 報告的引用 | 沒有 | `CHECKLISTS` 沒有 `research`。README 標「靠主控看」 |
| RE-2 | 「Write the findings to a single Markdown file, citing each claim's source.」 | 報告檔 | 沒有 | D 的 `parseReportLocation` 只查派工指令有「報告位置：<絕對路徑>」，不查檔案存在，也不查引用。README 標「查得到（只記錄）」，但程式沒有留任何紀錄，我判為沒有 |
| RE-3 | 「Save it where the repo already keeps such notes; match the existing convention」 | 報告檔的位置 | 沒有 | `parseReportLocation` 只要求路徑以 `/` 或 `~/` 開頭，不查是否在共用筆記資料夾，即使訊息文字這樣寫 |

專案另加的檢查（不是原檔步驟）：D 的 `checkPreconditions`：`research` 派工必須有票號，票或上層票是地圖或規格（`precondition-not-under-map-or-spec`）。

### 3. 缺口

能直接做成檢查：

- RE-2：工人回報時，報告位置的檔案必須存在、副檔名 `.md`、至少有一個 URL 或檔案路徑引用。可掛在 K，並新增 `research` 的 `CHECKLISTS` 項目。
- RE-3：報告位置必須在共用筆記之下。
- RE-1：統計報告中每個「說法」旁有來源的比例。需要判斷，但可以先查「來源」章節或引用數量。

沒有可觀察證據：

- RE-0：主控是否選擇自己查而不是派背景代理，沒有證據。可要求派工指令或報告寫「來源類型：一手」之類欄位，但是否一手需要看人。

### 4. 做完時應該更新的東西

- 原檔要求：「Save it where the repo already keeps such notes」。
- 原檔沒有要求：更新票、進度試算表與儀表板、設計圖冊、demo、ADR、術語表。

## prototype

原檔：`engineering/prototype/SKILL.md`、`LOGIC.md`、`UI.md`。三份都讀了。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。
- 專案：`runIn` 是「工作對話或子代理」。
- 上層：獨立 skill，也是主流程步驟 2 的分支。原文：「**`/prototype`** to answer the question with throwaway code」，前後用 `handoff` 銜接。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| PT-1 | 「Identify which question is being answered」，選邏輯或畫面分支，不確定時「state the assumption at the top of the prototype」 | 原型檔頂端的說明 | 沒有 | `CHECKLISTS` 沒有 `prototype` |
| PT-2 | 規則 1「Throwaway from day one, and clearly marked as such」，檔名讓人看出是原型 | 檔名與路徑 | 沒有 | 無程式 |
| PT-3 | 規則 2「Trivial to run」，一個指令或雙擊 HTML | 啟動方式 | 沒有 | 無程式 |
| PT-4 | 規則 3「No persistence by default」 | 原型程式 | 沒有 | 無程式 |
| PT-5 | 規則 4「Skip the polish. No tests」 | 沒有測試檔（反向證據） | 沒有 | 無程式 |
| PT-6 | 規則 5「Surface the state」，每次動作都顯示完整狀態 | 原型畫面 | 沒有 | 無程式 |
| PT-7 | 規則 6「commit it to a throwaway branch, out of main」 | `prototype/<name>` 分支 | 沒有 | 無程式。`ask-matt` 寫「kept as a **primary source** on a `prototype/<name>` branch out of main」 |
| PT-8 | 「leave a context pointer to that branch on the implementation issue. Capture the answer too」 | issue 上的留言 | 沒有 | 無程式。C 只看有階段標記的留言，原型的留言沒有標記 |
| PT-9 | 「The main branch keeps only the validated decision.」 | main 的差異不含原型檔 | 沒有 | 無程式。G 只查受保護檔案。畫面檔（`src/app/**/*.tsx`）的 commit 需要載入 `backoffice-ui`，那是偶然的相關 |
| PT-10 | LOGIC 步驟 1「write down what state model and what question you're prototyping」，放在可見的介紹 | 原型 HTML 的介紹 | 沒有 | 無程式 |
| PT-11 | LOGIC 步驟 2「Keep it pure: no DOM, no `document`, no button handlers reaching inside it.」 | 原型 HTML 的 script 區塊 | 沒有 | 無程式 |
| PT-12 | LOGIC 步驟 3 單一 HTML、領域用語、free-play 按鈕與每個情境一個分頁的導覽 | 原型 HTML | 沒有 | 無程式 |
| PT-13 | LOGIC 步驟 4「Send them the file, or open it for them.」 | 交付與回饋 | 沒有 | 無程式 |
| PT-14 | UI「Default to **3 variants**」，「cap there」（上限 5） | 變體數量 | 沒有 | 無程式 |
| PT-15 | UI「Variants must be **structurally different**」，「Sub-shape A」掛在既有路由 | 路由與變體元件 | 沒有 | 無程式 |
| PT-16 | UI 步驟 4 浮動切換列、`?variant=`、方向鍵、輸入框聚焦時不攔截 | 切換元件 | 沒有 | 無程式 |
| PT-17 | UI「Hidden in production builds: gate on `process.env.NODE_ENV !== 'production'`」 | 切換元件的條件 | 沒有 | 無程式。CI3 可能在審查時看到，但提示詞沒有此項 |
| PT-18 | UI 步驟 6 勝出者併入真頁面，其餘搬到拋棄分支 | 差異與分支 | 沒有 | 無程式 |

專案另加的檢查（不是原檔步驟）：D 的 `checkPreconditions`：`prototype` 派工必須有票號，票或上層票是地圖或規格。

### 3. 缺口

能直接做成檢查：

- PT-7、PT-9：收工時查 `git branch -a` 有 `prototype/<名稱>`，並且 main 與該分支的差異不含原型路徑（路徑含 `prototype`）。
- PT-8：查實作 issue 有一則留言含 `prototype/<名稱>` 分支名。
- PT-17：對原型 diff 掃 `NODE_ENV` 判斷。
- PT-5：原型 diff 不含 `*.test.*`。
- PT-2：原型檔名或路徑含 `prototype`。
- 新增 `prototype` 的 `CHECKLISTS` 項目，集中放這些檢查。

沒有可觀察證據：

- PT-1、PT-3、PT-4、PT-6、PT-10 到 PT-16、PT-18：品質判斷。部分可由 HTML 結構掃描輔助（例如 PT-10 看有沒有「問題」段落，PT-11 看純模組區塊有沒有 `document`），其他要靠人看。

### 4. 做完時應該更新的東西

- 原檔要求：「Fold any validated decision into the real code」。原型放到拋棄分支，在實作 issue 留指標，答案寫在 issue 或 commit。UI 分支：「drop the losing variants and the switcher from main」。
- `to-spec` 與 `to-tickets` 原檔都有例外：原型產生的程式片段可以放進規格或票，並註明來自原型。
- 原檔沒有要求：進度試算表與儀表板、設計圖冊、demo、ADR、術語表。

## grilling

原檔：`productivity/grilling/SKILL.md`。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。
- 專案：`runIn` 是「主對話」，階段是「定案」。D 擋下把它派給工人。
- 上層：`grill-with-docs`、`grill-me`、`triage`、`wayfinder`、`improve-codebase-architecture` 都在內部執行它（`ask-matt`：「`/triage`, `/wayfinder` and `/improve-codebase-architecture` all run it internally」）。主流程步驟 1。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| GR-1 | 「Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**」 | 對話中的提問 | 沒有 | 無程式 |
| GR-2 | 「Ask the whole frontier in one round: number each question and give your recommended answer. Then wait for the user's answers」 | 對話中的編號問題與建議 | 沒有 | 無程式 |
| GR-3 | 提問格式「`❓ **Q1** - **<question title>**`」與「`➡️ <your recommended answer>`」 | 提問訊息的格式 | 沒有 | 無程式。使用者全域規則禁用 emoji，格式改成「**Q1**」與「建議：」。檢查要比對改寫後的格式 |
| GR-4 | 「Word each question so "yes" accepts your recommended answer.」 | 提問文字 | 沒有 | 無程式 |
| GR-5 | 「Recompute the frontier and ask the next round.」 | 後續提問 | 沒有 | 無程式 |
| GR-6 | 「Finding _facts_ is your job, never the user's」，查事實用子代理 | Agent 派工 | 沒有 | D 看得到派工，但不知道用途 |
| GR-7a | 「The session is done when the frontier is empty」 | 結論寫成票上的「【定案】」留言（專案規則） | 只查載入 | C 的 `decideCheckpoints`：留言以「【定案】」開頭時，發出者必須載入 `grilling` 或 `grill-with-docs`。不要求一定要寫留言（沒有標記的留言放行）。另 D 的 `checkPreconditions`：派 `to-spec` 給工人時，票要有「【定案】」留言或掛在地圖下（查留言存在，不查內容） |
| GR-7b | 「Do not act on it until the user confirms you have reached a shared understanding.」 | 使用者的確認訊息 | 沒有 | 無程式。F5 的 `[skip-flow]` 只處理放行，不處理確認 |

### 3. 缺口

能直接做成檢查：

- GR-7a：關票與開 PR 前、派 `to-spec` 前，要求有「【定案】」留言，並且內文有「已與使用者確認」之類的欄位（與 GR-7b 合併）。
- GR-3：掃主控的訊息，含 `**Q1**` 與「建議：」格式，且只在有載入 `grilling` 時才要求。
- GR-6：比對派工的描述與「查事實」意圖。需要判斷，可先掃描派工指令的「skill：none，理由」是否含「查」。

沒有可觀察證據：

- GR-1、GR-2、GR-4、GR-5：追問品質只在對話內。可讓「【定案】」留言列出每個決策與使用者的回答，再抽查數量。
- GR-7b：使用者確認在對話內。

### 4. 做完時應該更新的東西

- 原檔沒有要求更新任何東西，並明說確認前不要動手。
- 專案規則：結論寫成「【定案】」留言（C 的階段標記），原檔沒有要求。
- 原檔沒有要求：術語表、ADR（那是 `domain-modeling` 與 `grill-with-docs` 的工作）。

## domain-modeling

原檔：`engineering/domain-modeling/SKILL.md`、`GLOSSARY-FORMAT.md`、`ADR-FORMAT.md`。三份都讀了。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。
- 專案：`runIn` 是「主對話或工作對話」。
- 上層：`grill-with-docs` 驅動它（`ask-matt`：「It's the active discipline `/grill-with-docs` drives to keep `GLOSSARY.md` a clean glossary」）。專案另規定立地圖前要載入它（`completion-checks.mjs` 的 `WAYFINDER_PREREQS`）。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| DM-0 | 「Create files lazily: only when you have something to write.」 | 檔案是否存在 | 沒有 | 無程式 |
| DM-1 | 「When the user uses a term that conflicts with the existing language in `GLOSSARY.md`, call it out immediately.」 | 對話 | 沒有 | 無程式 |
| DM-2 | 「When the user uses vague or overloaded terms, propose a precise canonical term.」 | 對話 | 沒有 | 無程式 |
| DM-3 | 「stress-test them with specific scenarios」 | 對話 | 沒有 | 無程式 |
| DM-4 | 「check whether the code agrees. If you find a contradiction, surface it」 | 對話 | 沒有 | 無程式 |
| DM-5 | 「When a term is resolved, update `GLOSSARY.md` right there. Don't batch these up」 | `GLOSSARY.md` 的 git 變更 | 只查載入 | G 的 `decideCommit`：commit 含 `GLOSSARY.md`、`CONTEXT.md` 時，要載入 `domain-modeling`。CI1 的 `ci-protected-check.mjs` 查 commit trailer 的 `Skill-Loaded`。不查內容與「定案當下就寫」 |
| DM-6 | 「`GLOSSARY.md` should be totally devoid of implementation details」，格式：Language 區、`_Avoid_`，每條一到兩句 | `GLOSSARY.md` 內容 | 沒有 | 無程式 |
| DM-7 | 「Only offer to create an ADR when all three are true」：難以回復、沒有脈絡會讓人意外、真實取捨 | ADR 檔 | 沒有 | 無程式 |
| DM-8 | ADR 格式：`docs/adr/` 依序編號 `0001-slug.md`，1 到 3 句 | ADR 檔 | 只查載入 | G：commit 含 `docs/adr/*.md` 時要載入 `domain-modeling`。不查編號與格式 |

### 3. 缺口

能直接做成檢查：

- DM-5：用 git log 比對「【定案】」留言時間與 `GLOSSARY.md` 變更時間，定案後 N 小時內沒更新就提醒。
- DM-6：掃 `GLOSSARY.md` 每條定義不超過兩句、含 `_Avoid_` 欄、不含檔案路徑。
- DM-8：新 ADR 的檔名必須是現有最大編號加一，內容不超過 N 字（或至少有標題與一段）。
- DM-7：ADR 本文必須有三個條件各一句的說明（可由專案自訂格式）。

沒有可觀察證據：

- DM-0 到 DM-4：挑戰與釐清只在對話內。可由 `grill-with-docs` 的收尾要求列出「本次定案的詞」，再比對 `GLOSSARY.md`。

### 4. 做完時應該更新的東西

- 原檔要求：「update `GLOSSARY.md` right there」。ADR 符合三個條件時寫入 `docs/adr/`。多脈絡時更新 `GLOSSARY-MAP.md`。
- 原檔沒有要求：進度試算表與儀表板、設計圖冊、demo。使用 `_Avoid_` 欄的既有文件與 issue 不會自動更新。

## diagnosing-bugs

原檔：`engineering/diagnosing-bugs/SKILL.md`。`scripts/hitl-loop.template.sh` 沒有讀（不是 `.md`，只在原檔最後一種手段提到）。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。描述：「Use when the user says "diagnose"/"debug this"」。
- 專案：`runIn` 是「工作對話或子代理」。
- 上層：`ask-matt` 的入口之一（「Something's broken」）。修完後「run **`/retro`** in the same session」。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| DB-0 | 「**Redact every secret first**: write `<REDACTED>` in its place.」 | 對話與留言內容 | 沒有 | 無程式 |
| DB-1 | 「read `GLOSSARY.md` (if it exists)... and check ADRs」 | 沒有 | 沒有 | 無程式 |
| DB-2 | 階段 1「you can name **one command** ... that you have **already run at least once**」，紅燈、確定性、快、可由 agent 執行 | Bash 指令（測試類可由 R2 記錄；curl 與腳本不記錄） | 沒有 | `CHECKLISTS` 沒有 `diagnosing-bugs`。README 步驟查證表也標靠主控看 |
| DB-3 | 「When you genuinely cannot build a loop」要停下並列出嘗試過的做法 | 對話 | 沒有 | 無程式 |
| DB-4 | 階段 2「shrink the repro to the **smallest scenario that still goes red**」 | 縮減過程 | 沒有 | 無程式 |
| DB-5 | 階段 3「Generate **3–5 ranked hypotheses** before testing any of them」，「**Show the ranked list to the user before testing.**」 | 對話中的假設清單 | 沒有 | 無程式 |
| DB-6 | 階段 4「**Change one variable at a time.**」 | 除錯過程 | 沒有 | 無程式 |
| DB-7 | 階段 4「**Tag every debug log** with a unique prefix, e.g. `[DEBUG-a4f2]`」 | 程式差異中的 `[DEBUG-` 字串 | 沒有 | 無程式（`grep "DEBUG-"` 在 `scripts/` 與 `.github/` 沒有相關檢查） |
| DB-8 | 階段 5「Write the regression test **before the fix**, but only if there is a **correct seam**」，「Watch it fail」 | R2 的 `test` 紀錄順序 | 沒有 | 紀錄存在（`test-run-lib.mjs`），但沒有 `diagnosing-bugs` 項目使用它（README 也說明「沒有檢查表使用它」） |
| DB-9 | 「If no correct seam exists, that itself is the finding. Note it.」 | 回報文字 | 沒有 | 無程式 |
| DB-10 | 階段 6「Original repro no longer reproduces (re-run the Phase 1 loop)」 | 迴路指令的再次執行 | 沒有 | 無程式 |
| DB-11 | 階段 6「All `[DEBUG-...]` instrumentation removed (`grep` the prefix)」 | 差異不含 `[DEBUG-` | 沒有 | 無程式 |
| DB-12 | 階段 6「The hypothesis that turned out correct is stated in the commit / PR message」 | commit 或 PR 本文 | 沒有 | 無程式 |

### 3. 缺口

能直接做成檢查：

- DB-7、DB-11：掃 diff，工作中允許 `[DEBUG-`，commit 與 PR 的最終 diff 不得含它。
- DB-8：新增 `diagnosing-bugs` 的 `CHECKLISTS` 項目，要求「測試先失敗後通過」（沿用 `checkImplement` 的 `redThenGreen`）。
- DB-10：最後一次測試或迴路指令的結果為通過。
- DB-12：PR 本文或 commit 訊息含「假設」或「Hypothesis」段落。
- DB-2：要求回報寫出迴路指令，並且該指令在 R2 的紀錄中存在。

沒有可觀察證據：

- DB-0、DB-1、DB-3 到 DB-6、DB-9：只在對話內。DB-5 可要求把排序假設寫到票上的留言。

### 4. 做完時應該更新的東西

- 原檔要求：commit 或 PR 訊息寫正確的假設。移除 `[DEBUG-...]`。刪除拋棄式原型。回歸測試通過，或記錄沒有接縫的事實。
- 原檔沒有要求：關票、進度試算表與儀表板、設計圖冊、demo、ADR、術語表。
- `ask-matt` 的建議：修完後跑 `retro`。找不到好接縫時用 `improve-codebase-architecture`。這是建議，不是步驟。

## codebase-design

原檔：`engineering/codebase-design/SKILL.md`、`DEEPENING.md`、`DESIGN-IT-TWICE.md`。三份都讀了。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。
- 專案：`skill-map.json` 沒有這一項，所以沒有 `runIn`。
- 上層：`tdd`（介面形狀有疑問時）與 `improve-codebase-architecture`（`ask-matt`：「`/codebase-design` (below) is the bench you design the chosen one on」）。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| CD-1 | 「Use these terms exactly: don't substitute "component," "service," "API," or "boundary."」 | 設計文字的用詞 | 沒有 | 無程式 |
| CD-2 | 「When designing an interface, ask」：能否減少方法、簡化參數、藏更多複雜度 | 沒有 | 沒有 | 無程式 |
| CD-3 | 原則：刪除測試、「The interface is the test surface」、「One adapter means a hypothetical seam. Two adapters means a real one.」 | 設計文字 | 沒有 | 無程式 |
| CD-4 | 可測試性：接收依賴、回傳結果、小的表面積 | 程式碼 | 沒有 | 無程式 |
| CD-5 | DESIGN-IT-TWICE 步驟 1「write a user-facing explanation of the problem space」並立即進入步驟 2 | 對話 | 沒有 | 無程式 |
| CD-6 | DESIGN-IT-TWICE 步驟 2「Spawn 3+ sub-agents in parallel」，各自不同限制，各輸出五項 | 三次以上 Agent 派工 | 沒有 | D 只查每次派工格式。`codebase-design` 不在對照表，派工寫 `skill：codebase-design` 會被擋成 `unknown-skill`（`evaluateDispatch`） |
| CD-7 | DESIGN-IT-TWICE 步驟 3「Present designs sequentially」，依 depth、locality、seam placement 比較，「give your own recommendation」 | 對話 | 沒有 | 無程式 |
| CD-8 | DEEPENING「classify its dependencies」：in-process、local-substitutable、remote but owned、true external | 設計文字 | 沒有 | 無程式 |
| CD-9 | DEEPENING「Don't introduce a port unless at least two adapters are justified」 | 設計文字、程式碼 | 沒有 | 無程式 |
| CD-10 | DEEPENING「Old unit tests on shallow modules become waste ... delete them.」 | 測試檔的刪除 | 沒有 | 無程式 |

### 3. 缺口

能直接做成檢查：

- 先把 `codebase-design` 加進 `skill-map.json`（`runIn`、`skillMd`），載入與派工才會被記錄。
- CD-6：被指派 `codebase-design` 的工人，收工時要求出現三次以上派工。
- CD-10：深化後的 PR 差異含被取代的舊測試刪除。

沒有可觀察證據：

- CD-1 到 CD-5、CD-7 到 CD-9：設計判斷，只能靠人看。

### 4. 做完時應該更新的東西

- 原檔要求：DEEPENING 的「replace, don't layer」：刪除被取代的舊單元測試。
- 原檔沒有要求：更新術語表、ADR、票的狀態、進度試算表與儀表板。

## wizard

原檔：`engineering/wizard/SKILL.md`。`template.sh` 沒有讀（不是 `.md`）。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。`ask-matt`：「Model-invoked, so the agent reaches for it the moment it hits a wall only you can pass.」
- 專案：`skill-map.json` 沒有這一項。
- 上層：獨立 skill（`ask-matt`「Standalone」）。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| WZ-1 | 步驟 1「Read the repo first, don't ask cold」，列出階段與每個值的來源、寫入處、是否機密，使用者可增刪排序 | 對話中的階段清單 | 沒有 | 無程式 |
| WZ-2 | 步驟 2「never invent steps that may not exist」，每個階段有可跟著做的路徑 | 對話與腳本內容 | 沒有 | 無程式 |
| WZ-3 | 步驟 3「Copy `template.sh` to the target path」，「Don't touch the library above the marker.」 | 腳本檔 | 沒有 | 無程式 |
| WZ-4 | 步驟 3「use `ask_secret` for anything secret」，「`confirm` before any irreversible action」 | 腳本內容 | 沒有 | 無程式 |
| WZ-5 | 步驟 4「`bash -n <script>`; run `shellcheck` if available」，「`chmod +x`」 | Bash 指令、檔案權限 | 沒有 | R2 不記錄這些指令 |
| WZ-6 | 步驟 4「Don't run it end-to-end yourself」，靜態對照每個 `set_secret` 名稱與 CI 的 `secrets.*` | 腳本與 `.github/workflows/` 的對照 | 沒有 | 無程式 |
| WZ-7 | 步驟 4「Tell the user how to run it. If it's a repeatable setup path, commit it and link it from the README」 | README 的連結 | 沒有 | 無程式 |

### 3. 缺口

能直接做成檢查：

- WZ-3：用雜湊比對腳本在 marker 以上的部分與 `template.sh` 相同。
- WZ-5：記錄 `bash -n` 與 `shellcheck` 的執行。
- WZ-6：用腳本抽出所有 `set_secret` 名稱與 workflow 的 `secrets.*`，比對兩邊集合。這是純靜態檢查，很容易做。
- WZ-7：commit 的 wizard 必須在 README 有連結。
- 先把 `wizard` 加進 `skill-map.json`。

沒有可觀察證據：

- WZ-1、WZ-2、WZ-4：階段內容正確性需要人看。

### 4. 做完時應該更新的東西

- 原檔要求：腳本預設「deleted when the job's done」。可重複使用的路徑要 commit，並從 README 連結。
- wizard 本身會寫 `.env` 與 GitHub secrets（`write_env`、`set_secret`）。這是它的執行結果，不是 skill 完成步驟。
- 原檔沒有要求：進度試算表與儀表板、設計圖冊、demo、ADR、術語表。

## writing-for-agents

原檔：`productivity/writing-for-agents/SKILL.md`、`SKILL-MECHANICS.md`。兩份都讀了。

### 1. 誰啟動

- 原檔：沒有 `disable-model-invocation`。描述：「Use when creating or editing skills, or modifying AGENTS.md or CLAUDE.md.」
- 專案：`runIn` 是「工作對話或子代理」。`retro` 的 `wraps` 含它。
- 上層：`retro` 載入它。使用者與其他 skill 也可引用它（`ask-matt`：「the reference for writing documents agents consume」）。

### 2. 步驟表

| 編號 | 步驟（原文片段） | 這一步留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|---|
| WA-1 | 「When the document you're writing is a skill, read [`SKILL-MECHANICS.md`]」 | 讀檔（不記錄，F1） | 沒有 | R1 只記 `SKILL.md` |
| WA-2 | Context pointers：說明材料是什麼並列出分支，「Front-load the leading word」，「One trigger per branch」 | 被編輯文件的描述與指標 | 沒有 | 無程式 |
| WA-3 | 「The two loads」：權衡 context load 與 cognitive load | 沒有（思考） | 沒有 | 無程式 |
| WA-4 | 資訊階層：步驟、文內參考、揭露式參考，「Progressive disclosure」 | 文件結構 | 沒有 | 無程式 |
| WA-5 | 「Every step ends on a **completion criterion**」 | 被編輯文件的每個步驟 | 沒有 | 無程式 |
| WA-6 | 「When to split」：依順序或依呼叫方式拆 | 文件結構 | 沒有 | 無程式 |
| WA-7 | Leading words：用既有概念詞取代冗句。Negation：「Prompt the **positive**」 | 文件文字 | 沒有 | 無程式 |
| WA-8 | Pruning：單一來源、環境是來源、檢查相關性、刪除 no-op 句，「delete the whole sentence」 | 文件差異 | 沒有 | 無程式 |
| WA-9 | SKILL-MECHANICS：選擇啟動方式，「set `disable-model-invocation: true`」時描述改成給人看的一行；router skill | SKILL.md 的 frontmatter | 沒有 | 無程式 |
| WA-10 | 描述「modifying AGENTS.md」：改檔前載入此 skill | `AGENTS.md` 的 git 變更 | 只查載入 | G 的 `decideCommit`：commit 含 `AGENTS.md` 時要載入 `writing-for-agents`（`skill-map.json` 的 `protectedFiles`）。CI1 查 trailer。`CLAUDE.md` 不在清單內。`.claude/skills/**/SKILL.md` 也不在清單內，所以編輯 skill 沒有保護 |

另外，`retro` 的完成檢查會查「載入過 `writing-for-agents`」（`CHECKLISTS.retro.requires`）。`retro` 不在這次盤點範圍。

### 3. 缺口

能直接做成檢查：

- WA-10：把 `.claude/skills/**/SKILL.md` 與專案內 skill 的 `*.md` 加進 `protectedFiles`，負責 skill 是 `writing-for-agents`。這是原檔描述的第一種觸發情境，目前完全沒有保護。
- WA-9：掃 SKILL.md 的 frontmatter。`disable-model-invocation: true` 時，`description` 必須是一行。
- WA-2：掃 `description` 長度與「Use when」開頭。
- WA-5、WA-8：可用簡單規則輔助（步驟沒有「完成」或「done when」、句子重複），但需要人判斷。

沒有可觀察證據：

- WA-1、WA-3、WA-4、WA-6、WA-7：判斷類。WA-1 可改成要求編輯 skill 時載入 `SKILL-MECHANICS.md`（要先讓 R1 認得它，或要求報告寫「已讀」）。

### 4. 做完時應該更新的東西

- 原檔沒有要求更新任何東西。
- 專案規則（不是原檔）：README「步驟查證表」說新增或改版 skill 時要更新那張表，`implement-steps-454.test.mjs` 檢查表有涵蓋對照表中的 skill。

## 沒有讀到的檔案與範圍說明

- `diagnosing-bugs/scripts/hitl-loop.template.sh`、`wizard/template.sh`：沒有讀。只讀 `.md` 檔。
- 各 skill 資料夾下的 `agents/` 子資料夾：沒有讀，也沒有確認內容。
- `engineering/pr/CREDITS.md`：看到檔名，沒有讀，因為只是來源說明。
- `verifier.mjs`：只讀檔頭與 `VERIFIED_SKILLS`，沒有讀全文。
- `dispatch-gate.test.mjs` 等所有 `*.test.mjs`：沒有讀。判斷以程式本體為準。
- `first-step-card.mjs`、`session-start-check.mjs`、`skip-flow.mjs`、`mark-worker.mjs`、`command-ops.mjs`、`lib.mjs` 的大部分：只讀與判斷有關的片段。
- `scripts/ci/pr-review.mjs`、`pr-review-core.mjs`：沒有讀。CI3 的描述依據 `pr-review.yml` 與 `.github/pr-review-prompt.md` 的前半。
- `docs/agents/pr-review.md`、`docs/agents/issue-tracker.md`：沒有讀。
- MEMORY.md 的各記憶檔：只讀索引（在指示的 context 中），沒有開啟各檔。「to-spec 與 to-tickets 由主控照 SKILL.md 做」一句引自索引，沒有查證該檔內容。
- `retro`、`wayfinder`、`grill-with-docs`、`ask-matt` 之外的其他 Matt skill（`triage`、`improve-codebase-architecture`、`teach` 等）：不在這次範圍，沒有讀。`wayfinder` 與 `grill-with-docs` 的 `SKILL.md` 沒有讀，所以「先後關係」中它們的內容只引自 `ask-matt`。
- 我沒有執行任何測試，也沒有查 `.claude/skill-flow-loads/` 的實際判斷紀錄，所以「現在有沒有檢查」全部來自程式碼靜態閱讀，沒有用真實紀錄驗證過這些檢查實際觸發的比率。
