# skill-flow：skill 對照表與檢查機制

這份文件說明 `skill-map.json` 與它旁邊的檢查程式。規格是 #298。文件只寫已合併進 `dev` 的行為，以程式為準。

## 目前狀態

總開關 `enforce` 目前是 `true`（`skill-map.json` 最上方的欄位）。閘門與完成檢查會擋下不合規的操作，CI 的受保護檔案檢查會讓 PR 失敗。

- #298 規劃的檢查程式都已合併進 `dev`：派工閘門、產出物閘門、檢查點閘門、完成檢查、commit 前檢查、CI 的受保護檔案檢查、驗收者、評估題比對程式、由程式交付 SKILL.md 全文、包裝 skill。`skill-flow-protected-files` 是 `dev` 的必要檢查。
- #373 打開開關前，用本機真實的判斷紀錄算過會擋下的操作。照規則做卻被擋下的一類（載入 `to-spec` 或 `wayfinder` 後建 issue）已修，之後沒有照規則做的操作被擋下。
- 只有明確的 `true` 會擋下。欄位缺少或寫成其他值，都當作 `false`。
- 出問題時把開關改回 `false`，見「打開與關閉」。

## 規則

這一節是主控與工人的規則。每個新對話都必須套用。

主控：

- 選 skill 時，查 `skill-map.json` 的 `skills`。每種產出物只有一個負責的 skill。
- 派工指令必須寫明 skill 名稱與 SKILL.md 位置。指令只給輸入：skill 名稱、票號、檔案位置、完成條件。
- 不要在派工指令裡重寫 skill 的做法。
- 對話開始時收到 `[skill-flow 警告]`，必須在第一則回覆轉述給使用者。
- 交接文件提到未合併的 PR 時，必須寫分支名稱、最新 commit 的編號與 CI 狀態。這三項會過期，所以寫下時間。
- 接手時，先用 `gh` 讀回交接文件提到的每個 PR 與票的狀態，以 GitHub 為準，再決定是否派工。

工人：

- 開工前必須先讀派工指令指定的 SKILL.md，並照全文做。
- 遇到需要使用者決定的問題，回報主控，由主控決定是否問使用者。

閘門的規則：

- 派工指令缺少 skill 名稱或 SKILL.md 位置時，派工閘門回傳缺少的項目。`enforce` 是 `false` 時只記錄。
- 「skill：」那一行可以用反引號包住名稱，也可以在同一行接句號與 SKILL.md 位置，程式只讀第一句的名稱。名稱可以帶外掛前綴（`mattpocock-skills:tdd`、`mattpocock-skills 的 tdd`）。測試在 `dispatch-parse-373.test.mjs`（#373），含真實的寫法。
- 派工被擋下時，訊息只給修正這一次需要的內容（#385）。每種訊息不超過 1,500 字元（`lib.mjs` 的 `MESSAGE_MAX`），超過時先刪判準。
  - 指令比對到某個 skill，但缺名稱或位置：列出這個 skill 的名稱、SKILL.md 位置與判準（對照表的 `criteria`）。主對話限定、缺報告位置、缺票號等違規也一樣。
  - 指令沒有 `skill：` 行：列出所有 skill 的名稱（只有名稱），並指向對照表（`skill-map.json`）。
  - skill 名稱不在對照表：列出最接近的名稱與所有 skill 的名稱（只有名稱）。
  - 每種訊息都保留缺少的項目、派工範本的位置（`dispatch-template.md`）與「`skill：none，理由`」的寫法。
  - 產出物閘門的擋下訊息（主控改程式碼、未載入負責 skill 就建 issue）同樣只列名稱，不列情境與位置。
- 主控、工作對話與子代理派出下一層時，同樣經過派工閘門（hook 在每一層都會執行）。決策紀錄的 `source` 欄位記下來源：`controller`、`worker` 或 `subagent`（`dispatch-roles.mjs`，#314）。
- 對照表的 `runIn` 標記每個 skill 的執行者：主對話、工作對話、子代理、CI。執行者只有主對話的 skill（`wayfinder`、`product-brainstorming`、`grilling`、`grill-with-docs`、`handoff`）派工時被擋下，派工指令不指名它們，要求留在主對話。
- 調研（對照表標了 `reportRequired` 的 `research`、`deep-research`）的派工指令必須有「報告位置：<絕對路徑>」。沒寫時被擋下。
- 工人遇到需要使用者決定的問題，把問題與建議寫在回報裡送回主控。範本在 `dispatch-template.md`。
- 工人回報完成時，完成檢查程式檢查產出物。涵蓋 `to-spec`、`to-tickets`、`wayfinder`、`implement`、`pr`、`retro`、`diagram-design`（內容見下方）。

## 詞彙

規格用到十一個 `GLOSSARY.md` 沒有的詞。術語表只放產品領域的詞，所以定義寫在這裡。

| 詞 | 定義 |
|---|---|
| 主控 | 直接與使用者對話的主對話。選 skill、派工、檢查結果、回報使用者。 |
| 工作對話 | 主控為一項工作開的獨立對話。有自己的 context 與完成檢查。 |
| 子代理 | 由 Agent 工具派出的代理。適合單一來源的查詢與不需要使用者參與的工作。 |
| 工人 | 工作對話與子代理的統稱。 |
| 對照表 | `skill-map.json`。唯一來源，含情境對應 skill、產出物對應負責的 skill、skill 對應 SKILL.md 位置，以及受保護的檔案清單。 |
| 產出物 | 一個 skill 負責產生的成品，例如規格 issue、PR 本文、`GLOSSARY.md`。 |
| 閘門 | 在操作發生前檢查條件的 hook 程式。條件不符時，回傳擋下加理由。 |
| 完成檢查表 | 每個 skill 對應的一組檢查項目，內容是查得到的產出物與必要的巢狀 skill。 |
| 驗收者 | 只拿到 SKILL.md 與產出物的全新子代理，用來檢查規格與拆票。輸入組裝與結果解析在 `verifier.mjs`。 |
| 評估題 | 20 到 30 則真實需求加兩個已知失敗案例，各標註必須用的 skill，用來量測選對 skill 的比率。比對程式是 `eval-runner.mjs`，題目放在 repo 外。 |
| 載入紀錄 | 程式在工人讀取 SKILL.md 或用 Skill 工具載入時寫下的紀錄。放在本機，每個對話一份，不納入版本控制。 |

## 對照表的欄位

`skill-map.json` 有下列頂層欄位：

- `enforce`：總開關。
- `skills`：每一項有 `name`、`scenario`（情境）、`artifact`（負責的產出物）、`triggers`（派工指令的比對樣式）、`skillMd`（SKILL.md 位置樣式）。有些項目另有 `stage`、`runIn`、`wraps`、`criteria`（判準，見下一節）。
- `artifacts`：每種產出物與它負責的 skill（`owner`）。
- `protectedFiles`：受保護的檔案清單與各自的負責 skill（`owner`，選填的 `alsoOwners` 是同樣可以負責的 skill，載入任一個即可）。commit 前檢查（`protected-gate.mjs`）與 CI 的受保護檔案檢查讀它。機制自己的關鍵檔案也在清單內（#391）：`AGENTS.md`（`writing-for-agents`）、CI 的 skill-flow workflow 檔與對照表（`implement` 或 `implement-spec`）。沒載入負責的 skill 就 commit 這些檔案，commit 前檢查擋下；使用者的 `[skip-flow]` 仍然放行。限制：CI 擋不住 PR 修改 workflow 檔本身，因為檢查由 workflow 檔執行；只有本機的 commit 前檢查擋得住。
- `checkpoints`：檢查點閘門的設定（階段標記、關票、開 PR、圖）。

`skillMd` 用樣式，`*` 代表單一層目錄名稱。外掛升版時不必改對照表。新增或改名 skill 時只改對照表。

## 選 skill 的判準

`criteria` 欄位寫兩個相近的 skill 怎麼分，與接續的下一步。主控選 skill 時，先看情境，兩個以上的 skill 都像時再看判準。#371 補了下列幾組：

| 情況 | 選這個 | 不選 |
|---|---|---|
| 使用者已給出決定，但還沒定案 | `grill-with-docs` | `to-spec` |
| 定案涉及領域用詞、要寫 `GLOSSARY.md` 或 ADR | `grill-with-docs` | `grilling` |
| 其餘的定案（不涉及領域用詞） | `grilling` | `grill-with-docs` |
| 成品或解釋內容要用到圖 | `diagram-design` | 只選 `eli5` |
| 圖要外行人看得懂 | `eli5` 與 `diagram-design` 都選 | 只選其中一個 |
| 只要圖，沒有要求給外行人看；圖是成品的一部分，讀者不熟該領域不算要求（#393） | 只選 `diagram-design` | `eli5` |
| 決策已經定案：使用者說已定案，或需求只是文件的寫法規則，不改產品行為、不涉及新詞（#393） | `to-spec` | `grilling`、`grill-with-docs` |
| 立完 `wayfinder` 地圖之後 | `to-spec` | `to-tickets` |

判準只在對照表寫一次，這張表是摘要。兩者不一致時，以 `skill-map.json` 為準。

比對樣式（`triggers`）只在派工指令沒有「skill：」行時使用。#371 依 2026-12-02 的真實派工指令校準六個誤中的樣式：

- `pr`：實作派工裡「用 `pr` skill 對 `dev` 開好 PR」是步驟，不是派工的目標。「開 PR」必須在行首，或前面有「請」「幫我」「負責」才觸發。
- `diagram-design`：需求類別清單裡的「要畫圖」不觸發。「畫圖」必須在行首，或前面有「請」「幫我」「負責」。
- `tdd`、`code-review`：實作派工列出的巢狀 skill 全文位置（寫在反引號或路徑裡）不觸發。
- `deep-research`：協調者讀自己的 `references` 檔路徑不觸發。
- `wayfinder`：「屬於 wayfinder 地圖 #336」是指地圖票，不觸發。
- `research`：需求類別清單裡的「要查法規」不觸發。

測試在 `map-criteria.test.mjs`，每個樣式都含一個原本誤中的真實句子。評估題與答案放在 repo 外，不進 repo。

## 已實作的檢查程式

| 程式 | 掛在哪個事件 | 作用 |
|---|---|---|
| `session-start-check.mjs`（#304） | SessionStart（`startup`、`resume`、`clear`） | 檢查對照表每個 SKILL.md 位置都找得到，包括包裝 skill 指向的原檔。找不到時，把警告放進開場內容。全部找得到時不輸出任何內容。 |
| `dispatch-gate.mjs`（#302） | PreToolUse（Agent、Task） | 派工指令符合某個 skill 的 `triggers` 時，檢查指令是否同時寫明 skill 名稱與 SKILL.md 位置。找不到 SKILL.md 時也回報。 |
| `load-recorder.mjs`（#302） | PostToolUse（Read、Skill） | 工人讀取對照表內的 SKILL.md，或用 Skill 工具載入時，寫一筆載入紀錄。 |
| `completion-gate.mjs`（#307） | Stop、SubagentStop，以及 SubagentHandback 的 PreToolUse | 工人回報完成時，依完成檢查表檢查產出物。 |
| `completion-checks.mjs`（#307） | 由 `completion-gate.mjs` 呼叫 | 完成檢查表。涵蓋的 skill 見下方。 |
| `checkpoint-gate.mjs`（#315） | PreToolUse（Bash、Edit、Write、MultiEdit、NotebookEdit） | 檢查結論留言的階段標記、關票、開 PR、合併 PR 前的 CI（#453，函式在 `merge-check.mjs`），以及圖的來源檔與匯出檔。設定在對照表的 `checkpoints` 欄位，函式在 `checkpoint-lib.mjs`。 |
| `artifact-gate.mjs`（#303） | PreToolUse（Bash、Edit、Write、MultiEdit、NotebookEdit） | 建 issue 前檢查發出者載入過 `issueCreateOwners` 其中一個 skill，主控自己改程式碼時擋下。 |
| `protected-gate.mjs`（#310） | PreToolUse（Bash） | `git commit` 前比對受保護檔案與載入紀錄，並把紀錄寫成 trailer（見 `COMMIT-RECORDS.md`）。 |
| `tool-run-recorder.mjs`（#384） | PostToolUse（Bash） | 工人用 python 執行 `self_check.py` 或 `verify_geometry.py` 時，寫一筆 `tool-run` 紀錄（檢查種類、檢查的 HTML、結果）。完成檢查用它判斷工人有沒有執行 `diagram-design` 的檢查。 |
| `mark-worker.mjs`（#314、#319） | SubagentStart | 標記工作對話、綁定指派、交付 SKILL.md 全文。 |
| `ci-protected-check.mjs`（#311） | CI（`.github/workflows/skill-flow-check.yml`） | 比對 PR 內每個 commit 的受保護檔案與 trailer。 |
| `skip-flow.mjs`（#312） | UserPromptSubmit | 使用者送出的提示含 `[skip-flow]` 時，寫一筆放行授權。其他事件含這個標記都不算。 |
| `skip-flow-stats.mjs`（#312） | 手動執行 | 列出 `[skip-flow]` 的使用次數。見下方。 |

hook 設定在 `.claude/settings.json`。這些 hook 與既有的重命令檢查並存。

### 完成檢查表的內容

- `to-spec`：規格 issue 必須有七個固定章節（`Problem Statement`、`Solution`、`User Stories`、`Implementation Decisions`、`Testing Decisions`、`Out of Scope`、`Further Notes`），並帶 `ready-for-agent` 標籤。
- `to-tickets`：每張票必須是來源 issue 的子 issue。票多於一張時，每張票必須帶原生阻擋關係。
- `wayfinder`（#308）：產出物必須有一個帶 `wayfinder:map` 標籤的地圖 issue，章節齊全，並呼叫過 `grilling` 與 `domain-modeling`（已有關閉的票時不要求）。
- `implement`（#308）：必須呼叫過 `tdd` 與 `code-review`。
- `pr`（#308）：PR 本文必須有 `Summary`、`Evidence`、`Merge Danger` 與「驗收條件對照」。
- `retro`（#308）：必須呼叫過 `writing-for-agents`，結論寫在票上的留言。
- `diagram-design`（#384）：必須呼叫過 `diagram-design`，而且載入紀錄查得到下列事實。
  - 工人執行過自我檢查（`self_check.py`）與幾何檢查（`verify_geometry.py`）。依 `tool-run` 紀錄判斷，只算同一個工人的紀錄。檢查對象是別的 HTML 時不算。最後一次結果有問題時，視為沒通過。缺哪一項，訊息就寫哪一項。
  - 報告寫出圖的來源檔（`.html`）與匯出檔（`.svg`、`.png` 或 `.pdf`）的位置，而且檔案存在。
  - 來源檔在 `docs/manual/` 時，來源檔必須含 `docs/agents/diagram-design/rent-cloud-admin.md` 的 Semantic roles 表（light 欄）至少 3 種顏色。這是間接判斷，程式查不到品牌設定檔是否已安裝，也查不到 skill 是否讀了它。設定檔或來源檔讀不到時不擋下。
  - 手寫腳本產生圖時沒有 `tool-run` 紀錄，所以被擋下。
- 工人的報告必須寫出產出物的編號，格式是「產出物：#編號」。`diagram-design` 例外，它的報告寫來源檔與匯出檔的位置。
- 工人的 skill 與來源 issue 取自指派紀錄（`assignments.jsonl`，由派工閘門寫入，見下方「指派紀錄與綁定」）。程式不讀環境變數。repo 固定是 `champagne5722/rent-poc`。
- 查不到指派時，完成檢查放行，並在 `completion.jsonl` 留一筆 `no-assignment` 紀錄。事件沒有 `agent_id`（例如主控自己的 Stop）時不記。
- 指派的 skill 是 `none` 時放行，不記錄。
- `enforce` 是 `true` 時，同一個工人最多被擋下 2 次，之後放行並記錄。

### 指派紀錄與綁定

派工通過時，派工閘門把一筆指派（skill、來源票號、起點）寫進 `assignments.jsonl`。工人啟動時，`mark-worker.mjs`（SubagentStart）把這個工人的 `agent_id` 綁到一筆指派。完成檢查用 `agent_id` 查綁定的指派。

- 綁定依先後順序：`agent_id` 綁到最早一筆未綁定、且派工者 `session_id` 相同的指派。
- 這是已知限制。2026-12-02 的真實紀錄只確認 SubagentStart 事件帶 `agent_id`、`session_id`、`agent_type`。子代理的 `session_id` 與派工的主控相同，`agent_type` 多半相同（例如 `general-purpose`），所以沒有欄位能對應到某一次派工。同一個主控連續派多個工人，且工人的啟動順序與派工順序不同時，指派可能綁反。
- SubagentStart 事件是否帶 prompt、description 或 `tool_use_id` 之類的欄位，目前沒有資料。`mark-worker.mjs` 現在把事件的欄位名稱（不含內容）記進 `subagent-starts.jsonl`。看到有可比對的欄位時，再改成依欄位比對。
- 工人在 worktree 內時，主控的派工 hook 以主要工作目錄為根，指派寫在主要工作目錄的 `.claude/skill-flow-loads/`。工人的 hook 以 worktree 為根。綁定與查詢因此先找 worktree 自己的資料夾，再找主要工作目錄的資料夾（`sharedLogDirs`）。綁定紀錄寫在指派所在的資料夾。
- 工人的載入紀錄（`<session_id>.jsonl`）與其他紀錄仍寫在 hook 執行處的資料夾。

### 檢查點與階段標記（#315）

沒有產出物的 skill（`grilling`、`product-brainstorming`、框架分析、`code-review`、`retro`）只在對話裡產出。每個階段結束時，結論必須寫成票上的一則留言，留言必須以階段標記開頭。

| 階段 | 標記 | 載入下列任一個 skill 才能寫 | 可略過 |
|---|---|---|---|
| 定案 | `【定案】` | `grilling`、`grill-with-docs` | 否 |
| 對打收斂 | `【對打收斂】` | `product-brainstorming` | 是 |
| 套框架 | `【套框架】` | `think`、`jtbd`、`blue-ocean`、`bmc` | 是 |
| 審查 | `【審查】` | `code-review` | 否 |
| 回顧 | `【回顧】` | `retro` | 否 |

- 落點是票上的一則留言（`gh issue comment`，或 `gh api` 對 `issues/<n>/comments` 的 POST）。
- 沒有階段標記的留言放行，判斷紀錄留一筆 `no-stage-marker`。主控的狀態留言屬於這一類。
- 方向已確定時，得略過套框架與對打收斂。留言以 `【略過：<階段>】` 開頭並寫出理由，此時不要求載入 skill。其他階段不能略過。
- 關票前，必須載入 `wayfinder`、`implement`、`implement-spec`、`code-review` 其中之一。
- 開 PR 前，必須載入 `pr`。
- 圖的來源檔或匯出檔（對照表 `protectedFiles` 中由 `diagram-design` 負責的樣式）被 Edit 或 Write 修改前，必須載入 `diagram-design`。成品或解釋內容用到圖，必須用 `diagram-design`。`eli5` 與它互補。
- 載入以發出者自己為準，子代理不能借主控的載入。`enforce` 是 `false` 時只記錄。

### 合併前的 CI 檢查（#453）

這個 repo 的規則是「CI 全過且能合併才合併」。檢查點閘門在合併 PR 之前，用 `gh pr checks` 查這個 PR 的檢查狀態。審查由 CI 執行，所以這一步同時確保審查做過。

- 檢查的操作：`gh pr merge`，以及 `gh api` 對 `repos/<o>/<r>/pulls/<n>/merge` 的 PUT。一個指令含多個操作時，合併的那一個同樣被檢查。
- 判斷用 `gh pr checks --json` 的 `bucket` 欄位。`fail` 與 `cancel` 算失敗，`pending` 算還在跑或排隊，全部擋下，訊息列出檢查名稱。`pass` 與 `skipping` 算通過。沒有任何檢查時算完成。
- 2026-12-03 的真實情況：測試、靜態檢查與映像檔建置都通過，只有彙總工作 `check` 在佇列裡排隊。這種狀態被擋下。
- 查不到時放行：沒有網路、`gh` 出錯、輸出不是預期的 JSON、逾時。判斷紀錄的原因是 `ci-unknown`，動作是 `note`。`gh` 逾時是 6 秒（環境變數 `SKILL_FLOW_MERGE_TIMEOUT_MS` 可改），小於 hook 的 10 秒上限，所以逾時仍留得下紀錄。只有合併指令才呼叫 `gh`，一般的 Bash 指令不受影響。
- `gh pr merge --auto` 與一般合併用同一套判斷。`dev` 的分支保護只把 `skill-flow-protected-files` 設成必要檢查，自動合併在它通過後就合併，不等測試、`check`、`ai-review`。所以檢查還沒全部完成或有失敗時擋下，訊息說明要等 CI 全部跑完再合併。`--disable-auto` 不算合併。
- 使用者在提示寫 `[skip-flow]` 時，放行下一個被擋下的操作，用法同其他檢查點。
- 每一次判斷留一筆紀錄（`type` 是 `checkpoint`，`checkpoint` 是 `merge`）。`reason` 是 `ci-incomplete`（`block`）、`ci-complete`（`allow`）、`ci-unknown`（`note`）。`npm run skill-flow:gate-stats` 算得到。紀錄不含指令全文與檢查名稱。
- 限制：在本機合併再直接推送到 `dev` 的做法不經過這個檢查，因為閘門只看 `gh` 的合併指令。分支保護是 GitHub 的設定，不在這個閘門的範圍。
- `enforce` 維持 `true`。

### 閘門在真實工作方式下的判斷（#372）

- 載入紀錄跨資料夾：產出物閘門與檢查點閘門查載入時，先查 hook 執行處的資料夾，再查主要工作目錄的資料夾（`sharedLogDirs`，在 worktree 內才有第二個）。載入仍以發出者自己為準：同一個 `agent_id`（主控沒有 `agent_id`），子代理不能借主控的載入。
- 一個 Bash 指令切成陳述（`command-ops.mjs`）：以分號、`&`、`|`、換行、括號與 `$(` 為界，引號內、反斜線之後與 heredoc 內文不切。`cd`、變數指定與 heredoc 之後的操作都找得到。
- 每個受檢查的操作（留言、關票、開 PR、建 issue）各檢查一次，各留一筆判斷紀錄，包括放行的（`reason` 是 `loaded`）。紀錄有 `op_index` 與 `op_count`。指令裡沒有受檢查的操作時不記。指令有任一操作被擋下，整個指令被擋下。
- 內文用檔案傳入（`--body-file`）時，程式讀該檔案判斷階段標記。相對路徑以指令內最近的 `cd` 為準。同一個指令先用 heredoc 寫檔再傳入時，用 heredoc 的內容。內文是變數或檔案讀不到時放行，留 `body-unreadable`。
- 載入紀錄讀不到（檔案存在但讀取失敗）時放行，留 `load-log-unreadable`。檔案不存在算沒載入。
- 程式出錯、讀不到對照表時放行，留 `errors.jsonl`。
- CI 的受保護檔案檢查用 `git archive` 從 PR 的 base（`dev`）取 `scripts/hooks/skill-flow`，執行 base 的檢查程式與對照表，不用 PR 分支的版本。base 取不到時失敗，不退回 PR 的版本。輸出會寫「PR 修改了檢查程式：是或否」。限制：PR 仍能修改 workflow 檔本身，要防住需要分支保護或 CODEOWNERS。
- 測試 `gate-fixes.test.mjs` 在 `enforce` 是 `true` 的條件下證明三條主控路徑放行（載入 `to-tickets` 後建 issue、載入四個 skill 之一後關票、照派工範本寫的派工指令），也證明反例被擋下。

### 由程式交付 SKILL.md 全文（#319）

工人啟動時，`mark-worker.mjs`（SubagentStart）綁定指派後，呼叫 `skill-deliver.mjs`，用 `hookSpecificOutput.additionalContext` 把派工指令寫的 skill 的 SKILL.md 全文交給工人。

- 只處理派工指令有 `skill：` 行的指派。`skill：none` 與沒有 `skill：` 行的派工不交付，派工指令維持原樣。
- 交付不受 `enforce` 控制，因為它不擋下任何操作。
- 內容用起訖標記框起來：`===== skill-flow 程式交付開始：<skill>（...）=====` 到 `===== skill-flow 程式交付結束：<skill> =====`。標記以外的文字不是程式加的。
- 官方文件規定 `additionalContext` 每個欄位上限 10,000 字元。整段文字（含標記與標頭）超過上限的 skill，只給位置並要求先讀。因為標記占約 150 字元，SKILL.md 超過約 9,800 字元就退回位置，`backoffice-ui` 目前屬於這一類。
- 多個 skill 依指派順序放入，放不下的退回位置。
- SKILL.md 找不到、讀不到或對照表壞掉時，派工不受影響，工人照派工指令的位置自己讀。
- 程式交付時寫一筆載入紀錄：`via` 是 `hook-inject`，`delivered_by` 是 `program`，與工人自己讀取（`via` 是 `read`）分開。產出物閘門與完成檢查認得這筆紀錄。
- 另寫一筆 `skill-deliveries.jsonl`，欄位有 skill、結果（`delivered`、`too-large`、`not-found`、`read-error`、`unknown-skill`）、路徑與字元數。所有紀錄不含 SKILL.md 內文。
- 限制：指派與工人依先後順序綁定（見上一節）。同時派多個工人且啟動順序與派工順序不同時，全文可能交給錯的工人。
- 選用 SubagentStart 注入，沒有改寫派工指令的 `prompt`。原因：文件明載 SubagentStart 能注入 `additionalContext`，而 PreToolUse 的 `updatedInput` 改寫 Agent 工具的 `prompt`，文件沒有說明，也沒有真實資料。

### 包裝 skill（#306）

`wayfinder` 與 `grill-with-docs` 在外掛裡設了不讓模型自動呼叫的旗標，主控用 Skill 工具叫不到。專案在 `.claude/skills/` 放同名的包裝 skill，不設旗標，也不複製原檔內文。

- 對照表的 `wrapperMd` 欄位寫包裝檔位置，`skillMd` 仍是外掛原檔的樣式（不含版本號）。
- 包裝檔不帶權限設定，也不在載入時執行指令。它要求先用 Glob 找到原檔並用 Read 讀全文，多個版本並存時讀最新的一份。讀取會記進載入紀錄。
- 原檔找不到時，必須停下回報，不憑記憶做。開場檢查（`session-start-check.mjs`）也檢查包裝檔與原檔。
- 用 Skill 工具載入包裝 skill，或讀包裝檔，都算載入了它包的 skill（`wayfinder`、`grill-with-docs`），閘門照常判斷。

### 紀錄與出錯時的行為

- 載入紀錄放在 `.claude/skill-flow-loads/`，每個對話一份 `<session_id>.jsonl`。判斷紀錄在同一個資料夾，檔名是 `<session_id>.decisions.jsonl`。這個資料夾已列入 `.gitignore`。
- 程式出錯、讀不到對照表、逾時或找不到腳本時，本機一律放行，並在 `errors.jsonl` 留一筆紀錄。逾時時無法留紀錄。
- 紀錄只記事件頂層的欄位名稱，不記內容。
- 派工閘門的每一筆判斷紀錄多存兩項（#389）：`parsed_skills` 是程式從 `skill：` 那一行解析出的 skill 名稱清單，`skill_line` 是那一行的原文，超過 200 字元時截斷。派工指令沒有 `skill：` 行時，`parsed_skills` 是空陣列，`skill_line` 是 `null`。紀錄不存派工指令的其他內容。閘門誤判時，用這兩項看出指令寫了什麼，不必找回提示全文。
- 照規則寫了 skill 的派工放行時，派工閘門也留一筆判斷紀錄（`reason` 是 `skill-ok`，`action` 是 `allow`），統計指令才算得出放行次數。

### 閘門統計指令（#390）

用來看各閘門擋下與放行的次數，例如決定唯讀的代理類型要不要免寫 `skill：` 行。指令只讀判斷紀錄（`<session_id>.decisions.jsonl`），只統計，不改紀錄。

```text
npm run skill-flow:gate-stats -- [--dir <資料夾>]... [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json]
```

- 預設讀主要工作目錄與其下各 worktree 的 `.claude/skill-flow-loads/`。
- `--dir` 可重複，加讀其他資料夾，例如封存在 repo 外的筆記資料夾。每個資料夾本身與往下三層內的判斷紀錄都會讀。同一個檔案從多個路徑讀到只算一次。
- `--since` 與 `--until` 用 `ts` 的日期限定範圍，含頭含尾。範圍外的筆數另外列出。
- 輸出分兩部分：各閘門（`dispatch`、`artifact`、`checkpoint`、`commit-gate`）的次數，以及依原因代碼、來源、代理類型分組的次數。每組有四種次數：`block` 擋下、`warn` 開關關閉時本會擋下而只記錄、`allow` 放行、`note` 放行並留註記。
- 來源是 `controller`、`worker`、`subagent` 或 `unknown`。派工紀錄直接有來源，產出物紀錄取自 `role`，其餘紀錄有 `agent_id` 時算 `subagent`，否則是 `unknown`。
- 壞掉或格式不符的行略過並計數，指令不中斷，結束碼一律是 0。
- 輸出只含閘門、原因代碼、來源、代理類型與次數。不含提示內容、`skill_line` 與個資。字串欄位只留英數字與 `_.:-`。
- 派工閘門的放行次數只算 `skill-ok`（照規則寫了 skill）與 `none-with-reason`。#389 之前的紀錄沒有 `skill-ok`，所以舊紀錄的派工放行次數偏低。

### 緊急出口 `[skip-flow]`

- 只有使用者親自送出的提示算數。程式用事件 `UserPromptSubmit` 的 `prompt` 欄位判斷。模型寫的文字、工具輸入與輸出、檔案內容都是別的事件，含這個標記也不放行。
- 子代理的回報、其他對話的訊息與背景工作的通知，送達時也是沒有 `agent_id` 的 `UserPromptSubmit`。真實事件的欄位與使用者親自輸入時完全相同：`cwd`、`hook_event_name`、`permission_mode`、`prompt`、`prompt_id`、`scratchpad_dir`、`session_id`、`session_title`、`transcript_path`。欄位分辨不出來，所以程式再看 `prompt` 的包裝標記：開頭是 `Another Claude session sent a message`、`[SYSTEM NOTIFICATION` 或 `<system-reminder>`，或任何位置有 `<agent-message`、`<cross-session-message`、`<task-notification` 標籤，就判為轉送的訊息。
- 判為轉送的訊息含標記時，不寫授權，在 `.skip-flow.jsonl` 留一筆 `skip-flow-ignored`（原因 `relayed-message`）。這類訊息也不會讓使用者先前沒用掉的授權失效。
- 限制：這個判斷靠包裝標記。標記改版時判斷會失效，出現未辨識的包裝時必須更新 `skip-flow.mjs` 的 `RELAY_PATTERNS`。使用者自己貼上這些標記時，程式不授權，使用者必須重新輸入。hook 實際收到的 `prompt` 內容是否與主控看到的包裝相同，沒有取得提示內容佐證，只有上面的欄位紀錄。
- 反引號包住的 `[skip-flow]` 不算，方便使用者在說明文字裡討論這個標記。
- 授權放行「下一個被擋下或警告的操作」，用掉就失效。使用者送出下一則提示時，沒用掉的授權也失效。
- 子代理的操作（事件有 `agent_id`）不消耗授權。工作對話是獨立的對話，使用者在那個對話寫標記。
- 已接上的閘門：派工閘門、產出物閘門、檢查點閘門、commit 檢查。完成檢查不接。
- commit 檢查放行時，commit 帶 `Skill-Flow-Pass: skip-flow <路徑>`（見 `COMMIT-RECORDS.md`）。
- 紀錄在 `.claude/skill-flow-loads/<session_id>.skip-flow.jsonl`，不記提示全文。
- 統計：`npm run skill-flow:skip-stats`。加 `-- --git <範圍>` 可數 commit 上的放行行，加 `-- --since YYYY-MM-DD` 限定日期，加 `-- --json` 輸出 JSON。

## 未完成的項目

#298 規劃的程式都已合併，`enforce` 已打開。建 issue 的負責 skill 是 `to-spec`（規格 issue）、`to-tickets`（實作票）、`wayfinder`（地圖與地圖的子票），寫在對照表的 `issueCreateOwners`。載入其中任一個後建 issue 放行。只載入 `grilling` 或 `domain-modeling` 就建 issue，照設計擋下。

已知限制：

- 指派與工人依先後順序綁定（見「指派紀錄與綁定」）。
- 評估題的題目放在 repo 外，由使用者增修。
- 在沒有這些 hook 的舊分支或舊 worktree 內建立的 commit 沒有 trailer。`enforce` 是 `true` 時，CI 的受保護檔案檢查會擋下動到受保護檔案的這類 PR。處理方式是先把分支併上 `dev`，在有 hook 的環境重新建立那些 commit。#373 重放最近 40 個合併的 PR，擋下的 12 個都是這一類。

## 打開與關閉

- 打開：把 `skill-map.json` 的 `enforce` 改成 `true`，同步改 `docs.test.mjs` 的預期值、本文件的「目前狀態」與 `AGENTS.md` 的 Skill 對照表一節，合併進 `dev`。#373 已打開。
- 關閉：把 `skill-map.json` 的 `enforce` 改回 `false` 並合併。合併後所有閘門與完成檢查回到只記錄。其他檔案不必改。
- 只有 `skill-map.json` 一個來源。hook 與 CI 每次執行都重讀它，不必重新安裝。
- 檢查程式自己出錯、讀不到對照表、逾時、找不到腳本時，一律放行並在 `errors.jsonl` 留一筆紀錄，與 `enforce` 的值無關。CI 的受保護檔案檢查是例外：它自己出錯時，`enforce` 是 `true` 就讓 PR 失敗。
- 每個 hook 在 `.claude/settings.json` 都設了逾時。逾時由 Claude Code 終止行程，視為放行。

## 被擋下時怎麼處理

`enforce` 是 `true` 時，閘門回傳擋下與訊息。訊息寫出缺的項目、該 skill 的判準（對照表的 `criteria`）與對照表。

1. 照訊息補上缺的項目，再重做同一個操作。缺 skill 就讀完 SKILL.md 或用 Skill 工具載入。派工指令缺名稱或位置就補寫。
2. 補不了、或認為擋錯時，把操作、訊息與理由回報主控。主控決定是否問使用者。
3. 使用者確認放行時，由使用者在自己的提示寫 `[skip-flow]`（見「緊急出口」），放行下一個被擋下的操作。模型自己寫這個標記不算。
4. 完成檢查最多擋同一個工人 2 次，之後放行並記錄。
5. 擋錯的案例建議開 issue 記錄，供修正對照表或閘門。

## 測試

單元測試放在同一個資料夾，檔名是 `*.test.mjs`。執行 `npm run test:scripts`。

執行測試的 hook 腳本時，必須帶 `SKILL_FLOW_LOG_DIR` 指向暫存目錄，測試不寫進 repo 的 `.claude/skill-flow-loads/`。跑完 `npm run test:scripts` 後，那個資料夾必須沒有新檔案或新內容。
