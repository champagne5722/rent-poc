# skill-flow：skill 對照表與檢查機制

這份文件說明 `skill-map.json` 與它旁邊的檢查程式。規格是 #298。文件只寫已合併進 `dev` 的行為，以程式為準。

<!-- first-step-card:start -->
## 流程第一步卡

收到新需求時，依序回答下面的問題。第一個答「是」的，就用它對應的第一個 skill。

1. 先查既有的地圖：`wayfinder:map` 標籤的 issue，包含它的「Out of scope」段。
2. 東西壞了嗎？例如檢查擋錯、測試失敗或不穩定、行為和預期不同。是：`diagnosing-bugs`，修好後在同一個對話跑 `retro`。
3. 有地圖涵蓋這件事嗎？是：照地圖上的決策票做。
4. 沒有地圖涵蓋，而且範圍大、決策多、一個對話放不下嗎？是：`wayfinder` 立地圖。
5. 既有地圖把這件事列在範圍外嗎？是：另立地圖，第一步用 `wayfinder`。
6. 範圍小，使用者已給出定案的決定嗎？是：`to-spec`。派給工人前，定案必須寫在票上（「【定案】」留言）或票屬於地圖；沒有票也沒有地圖時，主控在主對話做。
7. 範圍小，決策還沒定案嗎？是：涉及領域用詞用 `grill-with-docs`，其餘用 `grilling`。
8. 已有規格，要拆票嗎？是：`to-tickets`。
9. 已有票，要動手做嗎？是：`implement`。
10. 立完地圖之後，下一步是 `to-spec`，不是 `to-tickets`。
11. 都不像或不確定時，查 `skill-map.json` 的情境與 `criteria`。
<!-- first-step-card:end -->

## 目前狀態

總開關 `enforce` 目前是 `true`（`skill-map.json` 最上方的欄位）。閘門與完成檢查會擋下不合規的操作，CI 的受保護檔案檢查會讓 PR 失敗。

- #298 規劃的檢查程式都已合併進 `dev`：派工閘門、產出物閘門、檢查點閘門、完成檢查、commit 前檢查、CI 的受保護檔案檢查、驗收者、評估題比對程式、由程式交付 SKILL.md 全文。`skill-flow-protected-files` 是 `dev` 的必要檢查。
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
- 每個對話從地圖與票讀起。狀態以 GitHub 為準，不讀也不寫跨對話的文件。
- `handoff` 只在主對話執行，主控得啟動，用途限四種情況，派工指令不指名它。
- 誰啟動哪個 skill、主控在什麼情況停下來找使用者，寫在 `docs/agents/workflow.md` 的「分工」，這裡不重複。
- 開場內容的旗標警告列出 skill 時，重套之前改讀這些 skill 的原檔全文做事。主控不自己執行重套指令，除非使用者要求。細節在「旗標與重套指令」。

工人：

- 開工前必須先讀派工指令指定的 SKILL.md，並照全文做。
- 遇到需要使用者決定的問題，或只有使用者能做的步驟，回報主控，由主控決定是否問使用者。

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
- 對照表的 `runIn` 標記每個 skill 的執行者：主對話、工作對話、子代理、CI。執行者只有主對話的 skill（`wayfinder`、`product-brainstorming`、`grilling`、`grill-with-docs`、`wizard`、`handoff`）派工時被擋下，派工指令不指名它們。前五個要求留在主對話。`wizard` 留在主對話的原因：它帶使用者做只有使用者能做的步驟。`handoff` 只在主對話執行，主控得啟動，用途限四種情況，對照表用 `outputLocation`（系統的暫存目錄）記下產出位置。
- 調研（對照表標了 `reportRequired` 的 `research`、`deep-research`）的派工指令必須有「報告位置：docs/research/<檔名>.md」，值是 repo 的 `docs/research/` 下的相對路徑，不含 `..`（#629）。沒寫時被擋下。絕對路徑、家目錄開頭的路徑、其他資料夾的路徑與佔位文字也被擋下，訊息寫出正確的寫法。
- 調研、原型與規格的派工必須掛在地圖或規格底下（#574，見「派工的前置檢查」）：`research`、`deep-research`、`prototype` 必須有票號，票或它的上層票必須是地圖或規格。`to-spec` 必須有票號，票或它的上層票必須是地圖，或票有「定案」階段標記的留言。不符合時被擋下，訊息說明新的範圍先用 `wayfinder` 立地圖。
- 工人遇到需要使用者決定的問題，或只有使用者能做的步驟時，把問題與建議寫在回報裡送回主控。範本在 `dispatch-template.md`。
- 工人回報完成時，完成檢查程式檢查產出物。涵蓋 `to-spec`、`to-tickets`、`wayfinder`、`implement`、`pr`、`retro`、`diagram-design`（內容見下方）。

## 詞彙

規格用到十四個 `GLOSSARY.md` 沒有的詞。術語表只放產品領域的詞，所以定義寫在這裡。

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
| 評估題 | 20 到 30 則真實需求加兩個已知失敗案例，各標註必須用的 skill，用來量測選對 skill 的比率。比對程式是 `eval-runner.mjs`，題目放在 repo 外的 `${XDG_DATA_HOME:-$HOME/.local/share}/rent-poc/skill-eval`。 |
| 載入紀錄 | 程式在工人讀取 SKILL.md 或用 Skill 工具載入時寫下的紀錄。放在本機，每個對話一份，不納入版本控制。 |
| 旗標 | Matt 寫在 skill 檔頭的 `disable-model-invocation: true`。設了旗標的 skill 不在主控的 skill 清單裡，主控與子代理也不能用 Skill 工具啟動它。 |
| 需求的決定 | 產品要做什麼的決定。例如 `wayfinder` 的決策票與追問時的每一題。由使用者回答，主控不替使用者回答。 |
| 技術的確認 | 怎麼做的確認。例如 `to-spec` 的測試接縫、`to-tickets` 的拆法與阻擋關係。由主控決定，並列在交給使用者的證明裡。 |

### 規格 #658 的詞彙（#662）

規格 #658 再加十五個詞。定義照規格「詞彙」表。

| 詞 | 定義 |
|---|---|
| 證明 | 使用者指定要看的東西，用來驗證一項工作有沒有做對。 |
| 檢查 | 由程式執行、不通過就擋下的判斷。 |
| 出錯 | 只指兩種：沒有正確使用該用的工具。做完沒有交對證明（沒交、過期、內容和使用者定過的決定不符）。 |
| 出錯紀錄 | 每次出錯屬於哪一類、加了哪道檢查、同一類有沒有再發生。 |
| 證明登記表 | 列出使用者要看的每一種證明，以及它從哪裡產生、什麼時候必須更新。 |
| 過期 | 證明比它的來源舊。每一種證明的條件寫在證明登記表。 |
| 來源 | 主控能當依據的地方。只有 GitHub 的票與規格、repo、暫存目錄的交接文件。 |
| 共用筆記 | repo 外的資料夾。已停用，不是來源。 |
| 設計圖冊 | 高層設計圖這項證明的成品。只放使用者說要放的定案的圖。 |
| 定案的圖 | 使用者確認過、並登記了依據哪些決定的圖。分成放圖冊與不放圖冊兩種。 |
| 草案 | 還沒經使用者確認的圖或畫面。掛在決策票上，不是成品。 |
| 選項圖 | 提問時用來並列方案的圖。使用者回答後作廢。 |
| 決定查核 | 規格或設計圖交給使用者之前，由一個看不到主控對話的代理，拿使用者定過的決定對照產出。 |
| 查核報告 | 決定查核的產出。只有三類：漏了、多了、不符。它是證明登記表的一列。 |
| skill 機制線 | 做這份規格與它的票的那些對話。它不是固定的一個對話。 |

「證明登記表」與「過期」的定義句是規格 #658 照 #604 的規則寫的，#604 沒有給定義句。

決定查核與驗收者不同，兩者不互換：

- 驗收者看 skill。它只拿到 SKILL.md 與產出物，檢查規格與拆票有沒有照那個 skill 的做法。依據是完成檢查表。
- 決定查核看使用者的決定。它拿到產出與整個範圍的決定，看不到主控的對話，找出漏了、多了、不符。依據是使用者定過的決定。
- 驗收者的結果是通過或不通過。決定查核的結果是查核報告，主控必須逐條處理。

## 對照表的欄位

`skill-map.json` 有下列頂層欄位：

- `enforce`：總開關。
- `checks`：每道檢查的狀態，見「新檢查的共用做法」。沒登記的檢查是「只記錄」。
- `flagSkills`：旗標名單，15 個 skill 的名稱。開場檢查與重套指令都讀它，見「旗標與重套指令」。
- `skills`：每一項有 `name`、`scenario`（情境）、`artifact`（負責的產出物）、`triggers`（派工指令的比對樣式）、`skillMd`（SKILL.md 位置樣式）。有些項目另有 `stage`、`runIn`、`wraps`（內含的 skill）、`criteria`（判準，見下一節）。`handoff` 另有 `startedBy`（啟動者）與 `outputLocation`（產出位置）。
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
| 新的大範圍、還沒有地圖（#573） | `wayfinder` | `to-spec`、`to-tickets` |
| 既有地圖把這件事列在範圍外（#573） | 另立地圖，用 `wayfinder` | 沿用舊地圖 |
| 立完 `wayfinder` 地圖之後 | `to-spec` | `to-tickets` |
| 決策已定案，要派 `to-spec` 給工人（#580） | 定案寫在票上（以「【定案】」開頭的留言），或票屬於一張地圖。沒有票也沒有地圖時，主控在主對話做 `to-spec`，不派工 | 沒有票也沒有地圖就派給工人 |

判準只在對照表寫一次，這張表是摘要。兩者不一致時，以 `skill-map.json` 為準。

比對樣式（`triggers`）只在派工指令沒有「skill：」行時使用。#371 依 2026-12-02 的真實派工指令校準六個誤中的樣式：

- `pr`：實作派工裡「用 `pr` skill 對 `dev` 開好 PR」是步驟，不是派工的目標。「開 PR」必須在行首，或前面有「請」「幫我」「負責」才觸發。
- `diagram-design`：需求類別清單裡的「要畫圖」不觸發。「畫圖」必須在行首，或前面有「請」「幫我」「負責」。
- `tdd`、`code-review`：實作派工列出的巢狀 skill 全文位置（寫在反引號或路徑裡）不觸發。
- `deep-research`：協調者讀自己的 `references` 檔路徑不觸發。
- `wayfinder`：「屬於 wayfinder 地圖 #336」是指地圖票，不觸發。
- `research`：需求類別清單裡的「要查法規」不觸發。

測試在 `map-criteria.test.mjs`，每個樣式都含一個原本誤中的真實句子。評估題與答案放在 repo 外的 `${XDG_DATA_HOME:-$HOME/.local/share}/rent-poc/skill-eval`，不進 repo。位置寫在 `docs/agents/environment.md`。

## 旗標與重套指令

依據是 #698 的【定案】留言，規格是 #699。旗標的定義見「詞彙」。

### 旗標名單

- 名單在對照表的 `flagSkills`，是唯一來源。名單改版時只改那一處。
- 目前 15 個 skill：`ask-matt`、`grill-with-docs`、`wayfinder`、`to-spec`、`to-tickets`、`implement`、`implement-spec`、`retro`、`triage`、`improve-codebase-architecture`、`to-questionnaire`、`handoff`、`wait-what`、`grill-me`、`teach`。
- `setup-matt-pocock-skills` 不在名單。它的旗標保留，由使用者手動啟動。
- 名單外的 skill 與外掛的其他資料夾（例如 `in-progress`），重套指令不碰。

### 開場檢查（#704）

- 開場檢查在位置檢查之外，加一項旗標檢查。它對名單內每個 skill 的每個已安裝外掛版本讀檔頭，找出仍有旗標的檔案。
- 有旗標時，警告放進開場內容，與位置警告同一則。警告列出 skill 名稱與外掛版本，並附上重套指令。
- 主控必須在第一則回覆把警告轉述給使用者。
- 重套之前，主控改讀 skill 原檔全文做事，工作不停。
- 主控不自己執行重套指令，除非使用者要求。重套改的是 repo 以外的外掛檔案。
- 全部乾淨時不輸出任何內容。一個外掛版本都找不到時，沿用位置警告，不另外警告旗標。
- 內容上限是 9,000 字元。超過時截斷，並寫出未列出的筆數。出錯時結束碼仍是 0。

### 重套指令（#700）

```text
npm run skill-flow:reapply-flags
npm run skill-flow:reapply-flags -- --check
```

- 指令掃外掛快取目錄內 `mattpocock-skills` 每個已安裝的版本，找名單內每個 skill 的 `SKILL.md`。
- 指令只刪檔頭 frontmatter 內、值為 `true` 的 `disable-model-invocation` 那一行。其餘位元組不變。
- 檔案沒有旗標時不寫入，重複執行的結果相同。旗標的值不是 `true` 時不處理。
- frontmatter 沒有結尾的 `---` 時，指令不修改該檔，列為錯誤。
- `--check` 不修改任何檔案，只列出仍有旗標的檔案。
- 結束碼：0 表示乾淨或已處理。1 表示 `--check` 發現旗標。2 表示有錯誤或不認得的參數，錯誤優先於 1。
- 輸出逐個 skill 列出結果：已拿掉、本來就沒有、找不到。
- 環境變數 `SKILL_FLOW_HOME` 覆寫預設的家目錄，測試用它指向暫存目錄。
- 指令只寫外掛快取目錄，那個目錄在 repo 之外。
- 規格 #699 合併後，主控執行一次重套指令，把輸出放進證明。這個例外只限第一次。

### 使用者的驗證步驟

重套之後，依序做：

1. 執行 `npm run skill-flow:reapply-flags -- --check`。預期結束碼是 0。
2. 開新對話。預期主控的 skill 清單有 `mattpocock-skills:to-tickets` 等 15 個 skill。
3. 請主控用 Skill 工具載入 `mattpocock-skills:to-tickets`。預期載入成功，沒有 `disable-model-invocation` 的錯誤。

### 改用做法 B 的條件

- 做法 A 是直接修改本機的外掛檔案，加開場檢查與重套指令。目前採用做法 A。
- 做法 B 是使用者自己的一份 Matt 外掛複本，更新由使用者決定。
- 做法 A 的試驗不成功時，改用做法 B。試驗不成功有兩種情況。第一種，步驟 1 的結束碼是 0，但步驟 2 的 skill 清單缺少名單內的 skill。第二種，步驟 3 的載入失敗。
- 做法 B 不在 #699 的範圍。要做時另開票。
- 外掛更新蓋回旗標，但重套指令能拿掉時，不改用做法 B。
- 「讀原檔全文算載入」與「程式交付全文給工人」兩個機制先保留。撐過一次外掛更新後，再決定要不要拿掉。

## 已實作的檢查程式

| 程式 | 掛在哪個事件 | 作用 |
|---|---|---|
| `session-start-check.mjs`（#304） | SessionStart（`startup`、`resume`、`clear`、`compact`） | 檢查對照表每個 SKILL.md 位置都找得到，包括 `wraps` 欄位列的內含 skill 的原檔。另檢查旗標（#704）：對照表 `flagSkills` 名單內 skill 的每個已安裝版本，檔頭不能有 `disable-model-invocation: true`。檔頭仍有旗標時，警告列出 skill 名稱與版本。警告附上重套指令 `npm run skill-flow:reapply-flags`。位置警告與旗標警告合成同一則，總長不超過 9,000 字元。有問題時，把警告放進開場內容。全部乾淨時不輸出任何內容，一個外掛版本都找不到時不另外警告旗標。 |
| `dispatch-gate.mjs`（#302） | PreToolUse（Agent、Task） | 派工指令符合某個 skill 的 `triggers` 時，檢查指令是否同時寫明 skill 名稱與 SKILL.md 位置。找不到 SKILL.md 時也回報。 |
| `load-recorder.mjs`（#302） | PostToolUse（Read、Skill） | 工人讀取對照表內的 SKILL.md，或用 Skill 工具載入時，寫一筆載入紀錄。 |
| `completion-gate.mjs`（#307） | Stop、SubagentStop，以及 SubagentHandback 的 PreToolUse | 工人回報完成時，依完成檢查表檢查產出物。 |
| `completion-checks.mjs`（#307） | 由 `completion-gate.mjs` 呼叫 | 完成檢查表。涵蓋的 skill 見下方。 |
| `checkpoint-gate.mjs`（#315） | PreToolUse（Bash、Edit、Write、MultiEdit、NotebookEdit） | 檢查結論留言的階段標記、關票、開 PR、合併 PR 前的 CI（#453，函式在 `merge-check.mjs`），以及圖的來源檔與匯出檔。設定在對照表的 `checkpoints` 欄位，函式在 `checkpoint-lib.mjs`。直接推送到 `dev` 另由 S2-04（#680，函式在 `push-dev-checks.mjs`）檢查。合併 PR 前，改到決策紀錄的 PR 另由 S2-06（#682，函式在 `adr-spread-checks.mjs`）查擴散清單，所有 PR 另由 S2-10（#1364，函式在 `review-checks.mjs`）查目前的內容有沒有獨立審查的紀錄。操作放行時，另在階段的邊界提示對話太長（R-06，#676，見「檢查表」）。 S2-11（#1365）在同一個閘門擋下不符清單的 shadcn 指令（`shadcn-guard.mjs`）。 |
| `atlas-gate.mjs`（#666） | PreToolUse（Bash） | 關票前跑 S1-08、S1-09，`git commit` 前跑 S1-10。三道檢查的判斷在 `atlas-checks.mjs`，狀態在對照表的 `checks`，試跑用的模組是 `atlas-check-s1-08.mjs`、`atlas-check-s1-09.mjs`、`atlas-check-s1-10.mjs`。其他指令直接放行，不留紀錄。 |
| `stop-lib.mjs`、`stop-checks.mjs`、`proof-checks.mjs`（#668） | Stop（經 `completion-gate.mjs`） | 主控結束回合的共用入口 `runStopChecks`：每道檢查交給 `runCheck`，同一個回合最多擋 2 次，`[skip-flow]` 放行一次。檢查清單在 `stop-checks.mjs`，S1-06 的判斷在 `proof-checks.mjs`，試跑模組是 `proof-check-s1-06.mjs`。R-04（#673）的判斷在 `diagram-draft-checks.mjs`，試跑模組是 `diagram-draft-check-r04.mjs`。S2-09（#686）的判斷在 `error-log-checks.mjs`，試跑模組是 `error-log-check-s2-09.mjs`。 |
| `artifact-gate.mjs`（#303） | PreToolUse（Bash、Edit、Write、MultiEdit、NotebookEdit） | 建 issue 前檢查發出者載入過 `issueCreateOwners` 其中一個 skill。建帶 `wayfinder:map` 標籤的地圖 issue 時，另查 `wayfinder` 的前置 skill（#575）。主控自己改程式碼時擋下。 |
| `protected-gate.mjs`（#310、#1304） | PreToolUse（Bash） | `git commit` 前比對受保護檔案與載入紀錄，並把紀錄寫成 trailer（見 `COMMIT-RECORDS.md`）。查每個 commit 真正提交的資料夾，不查對話的目錄（見「commit 前的檢查看實際提交的資料夾」）。 |
| `commit-ops.mjs`（#1304） | 函式庫 | 找出指令裡的每個 `git commit` 與 `git add`，算出各自在哪個資料夾執行與要插入 trailer 的位置。 |
| `tool-run-recorder.mjs`（#384、#454） | PostToolUse（Bash）、PostToolUseFailure（Bash） | 工人用 python 執行 `self_check.py` 或 `verify_geometry.py` 時，寫一筆 `tool-run` 紀錄（檢查種類、檢查的 HTML、結果）。#454 起另記測試、型別檢查與 `gh pr create`（`test-run-lib.mjs`）。指令結束碼不是 0 時，Claude Code 送的是 PostToolUseFailure，所以兩個事件都掛。完成檢查用這些紀錄判斷工人做過什麼。 |
| `tool-gate.mjs`（#664、#667） | PreToolUse（不設 matcher，涵蓋全部工具，含 MCP 工具） | S1-01：每次工具呼叫都放行並留一筆紀錄。S1-02：輸出工具表有 `checks` 欄的工具另查圖的來源檔。見「輸出工具表」。R-05（#674）：`AskUserQuestion` 另查題目與選項在票上。 |
| `mark-worker.mjs`（#314、#319） | SubagentStart | 標記工作對話、綁定指派、交付 SKILL.md 全文。 |
| `ci-protected-check.mjs`（#311） | CI（`.github/workflows/skill-flow-check.yml`） | 比對 PR 內每個 commit 的受保護檔案與 trailer。 |
| `skill-approval.mjs`（#1366） | CI（`skill-flow-tests` 跑 `skill-approval-1366.test.mjs`），手動 `npm run skills:check` | 第三方 Skill 的內容必須和 `.claude/skill-approvals.json` 核可的相同：逐檔雜湊、每個資料夾都分類，並查載入時自動執行的指令與預先核准的指令（只列可以的寫法，其餘一律算）。檔案清單來自 git。判斷表、更新步驟與沒有檢查的範圍見 `docs/agents/third-party-skills.md`。只讀檔，不連網路。 |
| `skip-flow.mjs`（#312） | UserPromptSubmit | 使用者送出的提示含 `[skip-flow]` 時，寫一筆放行授權。其他事件含這個標記都不算。 |
| `skip-flow-stats.mjs`（#312） | 手動執行 | 列出 `[skip-flow]` 的使用次數。見下方。 |
| `decision-audit-input.mjs`（#684） | 手動執行 | 組出決定查核的輸入，見「決定查核的輸入」。它不是檢查，不擋任何操作。 |

hook 設定在 `.claude/settings.json`。這些 hook 與既有的重命令檢查並存。

### 完成檢查表的內容

- `to-spec`：規格 issue 必須有七個固定章節（`Problem Statement`、`Solution`、`User Stories`、`Implementation Decisions`、`Testing Decisions`、`Out of Scope`、`Further Notes`），並帶 `ready-for-agent` 標籤。
- `to-tickets`：每張票必須是來源 issue 的子 issue。票多於一張時，每張票必須帶原生阻擋關係。
- 報告的票號寫法（#658），`to-spec`、`to-tickets`、`wayfinder`、`implement`、`pr`、`retro` 共用。認得 `#659`、`issues/659`、`pull/659` 與範圍「#659 到 #690」。範圍的連接詞只有這七個：`到`、`至`、`~`、`～`、`-`、`U+2013`、`U+2014`，後面的 `#` 可省略。後兩個是兩種長橫線。範圍必須由小到大。範圍必須少於 500 張，否則不展開。報告有「產出物：」行時，只取所有這類行。不看全文，也不只看第一行。來源票號一律排除。這些行扣掉來源後沒有編號時擋下。訊息寫明「產出物：」行只有來源票。訊息要求把建立的票號寫在該行，並給例子「產出物：#659 到 #690」。報告沒有任何票號時也擋下。
- `wayfinder`（#308）：產出物必須有一個帶 `wayfinder:map` 標籤的地圖 issue，章節齊全，並呼叫過 `grilling`（`grill-with-docs` 也算）與 `domain-modeling`（已有關閉的票時不要求）。這組前置 skill 與建地圖 issue 前的檢查共用同一份定義（`WAYFINDER_PREREQS`，#575）。
- `implement`（#308、#454）：必須呼叫過 `tdd` 與 `code-review`。#454 起另查三件事，依 `tool-run` 紀錄判斷，不採用工人的自述。
  - 查得到工人執行過測試，而且最後一次測試通過。
  - 派工指令同時指定 `tdd` 時，查得到「先有一次失敗的測試執行，之後有一次通過」。
  - 報告寫出的編號必須是 PR（`產出物：#編號`），開 PR 前必須載入過 `pr`。有 `gh pr create` 的紀錄時，比對載入時間與開 PR 的時間。
  - 報告寫的編號在 GitHub 上查不到 PR 時擋下：GitHub 回 404 時訊息是「報告寫的 PR 不存在」，編號是 issue 時訊息是「是 issue，不是 PR」。查詢本身出錯（`gh` 出錯、沒有網路、逾時、非 404 的錯誤）不是沒開 PR，一律放行並在 `errors.jsonl` 留紀錄。
  - 票只改文件時，報告寫「沒有可測試的變更：<理由>」（理由至少 4 個字），程式不查測試與 `tdd`，放行並在 `completion.jsonl` 留一筆 `release-note`。PR 與 `pr` 的檢查仍然要做。
  - 派工指令的 `skill：` 有多個時，只要含 `implement` 就以 `implement` 檢查。
  - 缺哪一步，擋下訊息就寫哪一步與怎麼補。同一個工人最多被擋下 2 次。
- `pr`（#308）：PR 本文必須有 `Summary`、`Evidence`、`Merge Danger` 與「驗收條件對照」。
- `retro`（#308）：必須呼叫過 `writing-for-agents`，結論寫在票上的留言。#686 起另查出錯紀錄 `docs/agents/error-log.md`：必須有一筆的「來源的回顧留言」指到那張票（完成檢查拿到的留言沒有編號，所以比對票號）。
- `diagram-design`（#384）：必須呼叫過 `diagram-design`，而且載入紀錄查得到下列事實。
  - 工人執行過自我檢查（`self_check.py`）與幾何檢查（`verify_geometry.py`）。依 `tool-run` 紀錄判斷，只算同一個工人的紀錄。檢查對象是別的 HTML 時不算。最後一次結果有問題時，視為沒通過。缺哪一項，訊息就寫哪一項。
  - 報告寫出圖的來源檔（`.html`）與匯出檔（`.svg`、`.png` 或 `.pdf`）的位置，而且檔案存在。
  - 來源檔在 `docs/manual/` 時，來源檔必須含 `docs/agents/diagram-design/rent-cloud-admin.md` 的 Semantic roles 表（light 欄）至少 3 種顏色。這是間接判斷，程式查不到品牌設定檔是否已安裝，也查不到 skill 是否讀了它。設定檔或來源檔讀不到時不擋下。
  - 手寫腳本產生圖時沒有 `tool-run` 紀錄，所以被擋下。
  - 這一輪沒有畫圖時（#658），報告寫「沒有畫圖：<理由>」。理由至少 4 個字。例如只改圖冊的文字。程式不查載入、檢查腳本、來源檔與匯出檔。放行並在 `completion.jsonl` 留一筆 `release-note`（`no-diagram`）。報告同時寫了來源檔或匯出檔，代表畫過圖，宣告不算。工人執行過自我檢查或幾何檢查，也代表畫過圖。這兩種情況照常檢查。起因：2026-12-06 派工寫了 `diagram-design`，工人只改圖冊文字。完成檢查沒有出口，回報被擋下。
- 工人的報告必須寫出產出物的編號，格式是「產出物：#編號」。`diagram-design` 例外，它的報告寫來源檔與匯出檔的位置。
- 工人的 skill 與來源 issue 取自指派紀錄（`assignments.jsonl`，由派工閘門寫入，見下方「指派紀錄與綁定」）。程式不讀環境變數。repo 固定是 `champagne5722/rent-poc`。
- 查不到指派時，完成檢查放行，並在 `completion.jsonl` 留一筆 `no-assignment` 紀錄。事件沒有 `agent_id`（例如主控自己的 Stop）時不記。
- 指派的 skill 是 `none` 時放行，不記錄。
- `enforce` 是 `true` 時，同一個工人最多被擋下 2 次，之後放行並記錄。

### 步驟查證表（#454）

這張表列出對照表（`skill-map.json`）中，執行者含工作對話或子代理的 22 個 skill，每個步驟程式查不查得到。步驟以各 skill 的 SKILL.md 為準，沒有編號的依出現順序列。

程式查得到的依據只有三類：載入紀錄、`tool-run` 紀錄（執行過的種類與結果，不含指令全文與輸出）、GitHub 上的產出物。工人的自述不算。

- 查得到（擋下）：完成檢查或閘門會擋下。
- 查得到（只記錄）：程式留下紀錄，但不要求這一步。
- 靠主控看：程式查不到。主控驗收時必須看。

工人不能問使用者。skill 裡「先和使用者確認」的步驟，由派工指令的完成條件代替，所以標為靠主控看。

| skill | 步驟 | 程式查得到嗎 | 怎麼查 |
|---|---|---|---|
| `implement` | 依票實作（先 `gh issue view` 讀票） | 靠主控看 | 指令不記錄。看 PR 內容是否對得上票的驗收條件。 |
| `implement` | 在適當的地方用 `tdd` | 查得到（擋下） | 載入紀錄必須有 `tdd`（`requires`）。 |
| `implement` | 定期跑型別檢查與單一測試檔 | 查得到（只記錄） | `tool-run` 記 `typecheck` 與 `test`（範圍 `partial`）。有沒有「定期」靠主控看。 |
| `implement` | 最後跑一次完整測試 | 查得到（擋下） | 至少有一次測試，而且最後一次通過。範圍（`full` 或 `partial`）有記錄但不要求。 |
| `implement` | 做審查（`code-review`） | 查得到（擋下） | 載入紀錄必須有 `code-review`。審查本身在 CI。 |
| `implement` | commit 並開 PR | 查得到（擋下） | 報告寫出的編號必須查得到 PR，開 PR 前必須載入 `pr`（以 `gh pr create` 的 `tool-run` 與載入時間比對）。 |
| `implement` | 先和使用者確認（`tdd` 的接縫） | 靠主控看 | 工人不能問使用者，由派工指令的完成條件代替。 |
| `implement` | 票沒有可測試的程式 | 查得到（只記錄） | 報告寫「沒有可測試的變更：理由」時放行，`completion.jsonl` 記 `release-note`。 |
| `implement-spec` | 讀規格與票，理解任務圖 | 靠主控看 | 完成檢查表沒有涵蓋 `implement-spec`。 |
| `implement-spec` | （選用）探索子代理 | 靠主控看 | 同上。 |
| `implement-spec` | 建整合分支，必要時開 draft PR | 靠主控看 | 同上。 |
| `implement-spec` | 實作子代理用 `tdd` 做每張票 | 靠主控看 | 同上。實作子代理是另一個工人，它自己的指派決定檢查。 |
| `implement-spec` | 合併子代理的成果 | 靠主控看 | 同上。 |
| `implement-spec` | frontier 改變時派新工人 | 靠主控看 | 同上。 |
| `implement-spec` | 整合分支跑 `code-review` | 靠主控看 | 同上。 |
| `implement-spec` | draft PR 轉 ready，或依 tracker 關票 | 靠主控看 | 同上。檢查點閘門只查關票前載入過 `implement-spec`。 |
| `implement-spec` | 清理工人的 worktree | 靠主控看 | 同上。 |
| `tdd` | 先和使用者確認接縫 | 靠主控看 | 工人不能問使用者，由派工指令的完成條件代替。 |
| `tdd` | 先寫一個會失敗的測試（紅） | 查得到（擋下） | 被指派 `tdd` 時，`tool-run` 必須有一次失敗的測試，之後有一次通過。看不出失敗的測試是不是新寫的那一個。 |
| `tdd` | 只寫剛好讓測試通過的程式（綠） | 查得到（只記錄） | 同上一步的「之後有一次通過」。程式是不是「剛好」靠主控看。 |
| `tdd` | 一次一個接縫、一個測試、一份最小實作 | 靠主控看 | 提交順序查不到。 |
| `tdd` | 避開反模式（綁定實作、自證式斷言、水平切片） | 靠主控看 | 審查在 CI。 |
| `tdd` | 重構留給審查階段 | 靠主控看 | 查不到。 |
| `pr` | 用範本寫 PR 本文 | 查得到（擋下） | 被指派 `pr` 時，本文必須有 Summary、Evidence、Merge Danger、驗收條件對照、Door、Blast Radius。被指派 `implement` 時不查本文。 |
| `pr` | Summary 選最小的視圖 | 靠主控看 | 查不到。 |
| `pr` | Evidence 放前後對照 | 靠主控看 | 章節存在查得到，內容是不是前後對照靠主控看。 |
| `pr` | Merge Danger 寫門的種類與影響範圍 | 查得到（擋下） | 欄位存在查得到（同第一步），內容靠主控看。 |
| `to-spec` | 探索 repo，用術語表的詞 | 靠主控看 | 查不到。 |
| `to-spec` | 畫出測試接縫並和使用者確認 | 靠主控看 | 工人不能問使用者，由派工指令的完成條件代替。 |
| `to-spec` | 用範本寫規格並發佈，加 `ready-for-agent` | 查得到（擋下） | 報告的 issue 必須有七個固定章節與 `ready-for-agent` 標籤。 |
| `to-tickets` | 收集脈絡（讀規格與留言） | 靠主控看 | 查不到。 |
| `to-tickets` | 探索程式碼、預先重構 | 靠主控看 | 查不到。 |
| `to-tickets` | 切成垂直切片並標出阻擋關係 | 查得到（擋下） | 每張票必須是來源 issue 的子 issue；票多於一張時必須有原生阻擋關係。切片的好壞靠主控看。 |
| `to-tickets` | 和使用者確認拆法 | 靠主控看 | 工人不能問使用者，由派工指令的完成條件代替。 |
| `to-tickets` | 依相依順序發佈票 | 查得到（擋下） | 同上，阻擋關係與父層查得到。 |
| `retro` | 載入 `writing-for-agents` | 查得到（擋下） | 載入紀錄必須有 `writing-for-agents`。 |
| `retro` | 讀指定對話的原始紀錄 | 靠主控看 | 查不到。 |
| `retro` | 依七個類別找改善點 | 查得到（擋下） | 票上的留言必須寫出七個類別至少一項。找得夠不夠靠主控看。 |
| `retro` | 依嚴重度呈現給使用者 | 查得到（只記錄） | 留言以 `【回顧】` 開頭時，檢查點閘門查載入過 `retro`。 |
| `research` | 派背景代理做調研 | 靠主控看 | 工人本身就是那個代理。 |
| `research` | 對照第一手來源，每個說法追到來源 | 靠主控看 | 查不到。 |
| `research` | 寫成一份 Markdown 並引用來源 | 查得到（只記錄） | 派工指令必須有「報告位置」（派工閘門）。檔案有沒有寫、引用對不對靠主控看。 |
| `deep-research` | 必要時追問使用者 | 靠主控看 | 查不到。 |
| `deep-research` | 取標題，建立筆記與報告資料夾 | 靠主控看 | 查不到。 |
| `deep-research` | 拆題並決定子代理數量 | 靠主控看 | 只在思考中。 |
| `deep-research` | 平行派研究子代理，各寫筆記 | 靠主控看 | 查不到。 |
| `deep-research` | 有缺口才補一輪 | 靠主控看 | 查不到。 |
| `deep-research` | 派一個報告撰寫子代理 | 靠主控看 | 查不到。 |
| `deep-research` | 交付報告並摘要 | 查得到（只記錄） | 派工指令必須有「報告位置」（派工閘門）。檔案有沒有寫靠主控看。 |
| `think` | 聽取並分類問題 | 靠主控看 | 只在思考中。 |
| `think` | 選一個主框架與最多兩個次框架 | 靠主控看 | 只在思考中。 |
| `think` | 用 Skill 工具執行所選框架 | 查得到（只記錄） | 載入紀錄。留言以 `【套框架】` 開頭時，檢查點閘門查載入過框架 skill。 |
| `think` | 整合、定出核心洞察、最多三項行動 | 靠主控看 | 只在思考中。 |
| `jtbd` | 找核心工作、分三個面向、建工作地圖、算機會分數、看競爭、提策略行動（六步） | 靠主控看 | 只在思考中。載入由檢查點閘門在留言時查（`【套框架】`）。 |
| `blue-ocean` | 畫策略畫布、ERRC、三層非顧客、六路徑、BOI 驗證（五步） | 靠主控看 | 只在思考中。載入由檢查點閘門在留言時查（`【套框架】`）。 |
| `bmc` | MAP、RANK、TEST、LEARN、ITERATE（五步） | 靠主控看 | 只在思考中。載入由檢查點閘門在留言時查（`【套框架】`）。 |
| `domain-modeling` | 用術語表挑戰用詞 | 靠主控看 | 查不到。 |
| `domain-modeling` | 釐清模糊用語 | 靠主控看 | 查不到。 |
| `domain-modeling` | 用具體情境壓測關係 | 靠主控看 | 查不到。 |
| `domain-modeling` | 對照程式碼找矛盾 | 靠主控看 | 查不到。 |
| `domain-modeling` | 用詞定案時立刻更新 `GLOSSARY.md` | 查得到（擋下） | commit 前檢查：改 `GLOSSARY.md` 或 ADR 前必須載入 `domain-modeling`。只查載入，內容靠主控看。 |
| `domain-modeling` | 三個條件都成立才提 ADR | 靠主控看 | 查不到。 |
| `codebase-design` | 用術語表的詞（模組、介面、實作、深度、接縫、轉接器），不換成別的詞 | 靠主控看 | 完成檢查表沒有涵蓋 `codebase-design`。 |
| `codebase-design` | 設計介面時問能不能減少方法、簡化參數、藏更多複雜度 | 靠主控看 | 同上。 |
| `codebase-design` | 用刪除測試判斷模組有沒有價值 | 靠主控看 | 同上。 |
| `codebase-design` | 為可測試性設計：接受相依、回傳結果、縮小介面 | 靠主控看 | 同上。 |
| `codebase-design` | 需要時讀 `DEEPENING.md` 或 `DESIGN-IT-TWICE.md` 往下做 | 靠主控看 | 同上。 |
| `diagnosing-bugs` | 建立緊的回饋迴路 | 靠主控看 | 完成檢查表沒有涵蓋 `diagnosing-bugs`。 |
| `diagnosing-bugs` | 重現並縮到最小 | 靠主控看 | 同上。 |
| `diagnosing-bugs` | 列出可證偽的假設 | 靠主控看 | 同上。 |
| `diagnosing-bugs` | 用除錯器或帶標籤的 log 探測 | 靠主控看 | 同上。 |
| `diagnosing-bugs` | 先寫迴歸測試再修 | 靠主控看 | `tool-run` 有測試的紀錄，但沒有檢查表使用它。 |
| `diagnosing-bugs` | 清理並確認原問題消失 | 靠主控看 | 同上。 |
| `prototype` | 選分支（邏輯或畫面） | 靠主控看 | 完成檢查表沒有涵蓋 `prototype`。 |
| `prototype` | 標明是拋棄式程式 | 靠主控看 | 同上。 |
| `prototype` | 一個指令就能跑 | 靠主控看 | 同上。 |
| `prototype` | 預設不存資料 | 靠主控看 | 同上。 |
| `prototype` | 不修飾 | 靠主控看 | 同上。 |
| `prototype` | 每次動作都顯示完整狀態 | 靠主控看 | 同上。 |
| `prototype` | 收尾：決定回寫程式、原型放拋棄分支、答案留在票上 | 靠主控看 | 同上。 |
| `writing-for-agents` | 用 context pointer 寫觸發條件 | 靠主控看 | 查不到。 |
| `writing-for-agents` | 權衡 context load 與 cognitive load | 靠主控看 | 查不到。 |
| `writing-for-agents` | 決定資訊階層 | 靠主控看 | 查不到。 |
| `writing-for-agents` | 每個步驟寫完成標準 | 靠主控看 | 查不到。 |
| `writing-for-agents` | 決定是否拆檔 | 靠主控看 | 查不到。 |
| `writing-for-agents` | 用 leading word、用正面寫法 | 靠主控看 | 查不到。 |
| `writing-for-agents` | 修剪重複與無效句，編輯文件 | 查得到（擋下） | commit 前檢查：改 `AGENTS.md` 前必須載入 `writing-for-agents`。只查載入。 |
| `diagram-design` | 第一次使用時查風格指南是否為預設 | 靠主控看 | 間接：手冊的圖查品牌設定檔的顏色（至少 3 種）。有沒有讀設定檔查不到。 |
| `diagram-design` | 選語意模式與視覺類型 | 靠主控看 | 只在思考中。 |
| `diagram-design` | 繪圖前用一則短訊息說明 | 靠主控看 | 查不到。 |
| `diagram-design` | 複製最近的範本並寫成單一 `.html` | 查得到（擋下） | 報告必須寫出來源檔，檔案必須存在。 |
| `diagram-design` | 轉預覽 PNG 並看圖，跑幾何檢查 | 查得到（擋下） | `verify_geometry.py` 必須執行過，最後一次沒有問題。看圖與重畫靠主控看。 |
| `diagram-design` | 跑品味檢查清單 | 查得到（擋下） | `self_check.py` 必須執行過，最後一次沒有問題。逐項勾選靠主控看。 |
| `diagram-design` | 匯出 SVG、PNG 或 PDF | 查得到（擋下） | 報告必須寫出匯出檔，檔案必須存在。 |
| `backoffice-ui` | 載入 `impeccable` 並跑 context 指令 | 查得到（只記錄） | 載入紀錄。指令不記錄。 |
| `backoffice-ui` | 判定頁面類型並讀 page-types | 靠主控看 | 查不到。 |
| `backoffice-ui` | 列出區塊、判定關聯度、選容器 | 靠主控看 | 查不到。 |
| `backoffice-ui` | 套用核心規則並寫出改動清單 | 靠主控看 | 查不到。 |
| `backoffice-ui` | 改之前跑 detect 記基準 | 靠主控看 | 指令不記錄。 |
| `backoffice-ui` | 修改程式 | 查得到（擋下） | commit 前檢查：改畫面檔（`src/app`、`src/components`）前必須載入 `backoffice-ui`。 |
| `backoffice-ui` | 跑 lint 與結構守門測試 | 查得到（只記錄） | 被指派 `implement` 時，測試必須通過。lint 不記錄。 |
| `backoffice-ui` | 回答 checklist 的適用條目 | 靠主控看 | 查不到。 |
| `backoffice-ui` | 再跑 detect 並與基準比較 | 靠主控看 | 指令不記錄。 |
| `backoffice-ui` | 主控要求時跑 critique 等子指令 | 靠主控看 | 查不到。 |
| `impeccable` | 每個對話跑一次 context 指令 | 靠主控看 | 指令不記錄。 |
| `impeccable` | 載入該請求的 playbook 並先看現有畫面 | 靠主控看 | 查不到。 |
| `impeccable` | 改 UI 前讀 craft-floor | 靠主控看 | 讀檔記載入紀錄，但不查是哪一份 reference。 |
| `impeccable` | 依路由載入對應 reference | 靠主控看 | 同上。 |
| `impeccable` | 被要求時跑 pin、hooks、doctor | 靠主控看 | 指令不記錄。改 `DESIGN.md` 或 `PRODUCT.md` 前必須載入 `impeccable`（commit 前檢查）。 |
| `eli5` | 產出一份大圖少字的 HTML 說明 | 靠主控看 | 圖用到時，檢查點閘門要求載入 `diagram-design`。說明是否淺白靠主控看。 |

限制：

- 測試的結果依 Claude Code 的事件判斷。指令結束碼不是 0 時，事件是 PostToolUseFailure，記為失敗。結束碼是 0 時，輸出有 vitest 或 `node --test` 的失敗摘要也記為失敗。其餘記為通過。測試指令後面接 `|| true` 又沒有失敗摘要時，會被記為通過。
- 認得的測試指令是 `npm test`、`npm run test:*`、`npm run verify`、`npm run verify:full`、`vitest`、`node --test`、`verify.sh` 與 `pg-test.sh`，前面可以有環境變數與 `scripts/heavy.sh <標籤>`。範圍的判斷：`npm run verify` 與 `verify.sh` 只跑和改動有關的 vitest 加整組 node 測試（#1006），記為部分測試；`npm run verify:full` 與 `verify.sh --full` 記為完整測試。完成檢查只看最後一次測試有沒有通過，不看範圍，這一條沒有放寬。比舊版更嚴的地方（#1006）：`npm run verify` 的輸出最後的 `RESULT` 行寫 `ran=no`（一個測試都沒跑到）時，只略過 verify 那個陳述，同一個指令的其他測試照記；用 `run_in_background` 跑的測試指令，成功的事件不記，因為啟動時就回傳成功，之後失敗不會更新。都先查失敗：輸出有失敗標記、`RESULT mode=` 那一行有任何一項 `名稱=數字` 的數字不是 0（只看這一行），或事件是 PostToolUseFailure 時，一律記成失敗，不略過（`implement-steps-454.test.mjs` 逐案和 `origin/dev` 比對，沒有一處變鬆）。別的寫法查不到，會被當成沒有執行。
- 先失敗後通過只看測試執行的順序，看不出失敗的測試是不是新寫的那一個。
- 表裡三個框架 skill（`jtbd`、`blue-ocean`、`bmc`）的步驟合成一列。
- 「查得到」與「靠主控看」的數量隨 skill 與 SKILL.md 改版變動。新增或改版時更新這張表，`implement-steps-454.test.mjs` 檢查表有涵蓋對照表中所有執行者含工作對話或子代理的 skill。

### 指派紀錄與綁定

派工通過時，派工閘門把一筆指派（skill、來源票號、起點）寫進 `assignments.jsonl`。工人啟動時，`mark-worker.mjs`（SubagentStart）把這個工人的 `agent_id` 綁到一筆指派。完成檢查用 `agent_id` 查綁定的指派。

- 派工紀錄多記一個欄位 `subagent_type`（Agent 工具的 `subagent_type`，沒寫時是 `general-purpose`）。
- 綁定的規則（#732）：
  - 讀紀錄到寫綁定的整段加檔案鎖（`assignments.lock` 資料夾），同時啟動的子代理一次綁一個。鎖拿不到超過 2 秒時，照舊綁定並在 `errors.jsonl` 留一筆，不卡住子代理。
  - 這個 `agent_id` 已經綁過時不再綁。用 SendMessage 接續的子代理因此維持原本的派工。
  - 只綁同一個派工者（`session_id`）、10 分鐘以內的派工。沒有時間的舊紀錄當成 10 分鐘以內。派工的子代理沒有啟動時，這筆派工不會被 10 分鐘後的子代理綁走。
  - 先找 `subagent_type` 與事件的 `agent_type` 相同的派工，再找沒記類型的派工。都沒有時，綁最早一筆未綁定的派工。
- 起因：2026-12-07 #719 三個畫圖工人同時啟動，綁定的程式同時讀紀錄，兩個工人綁到同一筆派工。第一個查核代理被綁到畫圖的派工，被判成 `diagram-design`。SKILL.md 的交付讀同一個綁定，所以「子代理收到錯的 SKILL.md」也是這個錯。
- 完成檢查：事件的 `agent_type` 是 `decision-auditor` 時，不套用 `diagram-design` 的條件。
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

- 落點是票上的一則留言，或 PR 的留言與審查。認得哪些寫法見「留言的辨認」。
- 標記前面得有標題符號、粗體或引用符號，例如 `## 【定案】`，仍算同一種階段留言。標記在句子中間、引號或反引號裡、清單符號之後時不算。
- 沒有階段標記的留言放行，判斷紀錄留一筆 `no-stage-marker`。主控的狀態留言屬於這一類。
- 方向已確定時，得略過套框架與對打收斂。留言以 `【略過：<階段>】` 開頭並寫出理由，此時不要求載入 skill。其他階段不能略過。
- 關票前，必須載入 `wayfinder`、`implement`、`implement-spec`、`code-review` 其中之一。
- 開 PR 前，必須載入 `pr`。
- 圖的來源檔或匯出檔（對照表 `protectedFiles` 中由 `diagram-design` 負責的樣式）被 Edit 或 Write 修改前，必須載入 `diagram-design`。成品或解釋內容用到圖，必須用 `diagram-design`。`eli5` 與它互補。
- 載入以發出者自己為準，子代理不能借主控的載入。`enforce` 是 `false` 時只記錄。

### 留言的辨認（#1270）

程式在 `comment-lib.mjs`（指令、內文與標記）與 `shell-text.mjs`（引號、變數、heredoc 與重導向）。判斷「是不是階段留言」只有 `startsWithMarker` 一個函式。所有檢查都呼叫它，禁止各自比對標記。`comment-recognition-1270.test.mjs` 會查有沒有別的檔自己比對。

| 項目 | 認得的寫法 |
|---|---|
| 送出留言 | `gh issue comment`、`gh pr comment`、`gh pr review`、`gh api` 對 `issues/<n>/comments`、`pulls/<n>/comments`、`pulls/<n>/reviews` 的寫入 |
| 編輯既有留言 | `--edit-last`、`gh api` 對 `issues/comments/<id>`、`pulls/comments/<id>`、`pulls/<n>/reviews/<id>` 的寫入。刪除不算 |
| 內文的來源 | `--body`、`--body-file`、`-F <檔案>`、標準輸入（heredoc、`<`、`<<<`、`cat`、`echo`、`printf` 的管線）、`$(cat <檔案>)`、`gh api` 的 `-f body=`、`-F body=@<檔案>`、`--input` |
| 同一個指令前面的內容 | 用固定值指定的變數，用 heredoc、`cat`、`echo`、`printf`、`tee` 寫的檔案 |

- 內文的開頭讀不到時擋下，原因是 `body-unreadable`。常見的情況：變數在別處指定、檔案不存在、內文或檔案由同一個指令裡的其他程式產生。變數只在內文中間時不擋。
- 同一個指令裡用 `cp`、`mv`、`ln`、`install`、`rsync`、`sed -i`、`perl -i` 改寫的檔，內容算不出來，當作讀不到。來源是資料夾（含結尾 `/`）時，目的地資料夾底下的檔案都當作讀不到；`mv` 的來源資料夾同理。`perl` 只有 `-i`、`-pi`、`-i.bak` 這類算改檔，`-Mstrict`、`-I`、`-e` 不算。
- 遞迴複製（`cp -r`、`cp -a`、`rsync -a`、`mv` 資料夾）之後，目的地資料夾底下的檔案都讀不到，包含用 `>>`、`tee -a` 附加的檔案，附加前的內容不明。資料夾記號之後用 `>` 寫入的檔，以那次寫入為準；寫入之後才複製則讀不到。
- `if`、`while`、`until`、`for`、`case` 區塊結束（`fi`、`done`、`esac`）之後，區塊裡改過的變數與寫過的檔案都讀不到，因為不一定每個分支都會跑。`else`、`elif`、`case` 的下一個樣式也看不到前一個分支的值。同一個分支裡先改再送出，照內容判斷。`case` 的樣式名稱叫 `done)`、`fi)` 時不算區塊結束。需要在區塊裡決定內文時，把寫檔與送出分成兩個指令。
- 指令名稱前面可以有 `do`、`then`、`else`、`if`、`while`、`until`、`!`、`{`、`time`、`command`、`exec`、`env`、`nohup`、`sudo` 與 `NAME=值`，指令名稱取路徑的最後一段（`/bin/cp` 同 `cp`）。找 `gh`、追蹤變數指定、寫檔與改檔用同一份前綴清單（`shell-text.mjs` 的 `skipPrefix`）。所以 `for … do cp a body.md; gh … --body-file body.md; done` 讀不到，`do echo "…" > n.md` 與 `then BODY="…"` 讀得到。
- `NAME=$( … )` 的 `$( )` 裡只有一個陳述時，它的輸出才是變數的值。有管線、`;`、`&&` 或多個陳述（`$(cat a | jq …)`、`$(echo; cat n.md)`）時，只取到第一個陳述的輸出，不是全文，變數當作讀不到。
- 讀檔只讀一般檔案的開頭 256 KiB。裝置檔、具名管道與資料夾不讀。同一個指令裡同一個檔只讀一次。
- `$( )` 與雙引號的巢狀超過 64 層時，剩下的字當作讀不到。
- 用瀏覽器（`--web`、`-w`）或編輯器（`--editor`、`-e`）寫內文，或只有 `--edit-last` 沒有內文時，內文不在指令裡。這種情況放行並記錄，原因是 `body-interactive`。
- 補法：寫檔與送出分成兩個指令，送出時用固定的路徑。
- `gh pr review --approve` 沒有本文時不擋。
- PR 的留言不算「票的留言」（活動 `comment-issue`）。S1-07 與 R-05 要求寫到票上的內容，寫在 PR 不算。
- 看不到的寫法：
  - GraphQL 的留言、GitHub 的 MCP 工具。
  - `bash -c "…"`、`eval` 裡的指令，雙引號裡 `$( )` 的指令。
  - 指令前面加 `timeout`、`xargs`、`nice` 的寫法。
  - 標記前面有零寬字元或 HTML 註解，或內文用 `$'\u…'` 寫出標記。
  - 關票與關 PR 的 `--comment`（只有圖的答案檢查會讀關票的 `--comment`）。
- #1270 改變的範圍：
  - S2-07（決定查核）原本只看票的留言，現在也看 PR 的留言、審查與編輯既有留言。
  - 查核類的標記（`【決定查核】`、`【查核】`）原本在內文任一行開頭都算，現在只認內文開頭。
  - 票上既有以 `## 【定案】` 這類排版開頭的留言，現在算定案留言。這些舊票關票時，圖的答案檢查（S1-08）會要求有答案行。
- 試跑的模組是 `trial-check-checkpoint-comment.mjs`，匯出 `createCheck()`，狀態在試跑開始時建立。檔案在試跑時已經不在的留言無從判斷，另外計數，不算擋下。

### 合併前的 CI 檢查（#453）

這個 repo 的規則是「CI 全過且能合併才合併」。檢查點閘門在合併 PR 之前，用 `gh pr checks` 查這個 PR 的檢查狀態。這一步只確保檢查跑完，不確保審查做過：CI 自動審查沒審時（額度用完、沒有金鑰、略過標籤）`ai-review` 顯示略過，被當成通過。審查做過另由 S2-10（#1364）檢查，見「檢查表」。

- 合併指令只准一種寫法（#1364 第 3 輪，S2-10 的寫法檢查，函式在 `merge-form.mjs`）：一個指令裡剛好一個 `gh pr merge`，編號直接寫數字或 PR 網址，`-R` 沒寫或寫明 owner/repo，前後可以有其他不是合併的指令。可以直接照抄，一次一張：`gh pr merge <編號> --auto --merge --subject "合併 #<票號>：<摘要>（PR <編號>）"`。沒寫編號、分支名稱、變數（含前面指定過的 `N=5`）、命令替換、`gh api …/merge`、一個指令兩個以上的合併、寫在 `for`／`while`／`until`／`if`／`case`／函式／子殼層裡、`xargs gh pr merge`、`bash -c`／`sh -c`／`eval` 與其他包裝裡的合併，一律擋下，不查 GitHub。這道檢查放在閘門最前面，在下面的 CI 檢查與 S2-06 之前，所以那兩道不會拿到看不懂的編號。「真的是合併」用 `shellWords` 看實際執行的程式與參數；`echo`、`grep`、多行 commit 訊息、heredoc 提到 `gh pr merge` 不算，`--disable-auto` 不算。合併前的 CI 檢查、S2-06、S2-10 查 GitHub 的工作目錄一律用事件的 cwd，不用指令裡 `cd` 之後的目錄。
- 檢查的操作：上面那一種寫法的 `gh pr merge`。一個指令含多個操作（關票、開 PR）時，合併的那一個同樣被檢查。
- 判斷用 `gh pr checks --json` 的 `bucket` 欄位。`fail` 與 `cancel` 算失敗，`pending` 算還在跑或排隊，全部擋下，訊息列出檢查名稱。`pass` 與 `skipping` 算通過。沒有任何檢查時算完成。
- 2026-12-03 的真實情況：測試、靜態檢查與映像檔建置都通過，只有彙總工作 `check` 在佇列裡排隊。這種狀態被擋下。
- 查不到時放行：沒有網路、`gh` 出錯、輸出不是預期的 JSON、逾時。判斷紀錄的原因是 `ci-unknown`，動作是 `note`。`gh` 逾時是 6 秒（環境變數 `SKILL_FLOW_MERGE_TIMEOUT_MS` 可改），小於 hook 的 10 秒上限，所以逾時仍留得下紀錄。只有合併指令才呼叫 `gh`，一般的 Bash 指令不受影響。合併指令的 CI 檢查、S2-06、S2-10 共用 9 秒的時間總額（#1364），每次 `gh` 的逾時不超過剩餘時間，加起來不超過 hook 的 10 秒；卡住的 `gh` 實測 9.06 秒結束。
- 自動合併（`gh pr merge --auto`）：2026-12-07 起，`dev` 的分支保護要求五項必要檢查：`skill-flow-protected-files`、`skill-flow-tests`、`check`、`image`、`skill-flow-commit-titles`。`check` 彙整型別檢查、ESLint 與所有測試分片，所以 GitHub 的自動合併會等 CI 跑完。自動合併還沒跑完時，閘門另用 `gh api graphql` 查 PR 目標分支的分支保護必要檢查。指令必須用編號或 PR 網址指定 PR，用分支指定時查不到。`gh pr checks --required` 不能用，因為它只列出已經開始跑的檢查，CI 剛開始時還沒有 `check`。必要檢查含 `check`，而且沒有檢查失敗時放行，原因是 `auto-waits-required`。已有檢查失敗、必要檢查沒有 `check`，或查不到必要檢查時，照一般合併判斷。`ai-review` 不是必要檢查，失敗也不擋合併；它顯示「略過」時，沒有審查的 PR 由 S2-10 擋下。`--disable-auto` 不算合併。
- 使用者在提示寫 `[skip-flow]` 時，放行下一個被擋下的操作，用法同其他檢查點。
- 每一次判斷留一筆紀錄（`type` 是 `checkpoint`，`checkpoint` 是 `merge`）。`reason` 是 `ci-incomplete`（`block`）、`ci-complete`（`allow`）、`auto-waits-required`（`allow`）、`ci-unknown`（`note`）。`npm run skill-flow:gate-stats` 算得到。紀錄不含指令全文與檢查名稱。
- 限制：在本機合併再直接推送到 `dev` 的做法不經過這個檢查，因為閘門只看 `gh` 的合併指令。分支保護是 GitHub 的設定，不在這個閘門的範圍。
- `enforce` 維持 `true`。

### 擋下會整批蓋掉元件與設定的 shadcn 指令（S2-11，#1365）

依據 ADR-0119。`init`、`apply`、`add --overwrite`、`add --all` 會改寫設定或整批覆蓋已經調好的元件，`shadcn@latest` 會執行網路上最新的程式。官方文件寫，權限規則只比對指令的文字（完整路徑、`sh -c` 就比對不到），所以用指令前的檢查程式擋，不用 `.claude/settings.json` 的權限設定。判斷在 `shadcn-guard.mjs`，接線在 `checkpoint-gate.mjs`（`shadcn-checks.mjs`），試跑模組是 `shadcn-check-s2-11.mjs`。

做法是正面表列：只要認得出是在執行 shadcn，就只接受下面的清單，其他一律擋下（旗標、版本或變數算不出來也擋下）。指令文字沒有 `shadcn`（去掉引號與反斜線之後比對）時不拆解，不讀檔，不留紀錄。

**執行方式：只有 `npx` 有接受的分支**

| 寫法 | 判斷 |
|---|---|
| `npx --no-install shadcn …` | 接受。固定版本讀自 hook 所在專案的 `package.json`（精確版本，不寫死在程式）；在專案內，而且 `package.json` 與鎖定檔的版本相同（`--no-install` 不會下載，所以不查 `node_modules`） |
| `npx shadcn …`（沒寫版本也沒寫 `--no-install`） | 在專案內，而且 `package.json`、鎖定檔、`node_modules/shadcn/package.json` 三處版本相同才接受（沒裝時 `npx` 會下載最新版）；不在專案內擋下 |
| `npx [-y] shadcn@<固定版本> …` | 接受；其他版本（`latest`、`4`、`4.25.0`）擋下。`npx` 只認 `--no-install`、`-y`、`--yes` 三個旗標 |
| `npx -p`、`npx -c`、`--prefix`、`pnpm dlx`、`pnpm exec`、`yarn`、`bun`、`bunx`、`pnpx`、`npm exec`、`./node_modules/.bin/shadcn`、`node …/shadcn/dist/index.js`、PATH 上的 `shadcn`、`shadcn-ui` | 認出是在執行 shadcn 就擋下（`shadcn-runner`），訊息給 `npx --no-install shadcn …` |
| `sh -c`、`bash -lc`、`eval`、`env`、`sudo`、`time`、`timeout`、串接、管線、子殼層、命令替換（含雙引號內與反引號）、heredoc 與管線送進 shell | 往裡面判斷 |
| `xargs`、`find -exec`、`parallel`、`script`、`flock`、`docker`、`ssh` 等包裝 | 找出內層程式，再用同一個判斷往下看：`xargs` 取旗標（含帶值的長旗標，如 `--arg-file 檔`）之後的第一個字，`find` 看每一個 `-exec`／`-execdir`／`-ok`／`-okdir` 之後的字，其他包裝逐字找執行程式（`npx`、`npm`／`pnpm`／`yarn`／`bun` 類、`sh` 類、`node`、`eval`、shadcn 的執行檔路徑，或後面接子指令的裸 `shadcn`）。內層在執行 shadcn（`xargs -I{} sh -c 'npx … add {} --overwrite'`、`find -exec sh -c 'npx shadcn@latest init' \;`、`script -q /dev/null npx shadcn@latest init`、`ssh host npx …`）就擋下（`shadcn-wrapper-args`，因為會再加上算不出來的參數或在別處執行）；內層是 `grep` 這類只搜尋文字的程式（`git ls-files \| xargs grep -l shadcn`、`find src -exec grep -l shadcn {} +`、`docker exec c grep shadcn`）不處理；只有 `xargs` 找不出內層程式、又含有 shadcn 的字時擋下；其他包裝找不到執行程式時放行 |
| 變數算不出來又含有 shadcn（`$X shadcn…`、`sh -c "$CMD"`、`node "$B"`） | 擋下 |
| `echo`、`grep`、`rg`、`git commit` 訊息、`gh` 留言與 PR 本文、`cat`／`tee` 寫檔的 heredoc、`ls`、`git add` | 只是文字，不處理 |

`python3`、`node -e`、`perl -e` 這類不認得的程式，只有在執行的呼叫（`os.system(`、`os.popen(`、`subprocess.<函式>(`、`execSync(`、`execFileSync(`、`spawn(`、`system(`、`Open3.<函式>(`、`Kernel.<函式>(`、`%x(`，以及 perl 的 `exec @ARGV'`）的第一個參數是字串或清單（引號可以是單引號、雙引號、反引號或三引號，前面可有反斜線與 `f`、`r` 前綴；引號後面可有空白或換行，接著是指令的開頭：字母、數字、`.`、`/`、`$`、`~`、`(`、`{`、`[`、`-`；清單可以是 `[` 開頭），而且 200 字內出現執行 shadcn 的樣子（`npx`、`.bin/`、`shadcn` 等）時才擋下；只是改文件、把指令寫進字串的腳本不擋；但字串裡寫出完整的執行呼叫（例如 `os.system("npx shadcn…")`）時會擋，不論腳本是在改文件還是在執行，出路是改用編輯工具（Edit、Write）改文件與測試資料。限制：`subprocess.run(args=[…])` 這類具名參數、`Kernel.system "…"` 這類沒有括號的呼叫，第一個參數不在左括號後面，看不出來。

**子指令與旗標**（每個子指令只認表裡的旗標；旗標或位置參數含算不出來的變數也擋下）

| 子指令 | 接受 | 擋下 |
|---|---|---|
| `add <名稱>`（可多個） | `-y`、`-s`、`--dry-run`、`--diff [檔]`、`--view [檔]`、`-p <路徑>`、`-c <資料夾>`（資料夾在專案內，而且有 `package.json` 與 `components.json`）；短旗標可合併（`-ys`） | `--overwrite`、`-o`（含 `-yo`、`-oy`、搭配 `--dry-run`）、`--all`、`-a`；沒寫名稱；網址、路徑、任何 `.json` 結尾；`index`、`style`、`font-*`、`theme-*`（含 `@shadcn/` 前綴，排第幾個都擋）；標準輸入是管線、檔案或 heredoc；其他旗標 |
| `info`、`docs <名稱>`、`search`（別名 `list`）、`view`、`preset resolve\|info\|decode\|url\|open` | 表中的旗標：`--json`、`-c`、`-b`、`-q`、`-t`、`-l`、`-o`（`search` 的 `-o` 是 offset） | 其他旗標 |
| `help`、`-h`、`--help`、`-v`、`--version`、`<子指令> --help` | 接受（印說明就結束；`--help` 前面只能是子指令名稱） | |
| `init`（別名 `create`）、`apply` | 只有 `--help`，以及下面「repo 外的例外」 | 其他一律擋下 |
| `build`、`migrate`、`mcp`、`registry`、`eject`、`diff`（已棄用）、其他 | 只有 `--help` | 一律擋下 |

為什麼這樣擋（取自固定版本 4.24.1 的原始碼）：

- `add` 在資料夾沒有 `package.json` 或 `components.json` 時，會先建立新專案或設定檔，連 `--dry-run` 也一樣（`node_modules/shadcn/dist/index.js` 的 `add` 動作：先呼叫 `on(r)`，回報錯誤 1 或 3 就建檔，之後才判斷 dry-run），所以 `-c` 的資料夾必須有這兩個檔。有 `components.json` 時 `--dry-run`、`--diff`、`--view` 在寫檔之前就返回。`add --overwrite --dry-run` 也擋：預覽不需要它。
- 標準輸入回答 `y` 等於覆蓋：已有的檔在沒有 `--overwrite` 時會詢問，預設不覆蓋（`node_modules/@shadcn/registry/dist/chunk-MCXM7OP6.js` 的 `Ze` 函式，`confirm` 的 `initial: false`），而 `node_modules/prompts/lib/elements/prompt.js` 會讀非終端機的標準輸入（`yes |`、`echo y |`、`printf 'y\n' |`、`<<< y`、heredoc、`< 檔` 都會回答）。所以 `add`（與 repo 外的 `init`、`apply`）的標準輸入來自這些時擋下；輸出接管線（`| head`）與 `< /dev/null` 照常接受。
- `index`、`style`、`font-*`、`theme-*`：項目型別是 `registry:style`、`registry:theme`、`registry:font`、`registry:base` 時，`add` 會改寫 CSS 變數與全站 layout，而且只對第一個項目詢問型別（`index.js` 的 `add` 動作，`m=x?.type` 只取 `e[0]`）；`index` 是樣式的底（`init` 的 `installStyleIndex`），字型項目名稱以 `font-` 開頭（`font-heading-`、`font-` 被程式剝掉當套件名）。項目名稱本身看不出型別，所以只擋已知的名稱；其他命名空間（`@acme/…`）的項目不加 `-y` 也可能是樣式或主題而覆寫，新命名空間還會被寫進 `components.json`，這兩項不擋，列在已知漏掉的寫法。

**repo 外的例外**（`docs/agents/ui.md` 步驟 7：要看官方原樣時，在 repo 外的空白專案執行）。`init`、`apply` 只有下列全部成立才接受，任何一項算不出來就擋：

- 寫成 `npx [-y] shadcn@<固定版本> init|apply …`，並帶剛好一個 `-c <完整路徑>`（`--cwd=` 也可以）；路徑是字面值：以 `/` 開頭，不含 `~`、`$`、反引號、萬用字元，也沒有 `.` 或 `..` 段；不靠 `cd` 推算目錄。不含 `--name`、`--monorepo`（會建新專案）。標準輸入規則同上。
- 資料夾已存在，而且有 `package.json`。
- 取真實路徑（`fs.realpathSync.native`，不分大小寫的檔案系統也取回真實的大小寫）之後，不在這個 repo 與任何工作樹裡面，也不是它們的上層。工作樹清單讀共用 `.git` 的 `worktrees/<名稱>/gitdir`（工作樹的 `.git` 是檔案時，順著它找共用的 `.git`），不呼叫 `git`；讀不到、`gitdir` 不是完整路徑都當作讀不到，擋下。
- 可帶值的旗標（`-p`、`--preset`）後面接 `-` 開頭的字時不當成值，所以 `init -c /ext/app -p --cwd=<repo>` 會看到第二個 `-c` 而擋下。
- 限制：只比對 `-c` 資料夾本身的真實路徑。資料夾裡的符號連結或別名指回 repo看不出來，建立空白專案時不要放指向 repo 的連結。

**放行方式**與其他檢查相同：只有使用者親自送出的提示含 `[skip-flow]`，才放行下一個被擋下的操作（見「緊急出口」）。擋下的訊息寫出原因、規則與可以照抄的指令。檢查不查網路。讀的檔：`package.json`、鎖定檔、`node_modules/shadcn/package.json`、`add -c` 的資料夾的 `package.json` 與 `components.json`、例外用的 `.git` 與 `worktrees`。`bash x.sh`、`source x.sh` 只看指令文字，不讀檔。

**已知漏掉的寫法**（不是設計上放行，是程式看不出來）：

- 名稱拆成變數片段（`s=sha; npx ${s}dcn init`）或編碼（`base64`、`$'\x73hadcn'`）：指令文字沒有 `shadcn`，不拆解。
- `npm run <script>`、`make`、`bash x.sh`、`source x.sh`：只看指令文字，不讀 `package.json` 的 `scripts` 與腳本檔。新增含 `shadcn` 的 script 時，PR 審查必須檢查。
- 函式與別名（`x(){ npx shadcn@latest "$@"; }; x init`、`alias`）：函式本體當成一個陳述判斷；定義與呼叫分在不同指令時看不出來。
- `echo … | xargs sh -c`（內層程式的內容來自標準輸入）、`yes | ( npx … add … )`、`yes | { npx … add …; }`、`yes | while …; do npx … add …; done`（管線接子殼層、群組或迴圈）：標準輸入藏在別的陳述裡，看不到。
- 會多擋的寫法（不是漏掉，是寧可擋下）：維護這個檢查本身時，用 `python3`、`node -e` 的腳本去改測試資料或文件，而腳本字串裡寫了完整的執行呼叫（例如 `os.system("npx shadcn…")`），會被當成真的在執行而擋下（7 天試跑有 7 筆，都是維護這個檢查的人）；出路是改用編輯工具。
- 其他會多擋的寫法：參數裡含 `shadcn` 的 `npm exec …`、`docker exec c ls node_modules/.bin/shadcn` 這類把執行檔路徑當參數的指令（路徑本身像 shadcn 的執行檔，認出是 shadcn 時一律當成不准的執行方式）。
- `pnpm --silent shadcn …`、`npx sh -c '…shadcn…'`：實際是放行（`pnpm` 的旗標擋住子指令的辨認，`npx` 把 `sh` 當成別的套件），看不出來。
- 包裝後面整段是一個字串：`ssh host 'npx …'`、`flock … -c '…'`、`su u -c '…'`、`watch '…'`（內層程式藏在字串裡，逐字找不到）。
- 包裝後面的裸 `shadcn --bogus`（旗標不在清單裡，和 `grep shadcn` 分不開）；`perl -e 'exec @ARGV or die' npx …`（`exec @ARGV` 後面沒有緊接引號）。
- 其他命名空間的項目（`add @acme/theme-x`）：不加 `-y` 也可能覆寫 CSS 變數；新命名空間會寫進 `components.json`。
- `npx skills add shadcn/ui` 這類重新安裝官方 Skill 的指令：不是執行 shadcn 本體，由「第三方 Skill 內容要和核可的版本相同」那張票處理。

### S2-05 依據行檢查的判斷表（#1413）

#1413 之前，這道檢查有兩處判斷錯：決策紀錄只查目前資料夾（資料夾落後 `dev` 時查不到新的紀錄，擋錯）；`gh issue create` 寫在函式或迴圈裡時，認不出是開票（沒有檢查）。判斷在 `basis-line-checks.mjs`，接在 `artifact-gate.mjs`。指令拆解沿用 `command-ops.mjs` 的 `findOperations`（傳給分類函式的第二個參數是陳述本身）與 `shell-text.mjs` 的 `shellWords`；位置（在不在函式、迴圈、條件、大括號裡）在自己的模組 `placement.mjs`，只給 S2-05 用。位置追蹤：一個陳述開幾層就加幾層（`{ if …`、`function f { if …`、`do case …` 都開兩層），`function f {` 與 `function f() {` 都只算一層，所以 `function mk() { echo hi; }; gh issue create …` 回到最外層。略過的前綴只有一份規則（辨識開票與判斷位置都用它）：`!`、`time`（後面可接 `-p`）、環境變數指定。**提交檢查（`commit-ops.mjs`）這張票沒有改**，它的位置判斷維持原樣。位置的測試用產生器組合結構（`placement-1413.test.mjs`）。這一節的表是判斷的正本，`basis-line-1413.test.mjs` 每一列都有對應的測試。

下表只在這個對話載入過 `to-spec` 或 `to-tickets` 時適用。沒載入時，任何寫法都是 `not-spec-or-ticket`，放行。

**規則**

- A. 認得出「真的會執行的開票」就檢查，不管寫在哪裡、分幾行、前面有沒有別的指令。判斷看實際執行的程式與參數（`shellWords`），不看文字開頭。
- B. 一個指令裡每一個開票各自判斷，有任何一個該擋就擋整個指令。放行的原因（上層票是地圖 `map-child`、查不到 GitHub `github-unavailable`、本文讀不到 `body-unreadable`）只適用那一個開票，不讓整個指令放行。
- C. 本文讀得到：照依據行判斷。
- D. 本文讀不到：看位置。在函式、`{ }`、`for`、`while`、`until`、`select`、`if`／`elif`／`else`／`then`（含條件）、`case` 裡就擋下（`nested-issue-create`）；最外層照舊放行（`body-unreadable`）。位置用指令結構判斷（前面開了還沒關的區塊），不看陳述的文字開頭。
- E. 最外層的前綴字（`time`、`!`、環境變數）不算在區塊裡，照最外層處理。`( )`、`$( )`、管線、背景也照最外層（結構判斷只看區塊，不看括號）。訊息不說它寫在函式裡。

**開票的寫法**

| # | 指令的寫法 | 結果 |
|---|---|---|
| 1 | 最外層直接寫 `gh issue create …`，含 `gh api …/issues` 的寫入，含最外層的 `time`、`!`、`FOO=1` 前綴、`( )`、`$( )`、管線 | 本文讀得到就查依據行；讀不到放行（`body-unreadable`）。直接寫、`FOO=1`、`( )`、`$( )`、管線和以前相同；`time`、`!` 前綴以前認不出（不檢查），現在認得：本文讀得到而缺依據行會擋下（變嚴） |
| 2 | 寫在函式、`{ }`、`for`、`while`、`until`、`if`、`case` 裡，單行或多行（`do` 換行再 `gh`、`do echo …; gh …`、`do test -f … && gh …`、迴圈裡 `N=$(gh issue create … "$f")`、區塊裡第二個指令），本文讀得到 | 查依據行（以前沒檢查） |
| 3 | 同第 2 列，本文讀不到（`"$1"`、`"$f"`、迴圈變數） | 擋下，原因代號 `nested-issue-create`，訊息給直接開票的寫法 |
| 4 | 一個指令兩個以上的開票 | 各自判斷，任一個該擋就整個指令擋下。例：迴圈裡的子票（`--parent` 是地圖，放行）加最外層缺依據行的規格，擋下 |
| 5 | `echo`、`printf`、`grep`、`rg`、`cat`、`git commit` 訊息、寫檔的 heredoc 或引號字串裡提到 `gh issue create` | 不算開票，放行（`not-issue-create`） |
| 6 | `gh issue comment`、`gh issue edit`、`gh pr create`、`gh issue list` 等不是開票的 `gh` 指令 | 不算開票，放行 |
| 7 | `gh issue create --help`（或 `-h`） | 不算開票，放行。修正誤判，不是放寬規則 |
| 8 | `gh api` 明寫 `-X GET`、`--method GET`（含 `-XGET`、`--method=GET`），例如 `gh api -X GET repos/o/r/issues -f state=open` | 不算開票，放行。修正誤判，不是放寬規則 |
| 8a | 第 7、8 列的陳述含 `#`（可能是註解，旗標其實不在指令裡），或方法旗標出現兩次以上（後面的才算數）：`gh issue create … # 旗標見 --help`、`gh api … # 不是 -X GET`、`gh api -X GET … -X POST …` | 最保守：不套用第 7、8 列，照開票判斷。不另外解析註解 |
| 9 | 包在 `bash -c`、`sh -c`、`eval`、`xargs` 裡的開票 | 沒處理，和以前相同：認不出就放行 |
| 10 | `gh issue comment 5 --body "…gh issue create…"` 這類引號裡提到開票字樣的指令 | 以前的正規式判成開票，這次沒改（和以前相同） |

這一次放寬只有兩類：第 7、8 列（修正誤判）與下表 B（決策紀錄在 `origin/dev`）。其餘判斷都是變嚴或不變。

**決策紀錄（`ADR-<編號>`）是否存在**

| # | 情況 | 結果 |
|---|---|---|
| A | 目前資料夾的 `docs/adr` 有以 `<編號>-` 開頭的檔 | 通過（不查 `origin/dev`，不多花時間） |
| B | 目前資料夾沒有，本機記錄的 `origin/dev` 有 | 通過（放寬） |
| C | 兩邊都沒有 | 擋下（`basis-adr-not-found`），訊息寫查過「目前資料夾的 `docs/adr`」與「本機記錄的 `origin/dev`」，提醒先執行 `git fetch origin dev` |
| D | 目前資料夾沒有，`origin/dev` 讀不到（沒有這個分支記錄、不是 git 倉庫、git 失敗） | 擋下，和以前相同；訊息只寫查過目前資料夾，並說明沒有查到 `origin/dev` |
| E | 找不到 `docs/adr` 資料夾 | 這個開票放行並留紀錄（`github-unavailable`，和以前相同），其他開票照樣判斷 |

`origin/dev` 的查法：在 `docs/adr` 所在的 repo 執行 `git ls-tree --name-only refs/remotes/origin/dev:docs/adr`，只讀本機已有的記錄，不連網路，用完整的參照名稱，不會被同名的本機分支或標籤取代。呼叫 git 時清掉 `GIT_` 開頭的環境變數（`skill-approval.mjs` 的 `cleanGitEnv`）。只在 A 不成立時才呼叫，所以決策紀錄查得到的一般開票，多花的時間是 0。

**限制（不在 #1413 的範圍）**

- 只認 `!`、`time`、`time -p`、環境變數指定這幾種前綴。`env -i`、`sudo -u x`、`command`、`nohup`、`exec` 等其他前綴後面接的 `gh issue create` 不會被認成開票。
- 「開票前必須先載入 skill」的檢查（`artifact-gate-lib.mjs` 的 `decideArtifacts`）與 `activity.mjs` 仍用舊的辨識（正規式），函式與迴圈裡的開票在那兩處還是認不出。
- 第 9、10 列。

### 派工的前置檢查（#574）

2026-12-03 的事件：使用者要把租屋前台納入 Phase 1，這是新的大範圍。主控沒有先立地圖，直接派了盤點、兩份 `research`、一個 `deep-research` 與一個 `prototype`。每份派工單都寫了 `skill：` 行，派工閘門全部放行，因為它只檢查格式。

程式判斷不出需求算不算大範圍，所以改查一個查得到的事實：派工單的票是否掛在地圖或規格底下。函式在 `precondition-lib.mjs`，由 `dispatch-roles.mjs` 呼叫。

| 派工單含的 skill | 必須有票號 | 票必須符合下列任一項 |
|---|---|---|
| `research`、`deep-research`、`prototype` | 是 | 票是地圖、票的上層票是地圖、票是規格、票的上層票是規格 |
| `to-spec` | 是 | 票是地圖、票的上層票是地圖、票有以「【定案】」開頭的留言 |

- 地圖與規格的判斷用 `completion-checks.mjs` 的 `isMapIssue` 與 `isSpecIssue`，與完成檢查表同一處，不另立標準。地圖是帶 `wayfinder:map` 標籤的 issue。規格是有七個固定章節而且帶 `ready-for-agent` 標籤的 issue（`checkSpecIssue` 的標準）。「定案」階段標記取自對照表 `checkpoints.comment.stages`。
- 沒有票號時，直接擋下，不呼叫 GitHub。訊息寫明：新的範圍先用 `wayfinder` 立地圖，再把這項工作開成地圖的子票。
- 有票號時，用一次 `gh api graphql` 查票、上層票與最近 30 則留言。票不符合時擋下，訊息列出查到的票（標籤、上層票）與缺少的關係。
- 只有派工單含上表的 skill 時才呼叫 `gh`。其他派工（`none`、`implement`、`tdd` 等）不查，不會變慢。
- 查不到時放行：沒有網路、`gh` 出錯、輸出不是預期的 JSON、逾時、前置檢查自身出錯。`gh` 逾時是 6 秒（環境變數 `SKILL_FLOW_PRECONDITION_TIMEOUT_MS` 可改），小於 hook 的 10 秒上限。
- 確實不需要 skill 的查詢，維持寫「`skill：none`，理由」，不受影響。
- 使用者在提示寫 `[skip-flow]` 時，放行下一個被擋下的派工，用法同其他閘門。
- 每一次判斷留一筆紀錄（`type` 是 `dispatch`）。`reason` 是 `precondition-no-ticket`、`precondition-not-under-map-or-spec`、`precondition-spec-not-decided`（都是 `block`）、`precondition-ok`（`allow`）、`precondition-unknown`（`note`）。`npm run skill-flow:gate-stats` 算得到。紀錄不含提示全文。
- 限制：票的父子關係與標籤是查詢當下的狀態。立了地圖卻沒把票掛成子票，會被擋下，這是預期的結果。
- `enforce` 維持 `true`。

### 建地圖 issue 的前置檢查（#575）

2026-12-03 的事件：主控補立地圖時，目的地直接取自使用者的原話，沒有照 `wayfinder` 的步驟 1 先逐題定案、整理用詞。完成檢查表已有 `wayfinder` 項目，但它只在工人回報完成時執行。`wayfinder` 的執行者是主對話，主控建地圖 issue 時只經過產出物閘門，而產出物閘門只查有沒有載入 `to-spec`、`to-tickets` 或 `wayfinder`。

現在產出物閘門在建帶 `wayfinder:map` 標籤的 issue 之前，另查發出者在同一個對話載入過下列三項。

| 必須載入 | 在 `wayfinder` 流程裡的作用 |
|---|---|
| `wayfinder` | 立地圖的流程本身 |
| `grilling` 或 `grill-with-docs` 其中之一 | 步驟 1：逐題定案這張地圖的目的地 |
| `domain-modeling` | 步驟 1：整理這張地圖用到的領域用詞 |

- 標準與完成檢查表的 `wayfinder` 項目來自同一處：`completion-checks.mjs` 的 `WAYFINDER_PREREQS` 與 `MAP_LABEL`，不重複定義。完成檢查表因此也接受 `grill-with-docs` 代替 `grilling`，因為它內含 `grilling`（對照表的 `wraps`）。
- 缺任一項時擋下。訊息寫出缺哪一個與它在 `wayfinder` 流程裡的作用。判斷紀錄的 `reason` 是 `map-prereq-missing`。
- 三項都載入時放行，`reason` 是 `map-prereqs-loaded`。
- 建一般的子票（沒有 `wayfinder:map` 標籤）不受影響，仍照 `issueCreateOwners` 判斷。
- 偵測的寫法：`gh issue create` 的 `--label`、`-l`（含 `=` 與逗號分隔），以及 `gh api` 對 `repos/<o>/<r>/issues` 的 `labels[]=` 欄位。限制：標籤放在 `--input` 檔案或變數裡時看不到，視為一般 issue。
- 載入紀錄讀不到、程式出錯時放行並留紀錄（`load-log-unreadable` 或 `errors.jsonl`）。使用者在提示寫 `[skip-flow]` 時，放行下一個被擋下的操作。
- 這一項不呼叫 GitHub。載入以發出者自己為準，子代理不能借主控的載入。
- `enforce` 維持 `true`。

### 同一個指令的 `git add` 與 `git commit`（#732）

- 受保護檔案閘門在 commit 前判斷指令的形狀。同一個指令有 `git add` 與 `git commit` 時擋下，不看改了哪些檔。訊息要求先執行 `git add`，再用另一個指令執行 `git commit`。
- 原因：閘門在指令執行前判斷，此時 `git add` 還沒執行，暫存區是空的，S2-05、S2-07 也一樣。分成兩個指令之後，它們讀得到暫存區，不必另改。
- 總開關 `enforce` 不是 `true` 時只記錄（判斷紀錄的 `reason` 是 `add-and-commit-in-one-command`）。使用者的 `[skip-flow]` 照舊放行。

### commit 前的檢查看實際提交的資料夾（#1304）

三次事故（PR 1301、1332、1361）的原因相同：對話的目錄是主資料夾，指令用 `cd <工作樹的完整路徑> && git commit …` 提交，檢查看到主資料夾的暫存區（空的），判成沒有受保護檔案，CI 的 `skill-flow-protected-files` 才擋下。子代理每個指令前目錄都會回到主資料夾，所以子代理一律會碰到。

做法和 #1364 的合併指令一樣：只接受簡單、算得準的寫法，其餘擋下並給可以照抄的寫法，不去算複雜寫法的資料夾（第 3 輪，主控定案）。程式在 `commit-ops.mjs`，只給 commit 檢查用。共用的 `command-ops.mjs`（`findOperations` 的目錄推算與 `splitStatements`）的行為和基準版 2fa5277d4 完全相同，只多了幾個給 `commit-ops.mjs` 用的欄位（`begin`、`depth`、`pipeOut`、`background`）。這一點用語料逐一比對新舊輸出驗證過（含 cwd，差異 0，數字在 PR 本文），是一次性驗證，驗證用的測試與基準版原檔已刪除，不留在 repo；日後要再動共用函式，必須重做這個比對。

接受的寫法：

- commit 陳述在最外層，不在括號、命令替換、反引號、迴圈、條件、函式、大括號群組、背景、包裝程式或餵給 shell 的 heredoc 裡。後面接 `| tail` 這類輸出管線可以；管線前面餵內文給 `git commit -F -` 也可以。
- `git -C <路徑> commit`：路徑是完整路徑，或同一個指令前面用字面值指定過的變數（`$W`、`${W}`、`"$W"`）時，直接用它，不看前面的 cd。相對路徑相對於目前的目錄（事件的目錄加上前面最外層的字面 cd）；前面有算不準的 cd 時不認。後面的 `-C` 相對於前一個。
- 沒有 `-C` 時：前面沒有任何 cd、pushd、popd，用事件的目錄。前面有的話，只認最外層、以 `&&`、`;` 或換行串接、目標是字面路徑（或字面值指定過的變數）的 `cd`。`cd` 接在別的指令後面（`echo a && cd W && git commit`）時，commit 必須在同一串 `&&` 裡；這串結束之後才 commit，`cd` 可能沒執行，不認。
- 變數只認最外層、字面值的指定（含 `export`）；在括號、條件、迴圈裡指定、被命令替換覆寫的變數，算不出來。
- 認得的其他寫法：`git -c k=v`、`/usr/bin/git`、開頭的環境變數指定與 `env`、`time`、`!`、管線、`&&`、`||`、`;`、換行、反斜線換行（下一行有縮排也算）、`2>&1`。一個指令有多個 commit 時各查各的資料夾，trailer 各寫進自己的那個 commit。

擋下的寫法（`reason` 與原因）：

| `reason` | 原因 |
|---|---|
| `commit-nested` | commit 在括號、命令替換、迴圈、條件、函式、大括號群組或背景裡。要求拆成單獨一個指令 |
| `commit-path-unknown` | 前面任何一個 `cd`、`pushd`、`popd` 寫在括號、命令替換、管線、背景、條件、迴圈裡，或用 `\|\|` 串接，或目標算不出來（變數、命令替換、`cd -`、引號外的萬用字元 `*`、`?`、`[`、`{`、`~名稱`），而 commit 沒有用 `-C <完整路徑>`：不去算它會不會影響。另外：`-C` 的路徑算不出來（變數、命令替換、萬用字元）；資料夾不存在或不是資料夾（同一個指令才建立的也算）；`--git-dir`、`--work-tree`、環境變數 `GIT_DIR`、`GIT_WORK_TREE` 一律擋下，請改用 `-C`。`${名稱}` 不是大括號展開。`cd`、`pushd` 的目標是沒加引號的命令替換（`cd $(git rev-parse --show-toplevel)`、`cd /repos/$(basename x)`）時，陳述被命令替換切斷，一律算不準。算出來的資料夾和事件的目錄不同、而且不是 git repo（也不在 repo 裡）時也擋下，不走「讀不到就放行」；事件的目錄本身不是 repo 時維持原本的放行 |
| `commit-wrapped` | 包裝類：`bash -c`、`sh -c`、`eval`、`xargs`、`timeout` 等後面接的內文；餵給 shell 的 heredoc（`<<` 後面有沒有空格都算、輸出導到檔案也算）、here-string、`source /dev/stdin`、管線前面的 `echo`、`printf`、`cat` heredoc；雙引號或反引號的命令替換裡的指令。外層可再有 `timeout`、`env`、`sudo`。只要內文出現 `git`、可有全域選項、再接 `commit` 這個子指令，不論有沒有變數，一律擋下（`echo "$(echo git commit)"` 也擋，因為看不出 `git` 是指令還是文字）。命令替換裡只是別的指令（例如 `cat` 的 heredoc 內文提到 git commit）不擋 |
| `commit-unparsable` | 引號沒配對、切不開、而且讀起來像 `git commit` 的指令 |
| `commit-unrecognized` | 保底：基準版的正規式（`git commit` 接在行首或 `;`、`&`、`\|`、`(` 之後）在去掉註解與 heredoc 內文、引號之後命中，而解析沒有認出它也不是包裝類。程式讀不懂的陳述才會走到這裡（例如巢狀引號太深）；能確定是文字（`echo`、`grep`、commit 訊息、寫檔的引數、`git commit-tree`）時不擋。另一條路：`git` 陳述被沒加引號的命令替換切斷、還沒讀到子指令（`git -C $(git rev-parse --show-toplevel) commit`、`git -c user.name=$(whoami) commit`），而同層後面的陳述以 `commit` 開頭時，也走這裡。`git commit -m $(date +%s)` 這種 commit 之後才被切斷的，資料夾算得準，維持接受 |

所有擋下的訊息都給可以照抄的寫法：`git -C <完整路徑> commit …`，單獨一個指令；或 `cd <完整路徑> && git commit …`（`cd` 與 `git commit` 必須在同一個指令裡：子代理每個指令都從主資料夾開始，不能分成兩個指令）。

其他規則：

- 不是提交的指令不處理，也不改寫：`git log --grep commit`、`git commit-tree`、`git merge --no-commit`、`echo "git commit"`、heredoc 內文與引號裡提到 commit 的文字、`git config alias.ci commit`。原本的正規式只看「分隔符號或換行加 `git commit`」，所以 `git commit-tree`，以及 heredoc 內文、引號裡文字中某一行開頭或接在 `&&`、`;`、`|` 後面的 `git commit`，都被當成 commit，連 heredoc 內文與 `gh issue comment` 的本文都被插入 `--trailer`。`git log --grep commit`、`echo "git commit"` 原本就不會被當成 commit。
- 載入紀錄算發出指令的那一個（和產出物閘門、檢查點閘門同一份 `readLoads`）：子代理只算自己的載入，主對話也只算自己的。`Skill-Loaded` 只列發出者自己載入的 skill。這是實作決定，不是票的要求：票的第 3 則留言只要求子代理的載入算子代理自己的；主對話不算子代理的載入，是為了讓同一份 `readLoads` 的規則一致。擋下訊息寫明出路：主對話先載入該 skill，或由載入過的子代理提交。
- 總開關 `enforce` 不是 `true` 時，上面的擋下只記錄（判斷紀錄 `action: warn`）並放行。有 commit 可以插入紀錄時（`commit-nested`、`commit-path-unknown`），commit 照樣寫 `Skill-Flow-Record` 與這個對話的 `Skill-Loaded`，沒有 `Skill-Flow-Pass`（程式不知道有哪些檔案）。**包裝類、引號沒配對、保底（`commit-wrapped`、`commit-unparsable`、`commit-unrecognized`）放行時不寫紀錄**：沒有可以插入 `--trailer` 的 commit，指令原樣執行。使用者的 `[skip-flow]` 放行這一次指令（一個指令算一次操作），規則同上；授權只給主對話，子代理沒有。CI 的 `skill-flow-protected-files` 仍會查這個 commit 的受保護檔案：沒有負責 skill 的載入紀錄也沒有 `Skill-Flow-Pass` 時，PR 仍會失敗。
- 放行改寫指令時，註解會被去掉（程式用去掉註解的版本找位置），其餘原樣，只在每個真的 commit 的 `commit` 這個字後面插入 `--trailer`。
- `atlas-gate.mjs`（S1-10）：它第一道的 commit 判斷（`COMMIT` 正規式）沒有改，只認得 `git commit`，不認得 `git -C <路徑> commit`，所以 `git -C W commit` 不會觸發圖冊的檢查。它後面取出 commit 操作的 `commitOps`（`atlas-checks.mjs`）呼叫 `protected-files.mjs` 的 `isGitCommit`，改用這次的解析（只改變陳述本身是 `git -C … commit` 這類寫法時的判斷）。
- 測試：`commit-rules-1304.test.mjs`（規則表，接受的每一筆用真實的 bash 執行一個印出目錄的假 git，核對資料夾與 trailer 位置）、`commit-corpus-1304.test.mjs`（語料比對，基準版的正規式凍結在測試裡）、`commit-path-1304.test.mjs` 與 `commit-path-1304-r2.test.mjs`（經過 hook 的端到端，真實的 git 暫存 repo 加 worktree）。語料與規則表只涵蓋裡面列的寫法。commit 自己的訊息（`-m "$(cat <<'EOF' … EOF)"`、`-F -` 的 heredoc）裡獨立一行的 `cd`、`pushd`、`popd` 不算 cd，不會因此擋下。
- 限制：`git commit --amend` 帶新訊息（`-m`、`-F`）時，舊 commit 訊息尾端的 trailer 不會保留，只有這次檢查寫的；`git commit <路徑>`（只提交指定路徑）、`git merge`、`git cherry-pick`、`git rebase` 產生的 commit 不在檢查範圍，和先前相同；`git -C` 與 `cd` 之外改變資料夾的方式（`alias`、函式、`GIT_DIR` 以外的環境變數）認不出來。
- 程式認不出、要靠 CI 擋的寫法（審查列出；CI 的 `skill-flow-protected-files` 仍會查每個 commit 的受保護檔案，沒有負責 skill 的載入紀錄也沒有放行紀錄就失敗）：背景執行的括號群組（`cd /別處 && (npm run dev) & git commit`）；`a && cd W && b || git commit`（`||` 之前的 `&&` 串到底是否執行）；變數改值（`+=`、`unset`、`source` 進來的檔案）；`GIT_DIR=$(…)`、`GIT_WORK_TREE=$(…)`（陳述被切斷，環境變數不被認得）；`env -C <路徑> git commit`；`sudo -u <使用者> git commit`；經 `scripts/heavy.sh` 等包裝腳本執行的 commit；寫在腳本檔裡、由指令執行的 commit；`alias`、shell 函式定義在別的指令裡；被沒加引號的命令替換切斷、而切斷之後才出現子指令的 git 寫法，只認得「同層後面的陳述以 `commit` 開頭」這一種，`git -C $(…)/sub commit`（切斷後的字接在路徑後面）、`git -C $(…) --no-pager commit`（切斷後先接全域選項）、`git commit -m x --author=$(…) -a`（`-a` 在命令替換之後，程式讀不到，未暫存的已追蹤檔案不會被算進去）仍認不出。

### 檢查腳本的路徑（#732）

- `tool-run` 紀錄的圖，取自自我檢查腳本的輸出：每張圖一行 `OK <路徑>` 或 `FAIL <路徑>`。圖有兩張以上時，紀錄多一個 `targets` 欄位列出每一張圖，完成檢查用它比對報告的來源檔。迴圈與變數因此不必展開。
- 幾何檢查腳本只印摘要行。同一個指令也執行自我檢查時，幾何檢查的紀錄借用自我檢查輸出的那組路徑。輸出有多個摘要行時，任一行的問題數不是 0 就算有問題。
- 同一個指令執行兩支腳本時，兩種檢查各記一筆。
- 輸出取不到路徑時，用指令裡最後一個 `.html` 路徑。

### commit 標題的 CI 檢查（#732）

- workflow `skill-flow-check.yml` 的工作 `skill-flow-commit-titles` 執行 `scripts/ci/check-commit-titles.mjs`，檢查 PR 內 base 之後的每個 commit。它跑 PR 自己的程式，和 `skill-flow-tests` 相同。
- 只有一個上層 commit 的 commit：標題必須以 `#<數字>` 或「合併」開頭。合併 commit（兩個以上上層）：標題以「合併」、`Merge ` 或 `#<數字>` 開頭時放行。標題是空的時一律失敗。
- 2026-12-21 起，合併 commit 得以票號開頭。原因：已部署的合併 commit 65efbddb9 以票號開頭，被這項檢查擋下。這項檢查要擋的是 rebase 造成的空標題，票號開頭符合原意。
- 失敗時列出每個不合格的 commit 與它的標題。
- 原因：rebase 時 git 把 `#` 開頭的標題行當成註解刪掉，commit 因此沒有標題。這份檢查只在 CI 擋下結果，不處理 git 的註解字元設定。
- 這個工作要不要設成 `dev` 的必要檢查，由使用者決定。這份規格不改分支保護。

### S2-07 擋下「【查核】」開頭的留言（#732）

設計圖的決策票收到以「【查核】」開頭的留言時，S2-07 擋下。訊息提示改用「【決定查核】」，並列出留言的三個部分：報告原樣與摘要值、處理結果、修正之後的摘要值。設計圖的決策票的判斷：票的草案資料夾或定案資料夾有來源檔，或票的定案留言答「畫」。其他票的「【查核】」留言不擋。

### 閘門在真實工作方式下的判斷（#372）

- 載入紀錄跨資料夾（#732）：產出物閘門、檢查點閘門與受保護檔案閘門查載入時，依序查 hook 執行處的資料夾、主要工作目錄的資料夾、主要工作目錄的每個 worktree 的資料夾（`sharedLogDirs`）。worktree 的清單讀主要工作目錄的 `.git/worktrees/*/gitdir`，不執行 git，資料夾不存在的 worktree 略過。這樣對話切換工作目錄之後，兩個方向都讀得到先前的載入。載入仍以發出者自己為準：同一個 `session_id` 與 `agent_id`（主控沒有 `agent_id`），子代理不能借主控的載入，別的對話在別的 worktree 的紀錄不算。角色標記不變，仍只讀自己的資料夾。
- 一個 Bash 指令切成陳述（`command-ops.mjs`）：以分號、`&`、`|`、換行、括號與 `$(` 為界，引號內、反斜線之後與 heredoc 內文不切。`cd`、變數指定與 heredoc 之後的操作都找得到。
- 每個受檢查的操作（留言、關票、開 PR、建 issue）各檢查一次，各留一筆判斷紀錄，包括放行的（`reason` 是 `loaded`）。紀錄有 `op_index` 與 `op_count`。指令裡沒有受檢查的操作時不記。指令有任一操作被擋下，整個指令被擋下。
- 內文用檔案傳入（`--body-file`）時，程式讀該檔案判斷階段標記。相對路徑以指令內最近的 `cd` 為準。同一個指令先寫檔再傳入時，用寫入的內容。留言的內文讀不到時擋下（#1270，見「留言的辨認」）。建 issue 的內文讀不到時放行，留 `body-unreadable`。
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
- `--dir` 可重複，加讀其他資料夾，例如封存在 repo 外的資料夾。每個資料夾本身與往下三層內的判斷紀錄都會讀。同一個檔案從多個路徑讀到只算一次。
- `--since` 與 `--until` 用 `ts` 的日期限定範圍，含頭含尾。範圍外的筆數另外列出。
- 輸出分兩部分：各閘門（`dispatch`、`artifact`、`checkpoint`、`commit-gate`，與每道新檢查的 `check:<編號>`）的次數，以及依原因代碼、來源、代理類型分組的次數。每組有四種次數：`block` 擋下、`warn` 開關關閉時本會擋下而只記錄、`allow` 放行、`note` 放行並留註記。
- 來源是 `controller`、`worker`、`subagent` 或 `unknown`。派工紀錄直接有來源，產出物紀錄取自 `role`，其餘紀錄有 `agent_id` 時算 `subagent`，否則是 `unknown`。
- 壞掉或格式不符的行略過並計數，指令不中斷，結束碼一律是 0。
- 輸出只含閘門、原因代碼、來源、代理類型與次數。不含提示內容、`skill_line` 與個資。字串欄位只留英數字與 `_.:-`。
- 派工閘門的放行次數只算 `skill-ok`（照規則寫了 skill）與 `none-with-reason`。#389 之前的紀錄沒有 `skill-ok`，所以舊紀錄的派工放行次數偏低。

### 流程第一步卡（#573、#669）

- 卡在這份文件最前面，起訖標記是 `<!-- first-step-card:start -->` 與 `<!-- first-step-card:end -->`。卡只有這一個來源，程式與測試都從這裡讀，不另存副本。
- 卡交付的時間點有兩個：對話開始（`startup`、`resume`、`clear`），與壓縮之後（`compact`，#669）。兩個時間點都由 `session-start-check.mjs` 把卡的全文放進 `additionalContext`，與 `[skill-flow 警告]` 同一則。壓縮之後重新交付，主控才仍知道流程的位置。卡讀不到時只在 `errors.jsonl` 留紀錄。
- 使用者送出提示時不附流程提醒（#669 刪除）。卡只在上面兩個時間點交付，每則提示不再多一段雜訊。
- 子代理的回報、其他對話的訊息、背景通知，與工作對話內的工人，不收到卡。工作對話用 `mark-worker.mjs` 的角色標記判斷，讀不到標記時當作主控。
- 卡不受 `enforce` 控制，因為它們不擋下任何操作。程式出錯時一律放行，結束碼是 0。
- 這兩個時間點只交付內容，不擋下任何操作，所以沒有「只記錄」狀態，`checks` 也沒有登記。

### 緊急出口 `[skip-flow]`

- 只有使用者親自送出的提示算數。程式用事件 `UserPromptSubmit` 的 `prompt` 欄位判斷。模型寫的文字、工具輸入與輸出、檔案內容都是別的事件，含這個標記也不放行。
- 子代理的回報、其他對話的訊息與背景工作的通知，送達時也是沒有 `agent_id` 的 `UserPromptSubmit`。真實事件的欄位與使用者親自輸入時完全相同：`cwd`、`hook_event_name`、`permission_mode`、`prompt`、`prompt_id`、`scratchpad_dir`、`session_id`、`session_title`、`transcript_path`。欄位分辨不出來，所以程式再看 `prompt` 的包裝標記：開頭是 `Another Claude session sent a message`、`[SYSTEM NOTIFICATION` 或 `<system-reminder>`，或任何位置有 `<agent-message`、`<cross-session-message`、`<task-notification` 標籤，就判為轉送的訊息。
- 判為轉送的訊息含標記時，不寫授權，在 `.skip-flow.jsonl` 留一筆 `skip-flow-ignored`（原因 `relayed-message`）。這類訊息也不會讓使用者先前沒用掉的授權失效。
- 提示來源分三種（#1145，`promptSource`）：使用者在這個對話親手打的字（`typed`）；伺服器標明是使用者本人的訊息，即決定卡的選擇（`principal`）；其他轉送的訊息（`relayed`）。使用者本人的訊息是專案對話的 `<wake>` 裡 `from="human"` 且 `trust="principal"` 的 `<message>`，與轉述裡伺服器附的 `<cited author="user">`。協調者的轉述 `<relay>` 與 `<wake>` 本身判為轉送；`<note>` 裡出現的這兩種標記是協調者寫的，不算。
- 前兩種都算使用者的回覆：寫 `user-reply` 活動（欄位 `source` 記來源），`[skip-flow]` 寫授權（欄位 `source`）。使用者本人的訊息只看使用者寫的內文有沒有標記，協調者在同一則提示寫的標記不算。
- 來源是 `principal` 的授權不放行不可復原的操作（`isIrreversibleCall`）：刪除檔案（`rm`、`unlink`、`shred`、`git rm`、`find -delete`）、強制推送、刪遠端分支或本機分支、硬重設、`git clean -f`、`gh` 的刪除指令、`gh api` 的 DELETE、資料庫的刪表、刪資料與清空（指令裡要有資料庫用戶端，只在訊息文字提到不算），以及名稱含 delete 的 MCP 工具。這時授權保留，留一筆 `skip-flow-refused`（原因 `irreversible-needs-typed`）。這些操作要使用者在這個對話親手打 `[skip-flow]`。
- 限制：這個判斷靠包裝標記。標記改版時判斷會失效，出現未辨識的包裝時必須更新 `skip-flow.mjs` 的 `RELAY_PATTERNS`。使用者自己貼上這些標記時，程式不授權，使用者必須重新輸入。hook 實際收到的 `prompt` 內容是否與主控看到的包裝相同，沒有取得提示內容佐證，只有上面的欄位紀錄。
- 反引號包住的 `[skip-flow]` 不算，方便使用者在說明文字裡討論這個標記。
- 授權放行「下一個被擋下或警告的操作」，用掉就失效。使用者送出下一則提示時，沒用掉的授權也失效。
- 子代理的操作（事件有 `agent_id`）不消耗授權。工作對話是獨立的對話，使用者在那個對話寫標記。
- 已接上的閘門：派工閘門、產出物閘門、檢查點閘門、commit 檢查。完成檢查不接。
- commit 檢查放行時，commit 帶 `Skill-Flow-Pass: skip-flow <路徑>`（見 `COMMIT-RECORDS.md`）。
- 紀錄在 `.claude/skill-flow-loads/<session_id>.skip-flow.jsonl`，不記提示全文。
- 統計：`npm run skill-flow:skip-stats`。加 `-- --git <範圍>` 可數 commit 上的放行行，加 `-- --since YYYY-MM-DD` 限定日期，加 `-- --json` 輸出 JSON。

## 新檢查的共用做法（#662）

規格 #658 的每道檢查都照這一節做。共用的程式是 `check-lib.mjs`，測試是 `check-lib.test.mjs`。

### 狀態

- 對照表的 `checks` 欄位登記每道檢查：`"R-01": { "status": "log-only" }`。`status` 只有 `log-only`（只記錄）與 `block`（擋下）。沒登記或寫錯時是 `log-only`。
- 新的檢查一開始是 `log-only`。試跑沒有誤擋之後，改成 `block`。
- 總開關 `enforce` 不是 `true` 時，所有檢查都只記錄。
- 狀態是 `block` 且 `enforce` 是 `true` 時，違規才擋下。其他情況違規只留紀錄，操作放行。

### 接上一道新檢查

1. 在對照表的 `checks` 加 `"<編號>": { "status": "log-only" }`。
2. 寫判斷函式 `evaluate(event, ctx)`，回傳 `{ violation, reason, message }`。`reason` 是原因代號，只用小寫英數與 `-`。`message` 寫出缺哪一項與怎麼補。
3. 在 hook 入口呼叫 `await runCheck({ id: '<編號>', evaluate }, event, map)`。回傳的 `action` 是 `block` 時，入口把 `message` 寫到 stderr 並以結束碼 2 結束，其他情況結束碼 0。
4. 先寫會被擋下的案例（狀態 `block`），再寫狀態 `log-only` 時放行並留紀錄的案例。範例在 `check-lib.test.mjs`。
5. 在下方的檢查表加一列。
6. 在 `block-cases.mjs` 的 `BLOCK_CASES` 登記步驟 4 那個會被擋下的案例（測試檔與名稱的一段字）。沒登記時，`block-cases-687.test.mjs` 失敗，CI 的 `skill-flow-tests` 工作也失敗（#687）。

### 結束回合的檢查（#668）

主控結束回合（Stop）的檢查共用 `stop-lib.mjs` 的 `runStopChecks`，入口在 `completion-gate.mjs`。接法：

1. 對照表 `checks` 登記 `"<編號>": { "status": "log-only" }`。
2. 把 `{ id, evaluate }` 加進 `stop-checks.mjs` 的 `createStopChecks` 陣列。
3. `evaluate(event, ctx)` 用 `ctx.records()` 查這個對話做過什麼。要新的活動種類時，在 `activity.mjs` 的 `extractProofActivities` 加偵測。
4. 擋下的次數（同一個回合最多 2 次，各檢查合計）與 `[skip-flow]` 由 `runStopChecks` 處理，檢查自己不寫。
5. 檢查表加一列，試跑模組仿 `proof-check-s1-06.mjs`。

### 判斷紀錄

- 每次呼叫 `runCheck` 留一筆，寫在 `<session_id>.decisions.jsonl`。欄位：`type`（`check:<編號>`）、`check`（編號）、`status`、`reason`（原因代號）、`action`，加上每筆紀錄共用的 `ts`、`session_id`、`agent_id`、`agent_type`、`event_keys`。
- `action` 的值：`allow` 沒違規、`block` 擋下、`warn` 違規但只記錄、`note` 檢查自己出錯而放行。
- 紀錄不含提示、回覆與留言的內容，也不含 `message`。
- `ms`（#1346）：這次判斷花的毫秒數，只記數字。閘門統計指令的每一組多顯示平均與最長毫秒數（沒有 `ms` 的舊紀錄不算進平均）。
- 閘門統計指令（`npm run skill-flow:gate-stats`）依 `type` 分組，所以每道檢查各有一列，算得出擋下與放行的次數。

### 查 GitHub 的時間總額（#1346）

查 GitHub 的次數與時間有上限，因為 `spawnSync` 是同步的，`runCheck` 的單項逾時計時器在查詢期間不會觸發。

| 時間點 | 總額 | 套用處 |
|---|---|---|
| 主控結束回合（Stop，沒有 `agent_id`） | 10 秒 | `stop-lib.mjs` 的 `runStopChecks` 整次共用一份 |
| 關票、提交（`atlas-gate.mjs`）、發佈知識庫等 PreToolUse | 8 秒 | 每個 hook 整次共用一份（hook 的逾時是 10 秒）；`runCheck` 在沒有總額時為單道檢查自己開一份 |
| 工人回報完成（SubagentStop、SubagentHandback） | 不套用 | 行為不變 |

- 批次查詢（`ghFetchCommentsMany`）卡住時不用完全部的總額，要替後面的檢查留時間：逾時是 min(剩餘, max(4000, 剩餘 - 4000))，結束回合開始時 6 秒，發佈、關票、提交 4 秒，沒有總額時 30 秒；續頁用同一個算法。
- 做法在 `gh-lib.mjs` 的 `withGithubBudget`：剩餘時間當每次 `gh` 的逾時；用完時 `runGh` 立即丟 `GithubUnavailable`，不再開 `gh`。`runCheck` 放行並留 `github-unavailable`，沿用既有的「逾時放行」，沒有新增別的放行。
- 同一次執行裡同一張票的留言只查一次（`comment-store.mjs`，S1-02、S1-06、S1-08、S1-09、S1-10、S2-02 共用）。需要多張票時用一次 GraphQL 取回（`atlas-checks.mjs` 的 `ghFetchCommentsMany`，每批 40 張）；一張票超過 100 則留言時用游標續頁取完，較新的定案留言不會漏。
- 檢查的狀態（`log-only`、`block`、`enforce`）沒有因此改變。

### 出錯時放行

`runCheck` 在下列情況一律放行，留一筆 `action: note` 的紀錄，並在 `errors.jsonl` 記一筆錯誤（逾時與查不到 GitHub 也記）：

| 情況 | 原因代號 |
|---|---|
| 判斷函式丟出錯誤 | `check-error` |
| 判斷函式超過逾時（預設 5,000 ms） | `check-timeout` |
| 判斷函式丟出 `GithubUnavailable`（查不到 GitHub） | `github-unavailable` |

載入紀錄由 `ctx.hasLoaded(skill)` 提供。它只看發出者自己的紀錄，子代理借不到主控的載入。

### 檢查表

每道檢查一列。後面的檢查票各加一列。

| 編號 | 條件 | 時間點 | 擋下什麼 | 限制 |
|---|---|---|---|---|
| S1-01（#664，狀態 log-only）所有工具都經過檢查程式 | 任何工具呼叫。包含 MCP 工具、送檔、發佈頁面、對話內的示意。 | 工具呼叫前（PreToolUse，不設 matcher）。程式在 `tool-gate.mjs`。 | 不擋下任何操作。預設動作是放行並留一筆紀錄，沒有「擋下」的條件，所以沒有試跑與改成「擋下」的步驟。狀態登記為 `log-only`。 | 紀錄只含工具名稱與發出者（`agent_id`、`agent_type`），不含工具的輸入。判斷紀錄的原因代號：`output-tool-<規則>`（工具在輸出工具表）、`not-in-table`（表上沒有，只記錄）。出錯、逾時一律放行並留 `check-error`、`check-timeout`。 |
| S1-02（#667，狀態 block）交給使用者的圖在三個固定位置，並對得到票 | 輸出工具表上帶 `checks: ["S1-02"]` 的工具（送檔、發佈頁面、對話內的示意），工具輸入裡有設計圖的檔案（副檔名 `.drawio`、`.excalidraw`、`.mmd`，或路徑含 `diagram`、`atlas`、`ticket-<票號>-options`（不分大小寫）的 `.html`、`.svg`、`.png`、`.pdf`；`docs/manual/` 底下的圖是手冊的成品，不算），而且符合下列任一項：來源檔不在三個位置，而且內容（位元組）和三個位置裡任何一個檔都不相同（原因代號 `outside-fixed-locations`；內容相同的複本當成原檔判斷，因為發佈前可能先複製到暫存資料夾）；草案圖的資料夾名稱不是票號（`folder-not-ticket`）或查不到那張票（`draft-ticket-not-found`）；不放圖冊的定案圖的那張票沒有以【定案】開頭的留言（`decided-no-decision-comment`）；設計圖冊的圖不在目錄（`not-in-atlas-directory`）或「依據」是空的（`atlas-row-without-basis`）；發佈知識庫（`docs/km/dist/`）時，目錄有一列對不到「畫，放圖冊」的答案（`km-page-rows-invalid`，判斷同 S1-10）；交付或發佈圖冊的頁面來源檔（`docs/design-atlas/index.html`），因為圖冊只在知識庫看（`standalone-atlas-page`，#1688）。知識庫的 `index.html` 與圖冊頁面，內容（位元組）相同的複本不論檔名與路徑都認得。 | 工具呼叫前（PreToolUse，不設 matcher）。程式在 `tool-gate.mjs` 呼叫 `diagram-source-checks.mjs`。 | 擋下交付，訊息寫出缺哪一項與補法。狀態：`block`（試跑 24 筆擋下，經判斷都是該擋，沒有誤擋）。對話內的示意沒有來源檔，只記錄原因代號 `in-chat-sketch`，不擋。其他檔（畫面截圖、原型、報告圖）只記錄，原因代號 `not-a-design-diagram`。`docs/manual/` 底下的圖只記錄，原因代號 `manual-diagram-record-only`。工具輸入沒有任何路徑（只有內文的發佈）放行，原因代號 `no-diagram-file`。 | 只看工具輸入裡的檔案路徑。只有內文、沒有路徑的發佈（`publish_version` 的 `content`）查不到來源檔，放行。發佈頁面之前只查 S1-10 的判斷。S1-09 依票逐張查，發佈時沒有指定的票，所以沒做。S2-02（#678）已另外加上，見 S2-02 那一列。路徑換算成 repo 內的相對路徑，worktree 的路徑換成主目錄的同一個檔。查不到 GitHub 時放行，原因代號 `github-unavailable`。只有內文、沒有路徑的發佈查不到來源檔，維持放行。程式讀的欄位：`SendUserFile` 的 `files`（字串陣列）、`Artifact` 的 `file_path`、`publish_files` 的 `files[].path`，已對真實事件查證。留言快取（#1346）：發佈知識庫時，目錄各列的依據先用一次批次查詢取回，與 S2-02、S1-09 共用同一份（`tool-gate.mjs` 建一份），同一張票只查一次。 |
| R-06（#676，沒有狀態，不在 `checks`）對話長度提示 | 對話的 context 總量超過 30 萬 token（300000）。總量取自對話紀錄檔最後一筆主對話 assistant 項目的 usage：`input_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens` 三項相加。 | 階段的邊界，在操作放行時：送出定案留言、關票、拆票完成（留言以「拆票完成」開頭）、開 PR、合併 PR。建立規格 issue 不算邊界。程式在 `checkpoint-gate.mjs` 呼叫 `context-notice.mjs`。 | 不擋下任何操作。R-06 是提示，不是檢查，沒有「擋下」的狀態，不登記在 `checks`，也沒有試跑。超過上限時，程式交給主控一段提示：目前的數字、上限、在這個邊界結束對話。下一個對話從地圖與票重新讀起。主控收到後，回覆必須寫出「該開新對話」與下一個指令，這一句不做成檢查。 | 對話紀錄檔讀不到時不提示。只有超過上限的提示留判斷紀錄（原因代號 `over-limit`），其他情況不記。子代理自己的項目不算。總量是最後一次呼叫模型時的輸入量，不含這個操作之後新增的內容。 |
| S1-08（#666、#1014，狀態 block）定案留言有圖的答案 | 票上有以【定案】開頭的留言，而且沒有一則含合格的答案行。合格的答案行有兩種。使用者回答：`圖的答案：<答案>。使用者原話：「<原話>」`，答案三種都可以，原話必須有內容。主控定案：`圖的答案：<答案>。主控定案：「<理由>」。影響商業走向：否`，答案只能是「不畫」或「畫，不放圖冊」，理由必須有內容。行首可帶清單符號與粗體。何時問使用者與「影響商業走向」的判準只寫在 `docs/agents/workflow.md`「畫圖的流程」。 | 關票之前（`gh issue close`，或 `gh api` 把 issue 設成 closed），在 `atlas-gate.mjs`。 | 擋下關票。訊息寫出不合格的原因、兩種合格寫法與判準的位置。下列情況擋下：主控定案缺理由、主控定案卻寫「影響商業走向：是」、沒寫影響商業走向、主控定案「畫，放圖冊」。沒有定案留言的票（例如實作票）放行。主控定案「畫，不放圖冊」時，R-04 照舊要求圖檔路徑。 | 只查答案行的格式與「影響商業走向」那一欄，不查原話是不是使用者說的，也不查主控判斷得對不對（由使用者看定案留言）。同一個指令裡排在關票之前、送到同一張票的留言（`--body`、`--body-file`、heredoc）與 `gh issue close --comment` 的內文，會一併算入，因為它們在關票時還沒上票。留言寫在別的指令裡、還沒送出時查不到。查不到 GitHub 時放行，原因代號 `github-unavailable`。留言快取（#1346）：關票時與 S1-09、S1-06 共用同一份（`atlas-gate.mjs` 建一份），同一張票只查一次。查詢失敗不記住，後面的檢查會重查。 |
| S1-09（#666，狀態 block）答「畫，放圖冊」的票在圖冊目錄 | 票最後一筆合格答案是「畫，放圖冊」，而且圖冊目錄（`docs/design-atlas/README.md`）沒有一列的「依據」含這張票號（`#605` 不會對到 `#60`）。 | 關票之前，同 S1-08。發佈知識庫之前也查（`tool-gate.mjs` 在輸出工具表帶 S2-02 的工具上跑 `createAtlasPublishCheck`）：這個對話送過定案留言的票（活動 `decision-comment` 的票號）逐張查，用一次批次查詢取回留言（#1346）。 | 擋下關票或發佈。訊息寫出缺哪張票與補法。「結束回合時也查」由 S1-06 的票接上，這張票沒做。 | 發佈知識庫之前讀成品所在的工作資料夾的目錄檔，關票時讀目前工作目錄的，都不是 `dev` 上的。目錄讀不到時放行並記一筆錯誤。留言快取（#1346）：查詢失敗不留在快取（`comment-store.mjs`），重查受查 GitHub 的時間總額限制，用完立即放行。 |
| S1-10（#666，狀態 block）圖冊每一列對得到「畫，放圖冊」的答案 | 這次提交改了圖冊目錄，而且有一列不在對照表 `atlasLegacy.ids`，它的「依據」是空的，或依據的每張票都沒有「畫，放圖冊」的答案。 | `git commit` 之前。沒有 `-a` 時看暫存區的目錄，有 `-a` 時看工作目錄。 | 擋下提交。訊息列出對不到的列與補法。現有九張圖（D-01、D-02、D-03、D-07 到 D-12）以 #624 定案第 4 點「全部留著」為答案，記在 `atlasLegacy`，程式不向票查。 | 提交沒改目錄時放行，不查 GitHub。提交改了目錄時仍查全部的列（#1346）：先用一次 GraphQL 批次查詢取回全部依據的票，每張票只查一次，判斷結果不變。只認 `#<票號>` 寫法的依據，決策紀錄編號不算票。上線前試跑只讀這台電腦現在的目錄，沒辦法還原舊提交當時的目錄。 |
| S1-06（#668，狀態 block，試跑 41485 筆擋下 0 筆）主控結束回合時逐列檢查證明登記表 | 登記表 `docs/agents/proof-registry.md` 已生效的列（「成品的位置」與「更新步驟的位置」都沒寫「尚未」）。專案進度：條件由 #677（S2-01）接上，見 S2-01 那一列。S2-01 是 `log-only` 時這一列一律通過，改成 `block` 後才擋。活動紀錄的開票、關票、定案留言、合併 PR、工人回報完成五種觸發，只有「產品相關」的才決定這個回合要不要查這一列（#720）：票是功能清單列出的規格票或它的直接子票，PR 改到後台程式（分類與 CI 共用 `scripts/ci/plan.mjs` 的 `classifyPaths`）。判斷同 S2-01，只改工作環境的回合不查這一列。高層設計圖（#1346）：只查這個對話動過的列，範圍的算法在 `atlas-scope.mjs`。相關的列有兩種：依據的票是這個對話關過（活動 `issue-close`，關票之前再加上這次要關的票）或送過定案留言（活動 `decision-comment`）的票；這個對話改過決策紀錄（活動 `doc-edit`）時，另加依據的 ADR 在對話開始之後有提交的列。圖冊資料夾在對話開始之後有新提交，或這個對話發佈過知識庫（活動 `atlas-publish`）時，查全部的列。沒有相關的列時不向 GitHub 查任何票，原因代號照常記 `all-rows-ok`。對相關的列：這個對話關過的票答「畫，放圖冊」時，目錄要有那一列（S1-09 的判斷），相關的列要對得到答案（S1-10 的判斷），S2-02 是 `block` 時再查相關的列有沒有比依據舊。頁面的編號與張數仍對照目錄的全部列，「併入後要發佈知識庫」的判斷見 S2-02。產品 demo：每次都查，目前沒有條件，一律通過。出錯紀錄：S2-09 是 `block` 而且登記表那一列已生效時，這個對話送出的回顧留言，出錯紀錄必須有一筆指到（S2-09 的判斷，`errorLogRow`）；登記表那一列還沒生效時，這一列不動作，由 S2-09 自己擋，生效後 S2-09 回報 `covered-by-s1-06`，一個回合不擋兩次。其餘各列在 `proof-checks.mjs` 的 `ROW_CONDITIONS` 加一筆就自動納入。 | 主控自己的結束回合（沒有 `agent_id` 的 Stop，入口在 `completion-gate.mjs`）。關票之前（`atlas-gate.mjs`）也查，但只查每次都查的列（高層設計圖、產品 demo），不查專案進度。查 GitHub 有整次執行的時間總額（見「查 GitHub 的時間總額」）：結束回合 10 秒，關票之前 8 秒。 | 擋下結束回合。訊息寫出缺哪一列與補法。同一個回合最多擋 2 次，之後放行，判斷紀錄原因代號 `stop-limit-release`。使用者親自寫 `[skip-flow]` 時放行下一次，原因代號 `skip-flow-release`。其他原因代號：`not-in-atlas`、`no-atlas-answer`、`row-without-basis`、`all-rows-ok`、`github-unavailable`。 | 程式不讀回覆的文字，只查活動紀錄（`activity.mjs` 的 `extractProofActivities`，由 `load-recorder.mjs` 在 PostToolUse 寫入，Bash 與 MCP 工具已加進 matcher）。只認 Bash 的 gh 指令。關票之前只查每次都查的列（高層設計圖、產品 demo），不查專案進度列。PostToolUse 的 matcher 加了 `Bash|ArtifactData|mcp__.*`，每個 Bash 與 MCP 呼叫多跑一次記錄程式。「回合」從使用者最後一次親自送出的提示算起，擋下的次數由所有結束回合的檢查合計（共用入口 `stop-lib.mjs`）。試跑沒有 PostToolUse，用工具呼叫代替，失敗的呼叫也算，只看 `stop_reason` 是 `end_turn` 的回覆。 |
| S2-01（#677，狀態 block，試跑 40420 筆擋下 437 筆、43 個對話，經判斷都是觸發後沒更新進度表，該擋）專案進度由程式從票算出，進度表的摘要值必須是最新的 | 這個回合有產品相關的觸發（#720），而且最近一次寫入進度表的摘要值不等於 `progress-sheet.mjs` 現在算出的摘要值（原因代號 `stale`），或這台電腦沒有任何寫入紀錄（`no-write`）。摘要值是 payload 裡 `writeCells` 的 `rows` 的 sha256，不含 `base`，「功能」分頁的最後更新日（G 欄）不算，尾端全是 `null` 的填充列也不算。主控把 payload 抄進 update 時可能少抄幾列 `null`，資料列相同就算同一份內容。已知限制：資料列比上次少，主控又沒送足填充列時，試算表會殘留舊列，檢查查不到。payload 的格式：只有 `kind`（`applyEdits`）、`base`、`edits` 三個鍵，每個 edit 是 `{kind: "writeCells", sheet, topLeft: "A2", rows}`，日期是字串，空格是 `null`，每個分頁至少寫 60 列，多出的舊列用 `null` 清掉，H 欄「查證依據」不寫。 | 主控自己的結束回合（經 `stop-lib.mjs`，檢查在 `progress-checks.mjs`）。S1-06 的專案進度列（`proof-checks.mjs` 的 `progressRow`）接同一個判斷：S2-01 是 `block` 時由那一列擋下，S2-01 自己只在 `log-only` 時記錄，避免同一件事擋兩次。目前是 `block`。對話開始時（`session-start-check.mjs` 的 `progressWarning`）另比對一次，對不上時把警告放進開場內容。 | 擋下結束回合。訊息寫出缺哪一項（沒有寫入紀錄或摘要值過期）與補法：執行 `node scripts/hooks/skill-flow/progress-sheet.mjs`，把輸出的 payload（只改 `base`）用 Claude Docs 連接器的 update 寫進試算表。其他原因代號：`no-trigger`（沒有任何觸發）、`no-product-trigger`（有觸發，但都不是產品相關）、`digest-match`、`covered-by-s1-06`、`github-unavailable`（查不到票、上層票或 PR 的檔時放行並留紀錄）。 | 程式讀不到試算表本身，用寫入的紀錄比對。有人直接在試算表上改時，程式查不到。這是已知的限制。寫入紀錄放在紀錄資料夾的 `progress-writes.jsonl`，主要工作目錄與每個 worktree 各一份。檢查讀全部共用的紀錄夾（`sharedLogDirs`），取時間最新的一筆，所以在哪個 worktree 寫入都算。規格的進度由票算出：規格票 CLOSED 而且子票全關是「已完成」；有子票且已關數大於 0 是「實作中」；有子票但都沒關是「已拆票」；方向票（標籤含 `wayfinder`，或沒有子票、標籤沒有 `ready-for-agent`、標題不以 Spec 開頭）是「方向已定」。其餘沒有子票的是「規格中」。進度表目前手填的「實作中」若子票都沒關（例如 #198），指令會算成「已拆票」，採用指令的算法，沒有人工覆蓋欄。產品相關的判斷（`progress-trigger.mjs`，#720）：五種觸發是開票、關票、送出定案留言、合併 PR、工人回報完成。開票、關票、定案留言看那張票，票號在功能清單的規格票集合（`issue` 欄不是 null），或票的上層票在集合裡（GitHub 查詢，多張票一次查），才算產品相關。合併 PR 看 PR 改到的檔（改名連舊路徑），`classifyPaths` 的類別是後台程式才算。工人回報完成看這個對話在這筆之前的所有派工（活動 `worker-dispatch`，只記票號），有票號的派工中有一張產品相關才算。沒有票號的派工是查詢或審查，略過，之前的派工都沒有票號時不算。完全沒有派工紀錄時判斷不出來，算產品相關。取不到票號或 PR 號、PR 的檔查不到或被截斷（3000 個檔）時算產品相關。連不上 GitHub 時丟 `GithubUnavailable`。沒有任何觸發時不查 GitHub。活動紀錄多記：`issue-create` 的新票票號（取自工具輸出的網址）、`pr-merge` 的 PR 號（取自合併指令）、`worker-dispatch`。擋下的訊息寫出第一個產品相關的觸發，例如「關票 #11」「合併 PR 3」。已知的限制：只改功能清單的 PR 合併後不觸發，進度表要等下一個產品相關的觸發才查到過期。上線前試跑（`progress-check-s2-01.mjs`）沒辦法還原當時票的狀態，只查必要條件：觸發之後有沒有寫過進度表。試跑不讀 GitHub，所以不判斷產品相關，五種觸發都算（#720 不改試跑）。試跑同一個對話的後續回合重複計入。 |
| R-04（#673，狀態 block，試跑 39937 筆擋下 198 筆、13 個對話）草案圖的全文或來源檔路徑必須在票上 | 兩種情況。第一種：這個對話派過工人，派工單的 skill 含 `diagram-design` 且有票號（活動 `diagram-dispatch`）：那張票必須有一則留言含圖上的全部文字，或含 repo 內存在的來源檔路徑。第二種：這個對話對某張票送過定案留言（活動 `decision-comment`，含票號），而且最後一筆合格答案是「畫，不放圖冊」：定案留言必須寫出存在的圖檔路徑。答案是「不畫」時第一種不查。 | 主控自己的結束回合（沒有 `agent_id` 的 Stop，經 `stop-lib.mjs` 的共用入口）。前景派工在工人做完時算數。背景派工要等工人回報完成（活動 `worker-done`）才算，避免主控等工人時被擋。 | 擋下結束回合。訊息寫出缺哪一項（全文、路徑、路徑不存在）與補法（來源檔放進 `docs/diagrams/drafts/<票號>/` 或 `docs/diagrams/decided/<票號>/`，並在票上留言寫出路徑）。原因代號：`no-draft-evidence`、`decided-no-path`、`decided-path-missing`、`all-ok`、`not-applicable`、`github-unavailable`。次數上限與 `[skip-flow]` 同 S1-06。 | 路徑只認相對於 repo 的圖檔路徑（副檔名 html、svg、png、pdf、drawio、excalidraw、mmd），網址與絕對路徑不算。「全文」的判斷是留言有一行含「圖」並以「的全文」結尾的標記（`圖的全文：`、`## 選項圖（草案）的全文`、單獨一行），後面至少 3 行內容，程式不查那些字是不是圖上的全部。檔案存在查目前工作目錄與主 checkout。背景派工的工人與票號沒有一一對應，任一次 `worker-done` 都讓先前的背景派工算數。活動由 `load-recorder.mjs` 在 PostToolUse 寫入，matcher 加了 `Agent|Task`。試跑模組是 `diagram-draft-check-r04.mjs`。 |
| S1-03（#665，狀態 block）定案要有使用者的回覆 | 這個對話載入過 `grilling` 或 `grill-with-docs`。載入之後，活動紀錄必須有一筆 `user-reply`（使用者親自送出的提示）或 `user-answer`（使用者對提問工具的回答）。先後比檔案裡的順序，不比時間。 | 送出定案留言之前：PreToolUse 的 Bash，指令是 `gh issue comment` 或 `gh api` 對 `issues/<n>/comments` 的 POST，內文以「【定案】」開頭。程式在 `checkpoint-gate.mjs` 呼叫 `final-comment-checks.mjs`。 | 載入之後沒有使用者回覆的定案留言（原因代號 `no-user-reply`）。訊息寫出缺什麼、怎麼補，並說明整個指令沒有執行。沒有載入這兩個 skill 時不適用（`not-loaded`）。狀態：`block`（試跑 2 筆擋下，經判斷都是該擋）。 | 只查有沒有回覆，不查回覆的內容。子代理的回報與轉送的訊息不算回覆。使用者的回覆由 `skip-flow.mjs` 寫入，提問的回答由 `load-recorder.mjs` 寫入（PostToolUse，另一筆 matcher 是 `AskUserQuestion|Edit|Write|MultiEdit`）。內文讀不到時無從判斷是不是定案留言，不檢查。 |
| S1-04（#665，狀態 block）定案要改文件或寫明不改的理由 | 下列兩項有一項成立：這個對話用 Edit、Write、MultiEdit 改過 `GLOSSARY.md`、`CONTEXT.md` 或 `docs/adr/*.md`（活動紀錄 `doc-edit`）；或留言有標題或標籤是「文件」的一段，段內寫出不需要改（「不需要改」「不改」「無需改」等）與理由（「因為」「理由」「原因」「由於」）。 | 同 S1-03。 | 兩項都不成立的定案留言（`no-doc-change-or-reason`）。訊息寫出兩種補法。狀態：`block`（試跑 8 筆擋下，經判斷都是照新規則該擋）。 | 用 Bash 的 sed 或重導向改檔不算改過。文字比對是關鍵詞，不判斷理由合不合理，由使用者看定案留言。 |
| S1-05（#665，狀態 block）產品地圖底下的定案要走 `grill-with-docs` | 票或它的上層票帶 `wayfinder:map` 標籤，而且地圖不在對照表 `nonProductMaps`（第一版只有 #599）。這個對話必須載入過 `grill-with-docs`。只載入 `grilling` 不算。 | 同 S1-03。已載入 `grill-with-docs` 時不查 GitHub。 | 產品地圖底下、沒載入 `grill-with-docs` 的定案留言（`no-grill-with-docs`）。狀態：`block`（試跑 6 筆擋下，經判斷都是該擋）。 | 只看票與它的上層票兩層。查不到 GitHub 時放行，原因代號 `github-unavailable`。留言指令找不到票號時放行，原因代號 `issue-unknown`。不在 `nonProductMaps` 的地圖都當成產品地圖。 |
| R-01（#670，狀態 block）引用 Matt 的檔 | 留言提到 Matt 外掛裡的 `<skill 名稱>/SKILL.md`，或 skill 資料夾裡的其他 `.md` 檔（例如 `ask-matt/PHASE-BOUNDARIES.md`），而這個對話沒有讀過那個檔的全文。 | 寫留言時（`gh issue comment` 與 `gh api` 的留言），程式在 `checkpoint-gate.mjs` 呼叫 `matt-files.mjs`。 | 擋下整個指令。訊息列出缺的檔與補法：用 Read 從頭讀到尾，或使用者用斜線指令啟動那個 skill。狀態是 `block`（試跑 8 筆都該擋，沒有誤擋）。 | 全文的紀錄有三種：Read 沒帶 `offset`（大於 1）與 `limit`，且工具回報沒有截斷；程式交付 SKILL.md 全文；使用者用斜線指令啟動 skill（只代表 SKILL.md）。用 Skill 工具載入外掛的 skill 也算全文，有包裝 skill 的除外。這一項是推斷，沒有對真實事件查證。用 `cat`、`head`、`sed` 讀片段不算。只認 skill 資料夾直接底下的 `.md` 檔，子資料夾（例如 `agents/`）不算。專案 `.claude/skills/` 底下的同名檔不算。外掛資料夾找不到時放行。留言只認「`<skill 名稱>/<檔名>.md`」的寫法，只寫 `SKILL.md` 或 `PHASE-BOUNDARIES.md` 不帶資料夾名稱時不觸發。 |
| R-02（#671，狀態 block）提案、定案與含提問的留言要有「依據」段 | 留言屬於三種之一：以「【定案】」開頭；以「提案」開頭（「【提案】」、「提案：」或單獨一行的「提案」。「提案已被接受」這種後面直接接其他字的不算）；含提問（有一行以粗體 `**Q<數字>` 或標題 `#` 加 `Q<數字>` 開頭，例如 `**Q2**`、`**Q1 - 標題**`、`### Q3`、`## Q5：…`，R-05 的定義。行首不加粗也不是標題的 `Q1 照建議選二嗎？`、清單項目 `- Q3 照建議`、`* Q1`、`1. Q2` 都當成引用，不算）。 | 寫留言時，同 R-01。程式在 `checkpoint-gate.mjs` 呼叫 `basis-checks.mjs`。 | 擋下整個指令。三種情況：沒有標題是「依據」的一段，或那一段是空的（`no-basis-section`）；「依據」段寫「Matt 沒有規定」，同一段沒有列出任何 `.md` 檔名（`no-searched-files`）；「依據」段引用 Matt 的檔，這個對話沒讀過全文（`basis-matt-file-not-read-in-full`，套用 R-01 的紀錄）。訊息寫出缺哪一項與怎麼補。狀態是 `block`（試跑 10 筆都該擋；清單項目 `- Q3 照建議` 曾被誤擋，已修）。 | 只查有這一段、檔名有沒有列、引用的 Matt 的檔讀過全文，不查內容對不對。「依據」段的寫法：標題（`## 依據`）、粗體標籤（`**依據**`）、同行（`依據：…`）。標題是「依據說明」等不算。「Matt 沒有規定」只認這個寫法。提問工具的題目不是留言，這道檢查不管，由 R-05 管。內文讀不到（變數當內文）時放行。 |
| R-05（#674，狀態 block，試跑 39913 筆擋下 29 筆，經判斷都是該擋；先前 5 筆誤擋已修）主控問使用者的每一題，票上必須有全文 | 兩種提問。一是回覆裡以粗體 `**Q<數字>` 或標題 `#` 加 `Q<數字>` 開頭的段落（判斷與 R-02 共用，`basis-checks.mjs` 的 `questionParagraphs`；不加粗也不是標題的行首 Q 加數字、清單項目 `- Q3 照建議` 是引用，不算），段落到空行、下一個提問或標題為止。二是提問工具（`AskUserQuestion`）的題目、每個選項的標籤與說明。只查這個對話送出過票的留言之後（活動紀錄 `comment-issue`，帶票號）。 | 結束回合：主控自己的 Stop（`stop-checks.mjs`，經 `runStopChecks`）。提問工具：PreToolUse（`tool-gate.mjs`，呼叫之前）。 | 結束回合：回覆裡有提問段落，全文沒有出現在這個對話送出過留言的票的任何一則留言（`question-not-in-ticket`）。提問工具：題目或選項的文字沒有出現（`ask-text-not-in-ticket`），整個呼叫沒有執行。比對忽略空白、標點與全形半形差異。訊息列出缺的段落（前 40 字）、票號與補法。其他原因代號：`no-question`、`no-ticket`、`questions-in-ticket`、`ask-in-ticket`、`not-applicable`、`github-unavailable`。 | 還沒有票的工作不受約束：這個對話沒送出過票的留言時放行（`no-ticket`）。寫規格的對話在規格發佈之前就是這種情況，這時提問與回答必須寫進產出本身。第一則留言之前的提問因此查不到。留言內文由 GitHub 查詢，查詢範圍是這個對話送出過留言的整張票，不限於這個對話寫的那一則。查不到 GitHub 時放行並記 `github-unavailable`。限制：比對範圍是這個對話送出過留言的整張票，別人或別的對話寫的留言也能讓檢查通過。「有票」的定義是這個對話至少送出過一則票的留言，第一則留言之前的提問查不到。提問段落必須整段在同一則留言，提問工具的各段文字可分在不同則。試跑模組是 `ticket-text-check-r05.mjs`。 |
| S1-07（#675，狀態 block，試跑 40051 筆擋下 3 個回合，經判斷都是該擋；先前 21 筆誤擋已修）使用者回答提問後，答案必須寫到票上 | 使用者回答了提問，之後這個對話一次票的留言都沒送出。回答有兩種：回答提問工具（活動 `user-answer`，一律算），與使用者的提示緊接在含提問段落的回覆之後（活動 `question-asked` 後 `answerLike` 為真的 `user-reply`，提問段落的定義同 R-05）。提示算不算回答由用詞判斷（`answer-checks.mjs` 的 `isAnswerPrompt`，兩組詞在 `skill-map.json` 的 `answerWords`）：斜線指令開頭的不算；含 `notAnswer` 任一詞（看不懂、不懂、不太懂、你的意思、給我加說明或圖或方式）的不算；其餘含 Q 加數字或含 `answer` 任一詞（照建議、都可以、可以、同意、選）的才算。程式只記是或否，不記提示內容。活動紀錄都有時間（`ts`）。 | 主控自己的結束回合，與 S1-06 同一個入口（`stop-lib.mjs` 的 `runStopChecks`，清單在 `stop-checks.mjs`）。`question-asked` 由 `runStopChecks` 在主控結束回合時記。 | 擋下結束回合。訊息寫出缺什麼與補法：用 `gh issue comment` 把答案寫到這個對話送出過留言的票。同一個回合最多擋 2 次與 `[skip-flow]` 由共用入口處理。原因代號：`answer-not-in-ticket`、`answer-in-ticket`、`no-answer`、`no-ticket`、`not-applicable`。 | 回答的判斷是用詞判斷，會有漏擋與誤擋：沒有那些詞的回答（例如「好」「就這樣」）判成不是回答而漏擋，帶那些詞的追問可能判成回答而誤擋。詞要依試跑調整。使用者回的提示不是回答時，這一輪提問算結束，之後的「可以」不再算回答，除非主控又提問。程式只查有沒有送出票的留言，不查留言寫的是不是使用者的答案。還沒有票的工作不受約束：這個對話沒送出過票的留言時放行（`no-ticket`）。任何票的留言都算，不限於被問到的那一張。不連 GitHub。試跑模組是 `answer-check-s1-07.mjs`。 |
| S2-05（#681，狀態 block，建 issue 試跑 40447 筆擋下 17 筆，經判斷都是該擋；先前 2 筆誤擋已修。規格改本文的留言試跑 40657 筆擋下 19 筆，經判斷都是該擋；先前 2 筆誤擋已修）規格與票必須標出依據 | 這個對話載入過 `to-spec` 或 `to-tickets`，建 issue 的本文：沒有一行「依據的決定：」；那一行沒列任何票號、決策紀錄編號，也沒寫「沒有」；列出的票或決策紀錄查不到。 | 建 issue 前：PreToolUse 的 Bash，指令是 `gh issue create` 或 `gh api` 對 `repos/<owner>/<repo>/issues` 的寫入。程式在 `artifact-gate.mjs` 呼叫 `basis-line-checks.mjs`。 | 擋下整個指令。五種原因：沒有這一行（`no-basis-line`）；這一行是空的（`basis-line-empty`）；列出的票查不到（`basis-issue-not-found`）；列出的 ADR 查不到（`basis-adr-not-found`，先查目前資料夾 `docs/adr` 底下以四位數編號開頭的檔，沒有再查本機記錄的 `origin/dev`，不連網路，#1413）；開票寫在函式、`for`、`while`、`if` 裡而且讀不到本文（`nested-issue-create`，#1413）。判斷表在「S2-05 依據行檢查的判斷表（#1413）」。訊息寫出缺哪一項與怎麼補。狀態 `block`。 | 只查這一行有、列的東西存在，不查內容對不對。沒載入 `to-spec`、`to-tickets` 的建 issue（例如 `wayfinder` 的地圖）不適用（`not-spec-or-ticket`）。最外層的開票，內文是變數時讀不到，放行（`body-unreadable`）；寫在函式或迴圈裡讀不到則擋下（`nested-issue-create`）。查不到 GitHub 或找不到 `docs/adr` 時放行並留紀錄（`github-unavailable`）。「依據的決定」的寫法：一行「依據的決定：…」，或標題「### 依據的決定」加清單。帶 `--parent` 的建 issue，上層票帶 `wayfinder:map` 標籤時不適用（`map-child`）。同一個狀態下另有三條：（一）結束回合：這個回合用 `gh issue edit <n> --body`（或 `--body-file`）改過規格的本文，後面必須有一則對同一張規格的留言（`spec-edited-without-comment`，程式在 `spec-edit-checks.mjs`，接在 `stop-checks.mjs`，只查有沒有留言，不查內容；規格用 `isSpecIssue` 判斷，一般票不用留言）。（二）git commit 前：這次提交新增的圖冊更新紀錄每一筆必須有票號或 ADR 編號（`atlas-record-no-decision`，程式在 `atlas-update-checks.mjs`，由 `atlas-gate.mjs` 呼叫，只看新增行，舊紀錄不查）。（三）完成檢查表：`to-spec` 與 `to-tickets` 的產出物（票不含來源規格）必須有「依據的決定」，只在 S2-05 是 `block` 時要求，只查有沒有，不查查不查得到。限制：只認 `gh issue edit`，用 `gh api` PATCH 改本文不算；變數代替 `gh`（例如 `$R issue edit`）認不出；`for`、`if` 裡以 `do`、`then`、`else` 開頭的陳述認得。圖冊更新紀錄與完成檢查表兩條沒有試跑：它們依賴 git 暫存區與工人的報告，試跑讀的對話紀錄重現不了，只靠測試，主控已接受。 |
| S2-02（#678，狀態 block，試跑 40350 筆擋下 0 筆）高層設計圖必須不比它依據的決定舊 | 圖冊目錄（`docs/design-atlas/README.md`）每一列比兩個時間：圖的來源檔（`.html`、`.svg`、`.png` 取最新）最後一次提交，與「依據」最後一次變更。依據是票（`#<票號>`）時取最後一則以【定案】開頭的留言的時間。「只補記答案」的定案留言不算（#658）。這種留言只能有四樣內容。一是以【定案】開頭的標題行。二是一行合格的答案行（兩種寫法都可以，格式同 S1-08）。三是一行固定句 `這則留言只補記，不改任何決定。`，可以寫在清單項目裡。四是標題「依據」底下的段落。空行與清單符號不算內容。其他任何內容，都當成決定變更。不略過這種留言時圖會過期，略過才放行，判斷紀錄的原因代號是 `answer-only-skipped`。是決策紀錄（`ADR-<編號>`）時取 `docs/adr/<編號>-*` 最後一次提交的時間，多個依據取最新的一個。圖比依據舊，而且更新紀錄沒有一筆同時寫出圖的編號、依據、「這次不需要換」與理由，日期（只有日期時算到當天 23:59:59，台北時間）又不晚於依據的變更（原因代號 `stale-no-exemption`）。有那一筆，但理由沒有出現在 `docs/design-atlas/index.html`（`exemption-not-on-page`）。頁面少目錄的編號（`page-missing-ids`），或頁面寫的張數（「（3 張）」）合計不等於目錄的列數（`page-count-mismatch`、`page-count-missing`）。發佈知識庫時另查：成品的 `atlas-source.json` 記的摘要值和目前的圖冊不同（`knowledge-base-build-outdated`，#1688，算法在 `atlas-digest.mjs`），或建置它的工作資料夾的圖冊和 `origin/dev` 不同（`atlas-not-on-dev`，#1688，知識庫是公開的頁面，只放已經併入 `dev` 的內容）。發佈知識庫之前的 S1-02、S1-09 與 S2-02 都讀成品所在的工作資料夾，不是工具呼叫的資料夾；成品是 repo 以外的複本時讀工具呼叫的資料夾。工作資料夾不在主目錄底下（慣例是 `.claude/worktrees/`）、工具呼叫的資料夾又不在它裡面時，認不出那是知識庫。結束回合時另查：這個對話自己提交的圖冊改動（活動 `atlas-commit`）已經在本機的 `origin/dev` 裡，但不在這個對話發佈過的任何一版知識庫裡（活動 `atlas-publish` 記下發佈時的 `origin/dev`）（`not-published-after-commit`，#1688）。只看提交在不在，不看時間，也不看下過合併指令沒有：自動合併下指令時還沒併入。 | 發佈知識庫之前（輸出工具表的發佈頁面帶 `checks: ["S1-02", "S2-02"]`，程式在 `tool-gate.mjs`，只查工具輸入是 `docs/km/dist/` 底下的檔、整個資料夾，或內容和 `index.html` 相同的複本的發佈）。主控自己的結束回合（`stop-checks.mjs` 的清單）。S2-02 改成 `block` 後，結束回合的部分改由 S1-06 的「高層設計圖」列查（`proof-checks.mjs`），S2-02 自己的結束回合檢查回報 `covered-by-s1-06`，不重複擋。發佈頁面之前仍查全部的列（#1346）：先用一次批次查詢取回全部依據的票，S1-02（圖冊目錄的檢查）、S1-09 與它共用同一份留言快取（`tool-gate.mjs` 建一份）；關票時 S1-08、S1-09 與 S1-06 也共用一份（`atlas-gate.mjs`）；S1-06 的列只查這個對話動過的列。 | 擋下時訊息寫出缺哪一項與補法：換圖並重新發佈知識庫，或在更新紀錄補一筆「這次不需要換」，並把同一句理由寫進頁面。原因代號另有 `atlas-fresh`、`answer-only-skipped`、`not-applicable`、`covered-by-s1-06`、`github-unavailable`。狀態：`block`（試跑 0 筆擋下，沒有誤擋）。 | 日期只到天，同一天的更新紀錄可能早於依據的變更而仍被放行。程式用內容判斷補記留言，不採信主控的自述。留言多寫任何說明，都算決定變更。多寫說明的補記留言，要靠更新紀錄的「這次不需要換」放行。理由用整句原文比對，頁面改寫過就對不上。發佈紀錄只看這個對話，別的對話發佈過不算。別的對話提交的圖冊改動也不算（#1688）。`git merge`、`cherry-pick`、`revert` 產生的提交不記，合併時改的圖冊內容查不到。同一個指令後半段失敗（例如提交後推送失敗）時記不到那次提交。提交之後 rebase 會換編號，舊的編號對不到。PR 合併之後，要等本機的 `origin/dev` 更新才查得到。`git log` 失敗時不記；超過 15 分鐘以前的提交不記。`git diff` 失敗或沒有 `origin/dev` 時，「和 `origin/dev` 不同」這一項放行。工具名稱是 `Artifact` 的發佈不在 PostToolUse 的 matcher 裡，記不到發佈。依據沒有定案留言、圖的來源檔沒有提交過時略過那一列。提交時間取自 `git log`，圖有未提交的修改不算。試跑只能在目前這個 repo 判斷，也看不到「提交後沒發佈」那一條（活動 `atlas-commit` 只在 PostToolUse 記錄，試跑用的是 PreToolUse 的事件），後者由單元測試覆蓋。查不到 GitHub 時放行，原因代號 `github-unavailable`。活動 `atlas-publish` 與 `atlas-commit` 由 `load-recorder.mjs` 在 PostToolUse 寫入。試跑模組是 `atlas-fresh-check-s2-02.mjs`。 |
| R-03（#672，狀態 block，試跑 41590 筆擋下 1 筆，經判斷該擋）對話的指令必須放在 text 區塊，不放 bash 區塊 | 回覆全文有標成 `bash`、`sh`、`shell`、`zsh`、`console`、`terminal` 的區塊，區塊裡有一行以斜線加名稱開頭（前面可有縮排與 `$`、`>`），而且斜線後面的第一個詞（到空白或行尾）在已知名稱裡。已知名稱：對照表的 skill 名稱（含 `wraps`，外掛前綴可有可無，例如 `/mattpocock-skills:retro`）加 `stopChecks.chatCommands` 的對話指令。 | 主控自己的結束回合，與 S1-06 同一個入口（`stop-lib.mjs` 的 `runStopChecks`，清單在 `stop-checks.mjs`）。 | 擋下結束回合。訊息列出違規的指令，要求改放到標成 `text` 的區塊。同一個回合最多擋 2 次與 `[skip-flow]` 由共用入口處理。原因代號：`chat-command-in-bash`、`no-chat-command`、`no-reply`、`not-applicable`。狀態是 block。 | 檔案路徑不算（`/usr/bin/node`、`/retro/notes.md` 的第一個詞含斜線或不在清單裡）。沒標語言的區塊與行內程式碼不算。對話指令清單是人工維護，清單外的內建指令不會被認出。只讀最後一則回覆，回合中途的文字不查。不連 GitHub。試跑模組是 `chat-command-check-r03.mjs`。 |
| S2-09（#686，狀態 block，試跑 40421 筆擋下 37 筆，都來自一個對話，經判斷都是該擋，沒有誤擋）回顧留言送出之後，出錯紀錄必須有一筆指到它 | 這個對話送出過以「【回顧】」開頭的留言（活動 `retro-comment`，含票號與留言編號，`activity.mjs` 的 `extractProofActivities` 在 PostToolUse 寫入，留言編號取自 `gh` 印出的網址）。出錯紀錄 `docs/agents/error-log.md` 必須有一筆的「來源的回顧留言」寫出那則留言的編號（`#<票號> 留言 <留言編號>`，或網址的 `issuecomment-<編號>`）。查不到留言編號時，來源欄寫出票號就算。出錯紀錄的格式：八個欄位、五種類別、三種處理方式、兩種狀態，定義在文件開頭。 | 主控自己的結束回合，與 S1-06 同一個入口（`stop-lib.mjs` 的 `runStopChecks`，清單在 `stop-checks.mjs`，判斷在 `error-log-checks.mjs`）。`retro` 的完成檢查表（`completion-checks.mjs`）加了同一條：出錯紀錄必須有一筆指到回顧留言所在的票。 | 擋下結束回合。訊息寫出沒被指到的留言與補法：在出錯紀錄加一筆八個欄位都填的紀錄，同一類錯再發生時，把舊的那一筆改回「開著」。同一個回合最多擋 2 次與 `[skip-flow]` 由共用入口處理。原因代號：`retro-not-in-error-log`、`error-log-missing`、`logged`、`no-retro-comment`、`no-new-error-declared`、`not-applicable`。 | 程式只查來源欄有沒有指到留言，不查那一筆寫得對不對，由使用者看出錯紀錄。回顧沒有出錯時，主控在回顧留言加一行「出錯紀錄：沒有新增」（整行只有這幾個字，後面可接句號）：`activity.mjs` 記下 `noNewError`，S2-09 放行，原因代號 `no-new-error-declared`，`retro` 的完成檢查也認這一行。這一行是主控加的，不是使用者放行，所以使用者看判斷紀錄能查到哪幾則回顧用過它。只認 Bash 的 `gh issue comment` 與 `gh api` 留言，內文必須有一行以「【回顧】」開頭。留言編號查不到時，同一張票的舊紀錄能讓新的回顧留言通過。「同一類」由「錯的內容」冒號之前的名稱判斷，測試檢查次數遞增與再發生後舊的筆是「開著」。每一筆「加一道檢查」寫的案例名稱必須在測試檔裡找得到，搜尋範圍是 `scripts/hooks/skill-flow/*.test.mjs` 與 `scripts/*.test.sh`（`error-log-686.test.mjs`）。不連 GitHub。試跑模組是 `error-log-check-s2-09.mjs`。 |
| S2-10（#1364，狀態 block，第 3 輪試跑 54591 筆事件擋下 65 筆、29 個對話：`review-missing` 37、`review-revoked` 1、寫法 27（`merge-form-selector` 10、`merge-form-repo` 8、`merge-form-compound` 5、`merge-form-wrapped` 2、`merge-form-multiple` 2）；寫法擋下的 26 個不同指令逐一確認都含真的合併，誤擋 0；另用 GitHub 的現況對最近 7 天合併的 211 張 PR 逐張判斷，擋下 33 張，經判斷都是該擋，見限制）合併指令只准一種寫法，而且 PR 目前的內容必須有獨立審查的紀錄 | 兩段，都對合併指令（`gh pr merge`，不含 `--disable-auto`）。第 1 段寫法檢查（`merge-form.mjs`，用 `shellWords` 看實際執行的程式與參數；切陳述之前先去掉引號外、位於字首的 `#` 註解，所以 `# Don't wait for CI` 不會吃掉後面的合併，行尾註解 `gh pr merge 5 --merge # 備註` 准許；開頭的環境變數指定不論值是什麼都略過；`gh pr -R o/r merge 5` 直接支援，`gh -R o/r pr merge 5` 擋下；包裝類看被包住的指令實際執行什麼，`xargs grep -n "gh pr merge"` 只是文字不擋）：一個指令裡剛好一個 `gh pr merge`，編號直接寫數字或 PR 網址，`-R` 沒寫或寫明 owner/repo。閘門只解析一次：`checkMergeForm` 判定是准許的合併時，CI 檢查（含 auto）、S2-06、S2-10 都用它給的編號、repo、auto，不各自重切原始指令。沒寫編號、分支名稱、變數（含 `N=5`）、命令替換、`gh api …/merge`、兩個以上的合併、合併本身寫在 `for`／`while`／`until`／`if`／`case`／函式／子殼層／群組裡（前後有不相關的迴圈不算）、`xargs`／`bash -c`／`sh -c`／`eval`／`env`／`sudo`／`command`／`find -exec`／`timeout` 裡的合併，一律擋下。環境檢查：PATH 找不到 `gh`、事件的工作目錄不存在也擋下。第 2 段審查紀錄：PR 上必須有下列任一種紀錄，而且審查的 commit 是 PR 目前的 head：（1）CI 自動審查的留言：作者 `github-actions`，本文以標記開頭，結論行是「沒有退回項」或「有 N 個退回項」，頁尾「審查的 commit」是目前的 head（工作取出的合併 commit 的第二個 parent，不是執行當下的 head）；（2）主控的留言：作者是 OWNER、MEMBER 或 COLLABORATOR，本文以「【審查】」開頭，行首有「審查的 commit：<hex>」（舊寫法：第一行寫「對象」「commit」「head」加 hex），而且每一個行首的「結論：」都是「可以合併」或「通過」，後面只接行尾或標點加說明。任何一個行首的結論不是通過就不算通過，引用與行中的文字不算。同一個 commit 較晚的主控否定結論撤銷先前的通過（`review-revoked`）。審查的 commit 不是目前的 head 時，依留言的時間順序：最後一筆主控的否定之後必須有較晚的通過，舊的通過才算；再用 compare API（只查一次，最多回 300 個檔）比對目前的 head 與審過的 commit 相對 base 的檔案清單與 patch（含前後文，只去掉 `@@` 的行號與函式名稱；沒有 patch 的檔比 blob）；相同才繼續算（只併入最新的 `dev`），比不出來（查不到、檔案達 300 個、兩邊或任一邊沒有檔）要求重審。 | 檢查點閘門：合併 PR 之前（PreToolUse 的 Bash）。第 1 段在 `checkpoint-gate.mjs` 最前面，在 CI 檢查與 S2-06 之前，擋下時不查 GitHub；狀態與 `[skip-flow]` 照現有規則。第 2 段呼叫 `review-checks.mjs`，跑在 CI 檢查與 S2-06 之後；CI 已擋下時不跑。合併指令的 CI 檢查、S2-06、S2-10 共用 9 秒的時間總額（`MERGE_BUDGET_MS`，`withGithubBudget`），加起來不超過 hook 的 10 秒，用完時 S2-10 直接記 `github-unavailable`。查 GitHub 的工作目錄一律用事件的 cwd。卡住的 gh 實測：一般合併與 `--auto` 都是 9.06 秒結束；對 PR 1361 走真實的 gh：CI 檢查 1.6 秒、S2-06 1.2 秒、S2-10 0.6 秒，合計 3.4 秒。不是合併的指令不跑，不留紀錄。 | 擋下整個指令。寫法的訊息給出可以照抄的寫法：`gh pr merge <編號> --auto --merge --subject "合併 #<票號>：<摘要>（PR <編號>）"`，一次一張。審查紀錄的訊息寫出目前的 head、審查過的 commit 與來源，以及兩種補法：加標籤 `ready-to-merge`（已有時先移除再加；PR 有衝突時加標籤不會觸發審查，解完衝突再加）讓 CI 審，或在 PR 留言「【審查】」並寫審查的 commit 與結論。原因代號：`merge-form-selector`、`merge-form-repo`、`merge-form-api`、`merge-form-multiple`、`merge-form-compound`、`merge-form-wrapped`、`merge-form-unparsable`（去掉註解之後仍有沒配對的引號，程式看不懂這個指令，基準版的正規式命中就擋下）、`merge-env-gh-missing`、`merge-env-cwd-missing`、`review-missing`、`review-stale`（審查之後 PR 自己的內容有改）、`review-stale-uncomparable`（比不出來）、`review-revoked`、`review-target-unknown`（gh 回找不到 PR、認證失敗或其他無法分類的失敗）、`review-ok-ci`、`review-ok-master`、`review-ok-base-merge`（舊審查，內容沒變）、`base-not-dev`、`not-a-merge`、`not-applicable`、`github-unavailable`（只有連線失敗、逾時與時間總額用完才放行並留紀錄）。 | 限制：設定自動合併之後再推送新內容，閘門看不到（只在下指令時判斷），GitHub 的自動合併不查審查，所以設定之後必須停止推送。程式只查有沒有符合格式的紀錄，不判斷審查做得好不好；CI 留言寫「有 N 個退回項」時仍算有紀錄，退回項由主控讀。主控留言「結論：可以合併」之後的說明不檢查（例如「可以合併，前提是 CI 全部通過」，前提由主控自己負責）。主控留言沒有身分以外的獨立性證明，「獨立」靠主控照 `docs/agents/pr-review.md` 派沒有參與實作的審查者。留言只讀 `gh pr view` 回傳的部分。沒寫 `-R` 時 repo 是事件的 cwd 所在的 repo，指令 `cd` 到別的 repo 時必須寫 `-R`。`dev` 改到 PR 相鄰的行時前後文不同，要求重審，這是可以接受的代價。寫法檢查擋下的 26 個指令是 `-R $R`（變數）、合併寫在重試迴圈或子殼層裡、`n=$(gh pr create …)` 之後 `gh pr merge $n`、一個指令合併兩張、`timeout 100 gh pr merge`、`gh pr merge $N`。改成准許的寫法：repo 寫成字面的 `owner/repo` 或拿掉 `-R`；重試改成分開的指令（合併一次，之後另一個指令輪詢）；先開 PR、讀出編號，下一個指令寫編號合併；一次合併一張；拿掉 `timeout`；編號直接寫數字。審查紀錄擋下的 33 張全在 2026-12-21 22:34 起的 API 拒絕期間（CI 沒審，PR 上只有「這次沒有審查」的留言）：32 張是 `review-missing`，其中 8 張有舊格式的主控審查留言，但沒有行首的 commit 與通過的結論，或審的是較早的 commit；1 張（PR 1325）的主控結論寫「程式沒有必改」，不是「可以合併」或「通過」，算否定。已合併的 PR 用合併時的 dev 當比對基準。試跑模組是 `review-check-s2-10.mjs`（試跑一律用目前的目錄查，環境檢查只在閘門做），用 `gh` 查真實的 PR 與現在的留言，不是當時的狀態。 |
| S2-11（#1365，狀態 block，最近 7 天試跑 60674 筆事件擋下 58 筆、19 個對話：`shadcn-version` 20、`shadcn-runner` 11、`shadcn-unparsed` 11、`shadcn-destructive-command` 9、`shadcn-subcommand` 3、`shadcn-not-in-project` 3、`shadcn-overwrite` 1；58 筆逐一看過原始指令，分三類：該擋的 49 筆（真的在執行 shadcn 而且不符清單）、已刪除的工作樹造成的 2 筆（試跑時資料夾已不存在，看不到 package.json；即時判斷資料夾存在，不會擋）、維護這個檢查時編輯範例字串的誤擋 7 筆（腳本裡寫了完整的執行呼叫字串，不是在執行 shadcn；列為限制）。一般工作的指令誤擋 0 筆）執行 shadcn 只准固定版本的 `npx` 與清單內的子指令 | 指令文字含 `shadcn`，而且實際在執行它（拆解 `sh -c`、`eval`、串接、管線、子殼層、命令替換、heredoc，到實際執行的程式）：執行方式只准 `npx --no-install shadcn`、`npx [-y] shadcn@<固定版本>`、沒寫版本時三處版本相同的 `npx shadcn`；其他執行方式一律擋下。子指令只准 `add <名稱>`（不帶 `--overwrite`、`-o`、`--all`、`-a`，項目不是 `index`、`style`、`font-*`、`theme-*`、`.json`，標準輸入不是管線或檔案）、`info`、`docs`、`search`、`view`、`preset` 的唯讀子指令；`init`、`apply` 只有 repo 外的空白專案例外。旗標、版本或變數算不出來一律擋下。只是文字提到（`echo`、`grep`、commit 訊息、`gh` 留言、寫檔的 heredoc）不處理。 | 檢查點閘門：PreToolUse 的 Bash，在 `checkpoint-gate.mjs` 的 S2-04 與 S2-06 之間。指令文字沒有 `shadcn` 時不跑，不留紀錄。 | 擋下整個指令。訊息寫原因、規則與可以照抄的指令。原因代號：`shadcn-runner`、`shadcn-destructive-command`、`shadcn-overwrite`、`shadcn-add-all`、`shadcn-add-target`、`shadcn-stdin`、`shadcn-subcommand`、`shadcn-flag`、`shadcn-cwd`、`shadcn-version`、`shadcn-package`、`shadcn-not-in-project`、`shadcn-pin-unreadable`、`shadcn-lock-mismatch`、`shadcn-not-installed`、`shadcn-wrapper-args`、`shadcn-unparsed`、`shadcn-allowed`（放行，有 shadcn 但符合清單）、`text-only`（放行，只是文字）。放行方式：使用者親自送出含 `[skip-flow]` 的提示，放行下一個被擋下的指令。 | 限制與已知漏掉的寫法見上方「擋下會整批蓋掉元件與設定的 shadcn 指令」。試跑模組是 `shadcn-check-s2-11.mjs`（紀錄裡的工作目錄不存在時用目前的目錄）。耗時見 PR 本文。 |
| S2-03（#679，狀態 block，試跑 40693 筆擋下 0 筆，使用者 2026-12-06 決定改成擋下）Done 的功能必須在 demo 上 | 主控結束回合，這個回合寫過或更新過進度表，而且現在 Done 的功能有任一項符合下列之一：合併提交不在 `demo` 分支裡（`not-in-demo`）；`demo` 分支最近一次部署失敗（`deploy-failed`）、還在執行（`deploy-running`）或沒有紀錄（`deploy-unknown`）。沒有 GitHub 票的功能（`legacyProgress`）不查。 | 主控自己的結束回合（經 `stop-lib.mjs`，檢查在 `demo-checks.mjs`）。S1-06 的產品 demo 列（`proof-checks.mjs`）接同一個判斷：S2-03 是 `block` 時由那一列擋下，S2-03 自己只在 `log-only` 時記錄，避免同一件事擋兩次。 | 擋下結束回合。訊息寫出缺哪一項（哪個功能、哪張票、哪個提交不在 demo，或部署狀態）與補法：請主控把 `dev` 快轉推到 `demo`，用 `gh run list --branch demo --limit 1` 等部署成功。其他原因代號：`no-progress-write`、`no-done-feature`、`demo-ok`、`covered-by-s1-06`、`no-merge-commit`（放行，見限制）、`github-unavailable`（查不到 GitHub 時放行並留紀錄）。 | 程式只查合併提交在 `demo`、部署成功，畫面上看不看得到仍由使用者看。規格票沒有已合併的 PR 時（例如手動關票），條件一無法判斷，放行並留原因代號 `no-merge-commit`，不擋下。部署的「成功」是 `ci-deploy` 工作流程的結論，沒有設定 `GCP_PROJECT_ID` 而略過 deploy 時也是成功。合併提交取自「關閉規格票的已合併 PR」。試跑讀過去的對話，沒辦法還原當時票與 demo 的狀態，所以用現在的狀態判斷，試跑擋下 0 筆，沒有誤擋可修。「示範站停在哪個版本」那一行由 `progress-sheet.mjs --demo-line` 算出。 |
| S2-04（#680，狀態 block，試跑 40199 筆事件擋下 12 筆、3 個對話，經判斷都是 `<commit>:refs/heads/dev` 的直接推送，該擋，沒有誤擋）成果只能從合併 PR 併入 `dev` | 指令裡有 `git push`，而且目標分支是 `dev`：明寫 `dev`（`git push origin dev`、`HEAD:dev`、`HEAD:refs/heads/dev`、`+dev`、`:dev` 刪除）、`--all` 或 `--mirror`；沒寫分支（或寫 `HEAD`）而且目前分支是 `dev`。`git -C`、`git -c`、前置環境變數、`cd ... &&` 的寫法都認得。 | 檢查點閘門：`git push` 之前（PreToolUse 的 Bash）。程式在 `checkpoint-gate.mjs` 呼叫 `push-dev-checks.mjs`。判斷「有沒有 `git push`」用 `findOperations` 切出的陳述（`push-dev-checks.mjs` 的 `classifyPush`），heredoc 內文與引號內的字不算。指令沒有 `git push` 陳述時不跑，不留紀錄。 | 擋下整個指令。訊息寫出缺哪一項與補法：推到功能分支或整合分支，開 PR 指向 `dev`，CI 通過後用 `gh pr merge` 併入。原因代號：`push-to-dev`、`push-not-to-dev`、`branch-unknown`、`not-a-push`、`not-applicable`。推送到其他分支（功能分支、整合分支 `spec-658`）一律放行。原本放在共用筆記的併入腳本已停用，這道檢查不搬它。 | 目前分支用 `git symbolic-ref` 查，事件沒有 `cwd` 或查不到時放行，原因代號 `branch-unknown`。上線前試跑的事件沒有 `cwd`，所以試跑只算得出明寫 `dev` 的推送。沒寫分支的推送依 `push.default` 的設定可能推到別的分支，檢查一律當成推目前分支。只看 `git push` 指令，看不出腳本或別名裡的推送。不連 GitHub。試跑模組是 `push-dev-check-s2-04.mjs`。 |
| S2-06（#682，狀態 block，試跑 40721 筆事件擋下 1 筆，經判斷該擋：PR #641 改到 6 份 ADR 的路徑指標，沒有擴散清單）決策紀錄變更後，列出引用它的規格與票並逐一處理 | 合併指令（`gh pr merge`；合併 API `gh api …/merge` 在 S2-10 的寫法檢查就擋下，不會到這裡）指向的 PR 改到 `docs/adr/<四位數>-*.md`（修改或改名；新增的 ADR 還沒有人引用，不算），而且 PR 本文的「擴散清單」段落（標題含「擴散清單」，到下一個標題為止）有缺：沒有這個段落（`no-spread-list`）、引用這份 ADR 的某一項沒列（`item-missing`）、某一項沒有處理結果（`item-no-result`）、寫「不受影響」但沒有理由（`unaffected-no-reason`）。處理結果是同一行有「已改」，或「不受影響」加至少 2 個字的理由。引用的依據：票的標題與本文有這份 ADR 的編號（含 S2-05 的「依據的決定」那一行，`ADR-9`、`ADR-0009`、`ADR 0009` 都算）。開著的票全算，已關的只算規格（標題以 Spec 或「規格」開頭）。 | 檢查點閘門：合併 PR 之前（PreToolUse 的 Bash）。程式在 `checkpoint-gate.mjs` 呼叫 `adr-spread-checks.mjs`，跑在 `merge-check.mjs` 的 CI 檢查旁邊。不是合併的指令不跑，不留紀錄。列出的指令：`node scripts/hooks/skill-flow/adr-spread.mjs --pr <編號>`（或 `--adr <編號,...>`），輸出擴散清單的範本，處理結果先寫「待填」，沒改掉就擋下。 | 擋下整個指令。訊息寫出缺哪一項（哪個票號缺什麼）與補法：執行指令取得範本、貼進 PR 本文逐項填處理結果、用 `gh pr edit --body-file` 更新後重新合併。沒有票引用這份 ADR 時，段落寫「沒有」即可。其他原因代號：`spread-ok`、`no-adr-change`、`not-a-merge`、`not-applicable`、`github-unavailable`（查不到 PR 或票時放行並留紀錄）。 | 限制：使用者用定案留言改掉決定、沒有改決策紀錄時，程式查不到，這一種靠 S1-04 與決定查核。沒有豁免：只改檔案路徑的 PR，清單每一項寫「不受影響：只改檔案路徑」就能通過。程式只看 PR 檔案清單裡的 `docs/adr`，看不出票的內容有沒有真的改。「已改」與理由的內容對不對由人看，程式只查有寫。票用 `gh issue list --search ADR-<編號>` 找（最多 300 筆），搜尋沒命中的票（例如只寫 `ADR-9` 的舊寫法）會漏。一個 PR 改到多份 ADR 時，清單必須涵蓋全部引用的票。試跑模組是 `adr-spread-check-s2-06.mjs`，用 `gh` 查真實的 PR 與現在的票，不是當時的狀態。 |
| S2-07（#685，狀態 block，試跑 40920 筆擋下 4 筆、4 個對話，經判斷都是該擋：三筆是對規格建子票時規格沒有查核留言，一筆是舊分類格式的查核留言）決定查核：沒有查核報告、報告被改過或報告過期時擋下 | 四個時間點。一，送出留言前：「【決定查核】」開頭的留言，報告原樣算出的摘要值不是專用子代理（`decision-auditor`）回報時記下的值，或處理結果少一列（已修要寫改前與改後，不是問題要寫理由），或沒有「修正之後的摘要值」。二，送出答「畫」的定案留言前，或建規格的子票前（`gh issue create`，本文 `## Parent` 指到規格）：那張設計圖或規格沒有不過期的報告。三，提交前：這次提交新增的圖冊目錄列，依據的票沒有不過期的報告。四，結束回合：這個對話派過畫圖的工人，草案資料夾裡定案圖的草案（不含 `options-` 開頭的選項圖）沒有不過期的報告。不過期的意思：產出現在的摘要值等於報告留言的「摘要值」或「修正之後的摘要值」。摘要值不含狀態標記，「草案」改成「定案」不讓報告過期。 | 前兩個在 `gh issue comment`、`gh issue create` 之前（PreToolUse Bash，`checkpoint-gate.mjs`）。第三個在 `git commit` 之前（`atlas-gate.mjs`）。第四個在結束回合（`stop-checks.mjs`）。判斷在 `decision-audit-checks.mjs`。 | 對應的操作整個沒有執行，訊息寫出缺哪一項與怎麼補。證明登記表的「查核報告」列生效、S2-07 是 block 時，第四個由 S1-06 的那一列擋下（`proof-checks.mjs` 的 `auditRow`）。 | 報告的來源有兩個，依序找（#658）。第一個是 SubagentStop 事件的 `last_assistant_message`。沒有時，子代理是用交接工具回報的。這時讀事件的 `agent_transcript_path` 逐字稿。取最後一個交接工具呼叫的 `input.message`。子代理回報的摘要值只記在同一個對話（`audit-report` 活動），在別的對話查核、在這個對話貼報告會被擋。程式看不到 `gh api` 建的子票。報告在產出改過之後別的地方重算，程式不重查報告的內容對不對。找不到設計圖的來源檔時放行。查不到 GitHub 時放行並留 `github-unavailable`。 |
| 整體測試（#687，沒有狀態，不在 `checks`）對照表的每一道檢查都有會被擋下的案例，CI 每個 PR 重跑全部測試 | `block-cases-687.test.mjs` 讀對照表的 `checks`，對照 `block-cases.mjs` 的 `BLOCK_CASES`。每道檢查必須登記一個以上的案例，案例的測試名稱必須在登記的測試檔找得到，而且名稱有「擋」。S1-01 設計上只記錄，登記在 `LOG_ONLY_BY_DESIGN`。CI 的 `skill-flow-tests` 工作執行 `npm run test:scripts` | 測試執行時，以及每個目標分支是 `dev` 的 PR 的 CI | 新增一道檢查卻沒有登記案例：測試失敗，訊息寫出檢查編號與 `block-cases.mjs`。登記的案例找不到，或不是擋下的案例，也失敗。CI 的工作失敗時，PR 顯示該工作失敗 | 只查名稱，不查案例的內容是否真的擋下，內容由案例所在的測試判斷。`skill-flow-tests` 不是 `dev` 的必要檢查，要不要設由使用者決定（#689），這張票不改分支保護。PR 的目標不是 `dev` 時，CI 不執行這個工作 |
| skill-flow-commit-records（#1110，沒有狀態，不在 `checks`）PR 內每個非合併 commit 必須有 `Skill-Flow-Record` trailer | `ci-commit-records.mjs` 讀 `BASE_SHA..HEAD_SHA` 的非合併 commit，用 `ci-protected-check.mjs` 的 `parseTrailers` 讀 trailer。CI 從 base 取程式（`trusted-run-records` 區段） | 每個目標分支是 `dev` 的 PR 的 CI，草稿 PR 也執行 | 擋下（依據 #1110 留言 7886755363）：有 commit 沒有 trailer 時結束碼 1，用 `::error::` 與 job summary 列出，工作失敗；全部都有時結束碼 0。workflow 這個工作沒有 `continue-on-error`，失敗會傳出來。擋下的案例登記在 `block-cases.mjs` 的 `CI_BLOCK_JOBS` | 不加進 `dev` 的必要檢查，不改分支保護。base 還沒有程式時只留 notice，結束碼 0。檢查自身出錯時結束碼 1（同 #311 的 CI 規則） |
| skill-flow-spec-audit（#1110，沒有狀態，不在 `checks`）PR 的票必須追到一張規格，規格上有晚於本文最後修改的【決定查核】留言 | `ci-spec-audit.mjs`：票號取自 PR 標題、本文（`Closes`、`Fixes`、`Resolves`、「票」、「對應」之後）與非合併 commit 標題開頭；往上追最多 5 層（先用 GitHub 的上層票，查不到時讀本文「## Parent」段）；規格用 `isSpecIssue` 判斷，追到 `wayfinder:map` 就停並判定沒有規格；查核留言以 `AUDIT_MARK` 開頭，時間晚於 `lastEditedAt`（沒有修改過用建立時間）。CI 從 base 取程式（`trusted-run-audit` 區段），用 `GITHUB_TOKEN` 唯讀 | 每個目標分支是 `dev` 的 PR 的 CI，草稿 PR 也執行。標籤 `small-fix` 豁免，加標籤後下一次 push 或重新執行時生效，workflow 不為標籤另外觸發 | 先只記錄，不擋下：結束碼一律是 0。每張票各列出路徑與結果。不合格的案例登記在 `block-cases.mjs` 的 `CI_LOG_ONLY_JOBS` | 不加進 `dev` 的必要檢查，不改分支保護。取不到票號時不合格。編號是 PR 時略過。本機重現：設 `BASE_SHA`、`HEAD_SHA`、`PR_NUMBER` 後執行 `node scripts/hooks/skill-flow/ci-spec-audit.mjs`，流程紀錄同理（不需要 `PR_NUMBER`） |

### 載入紀錄的 `full` 與 `matt-read`（#670）

- 每筆載入紀錄多記 `full`：這次載入是不是全文。Read 沒帶 `offset`（大於 1）與 `limit` 是 `true`。斜線指令、程式交付與 Skill 工具載入是 `true`，有包裝 skill 的 Skill 工具載入是 `false`（載入的是包裝檔）。
- 讀 Matt 外掛裡的任何 `.md` 檔、斜線啟動、程式交付、Skill 工具載入，另寫一筆 `type` 是 `matt-read` 的紀錄，欄位有 `key`（`<skill 名稱>/<檔名>`）、`via`、`full`。放在同一個對話的載入紀錄檔裡。R-01 只讀這種紀錄。
- 紀錄不含檔案內容。

### 輸出工具表（#664）

對照表的 `outputTools.tools` 是「輸出工具」表：哪些工具把東西交給使用者，各自套用哪一條規則。每一列有 `kind`（種類）、`match`（工具名稱的正規表示式）與 `rule`（規則）。

- 目前的種類：送檔（`SendUserFile`）、發佈頁面（內建的 `Artifact`、`mcp__claude-artifacts__publish_version`、`publish_files`、`edit_version`）、對話內的示意（`mcp__visualize__show_widget`）。三種都套用 `record`（放行並記錄），並帶 `checks: ["S1-02"]`（#667，另外查圖的來源檔）。
- 表上沒有的工具只記錄，原因代號是 `not-in-table`。
- `tool-gate.mjs` 在 `.claude/settings.json` 的 PreToolUse 不設 matcher。依 Claude Code 文件，省略 matcher 或寫 `*` 會在每次工具呼叫時觸發，MCP 工具（`mcp__<server>__<tool>`）也是一般的工具事件。測試 `tool-gate-664.test.mjs` 照這個比對規則執行設定檔裡的 hook，涵蓋 MCP 工具與送檔。
- 之後某一種工具出錯時，照出錯之後的步驟在表上加一條規則：先在出錯紀錄寫下這一類，再在 `outputTools.tools` 加一列（`kind`、`match`、`rule`），並在 `tool-gate-664.test.mjs` 先寫會失敗的案例。新規則需要擋下時，另登記成新的檢查編號，照「新檢查的共用做法」接上，狀態先是 `log-only`。

## 決定查核的輸入（#684）

決定查核由專用的子代理做（定義在 `.claude/agents/decision-auditor.md`）。它的輸入由 `decision-audit-input.mjs` 組出，不靠主控自己挑。這支程式與驗收者分開：驗收者拿 SKILL.md 對照，決定查核拿使用者的決定對照。

```
node scripts/hooks/skill-flow/decision-audit-input.mjs spec <規格票號>
node scripts/hooks/skill-flow/decision-audit-input.mjs diagram <圖的路徑>
```

主控把輸出原樣交給查核代理，不加字。

規格的輸入有四項：

1. 規格的本文。
2. 所屬地圖的本文與全部留言。地圖是規格的上層票，或規格本文提到的帶 `wayfinder:map` 標籤的票。
3. 地圖每一張已關的決策票，從第一則「【定案】」開頭的留言起的全部留言，含回顧、回顧之後的補充與關票後的變更。票沒有定案留言時，列出全部留言並註明。
4. 規格「依據的決定」列出的其他票（本文與全部留言）。已在第 2、3 項的票不重複。

規格不屬於任何地圖時，沒有第 2、3 項，只用第 4 項。

設計圖的輸入有三項：圖的來源檔與匯出檔，圖登記的依據，同一張地圖的定案留言。依據取自設計圖冊目錄的「依據」欄，草案圖與不放圖冊的定案圖取自資料夾的票號。

兩種輸入都附術語表（`GLOSSARY.md`）與決策紀錄資料夾（`docs/adr/`）的位置，以及全部決策紀錄的標題清單。查核代理自己選要讀哪一份，主控不篩選。

輸入必須不含主控的對話、摘要與說明。指令只收「種類」與「目標」兩個值，任何選項（例如 `--summary`）與多餘的參數都拒絕。查不到 GitHub 或查不到圖的檔案時，指令印出原因並以結束碼 1 結束，不產生不完整的輸入。這張票沒有新增擋下的條件。

## 上線前試跑（#663）

一道檢查從 `log-only` 改成 `block` 之前，主控用 `trial-run.mjs` 拿最近 7 天的真實工作紀錄試跑。目的是確認它不會擋到照規則做的事。

### 執行

主控對一道檢查執行：

```
node scripts/hooks/skill-flow/trial-run.mjs --check <檢查模組的路徑> [--days 7] [--dir <紀錄資料夾>] [--json]
```

- 檢查模組的預設匯出是 `{ id, evaluate }`，與 `runCheck` 收的檢查相同。
- 同一個對話被接續或複製時，同一行紀錄會出現在兩個紀錄檔。程式依對話識別碼、時間與工具呼叫的識別碼去重（`trial-run.mjs` 的 `lineKey`），同一行只算一次。沒有工具呼叫識別碼也沒有 `uuid` 的行不去重。
- 預設讀 `~/.claude/projects` 底下最近 7 天的 `.jsonl`。程式把每個工具呼叫當作 `PreToolUse` 事件，把每則回覆當作 `Stop` 事件，交給檢查。檢查一律以 `block` 狀態計算。
- 載入的判斷與正式的 hook 一致，`ctx.hasLoaded` 才不會把照規則做的操作算成誤擋：
  - 用 Read 讀對照表裡的 SKILL.md、或用 Skill 工具載入，算一次載入（規則同 `load-recorder.mjs` 的 `extractLoad`）。
  - 使用者親自送出、以斜線加 skill 名稱開頭的提示，算一次載入，含 `<command-name>` 包裝的寫法（規則同 `extractSlashLoad`）。子代理的提示、工具結果與轉送的訊息不算。
  - 子代理的載入只算子代理自己的，主控的只算主控的。子代理的紀錄用 `isSidechain` 與 `agentId` 欄位，或放在 `subagents` 資料夾的檔名判斷。這個格式只靠欄位推斷，沒有對真實紀錄查證。
- 輸出只有四種欄位：次數（對話紀錄檔數、試跑的筆數、會被擋下的筆數、各原因代號的筆數）、原因代號、對話的識別碼、時間。輸出不含對話的內容與紀錄檔的路徑。
- 判斷紀錄寫進暫存目錄，跑完刪除，不寫進 repo 的 `.claude/skill-flow-loads/`。
- 試跑只在這台電腦做。環境變數 `CI` 有值時程式拒絕執行，CI 不執行試跑。

### 三條限制

1. 紀錄檔只由這個程式讀。主控與其他工人不直接讀對話紀錄檔。
2. 主控只為了判斷是不是誤擋，讀會被擋下的那幾筆操作的內容。其他筆不讀。
3. 讀到的內容不作為決定或進度的依據。決定與進度只看票、規格與 repo。

### PR 的 Evidence 必須有三項

- 試跑的筆數。
- 會被擋下的筆數。
- 會被擋下的每一筆的判斷：誤擋或該擋下，附一句理由。有誤擋時，先修檢查再試跑，沒有誤擋才改成 `block`。

## 未完成的項目

#298 規劃的程式都已合併，`enforce` 已打開。建 issue 的負責 skill 是 `to-spec`（規格 issue）、`to-tickets`（實作票）、`wayfinder`（地圖與地圖的子票），寫在對照表的 `issueCreateOwners`。載入其中任一個後建 issue 放行。只載入 `grilling` 或 `domain-modeling` 就建 issue，照設計擋下。

已知限制：

- 評估題的題目放在 repo 外的 `${XDG_DATA_HOME:-$HOME/.local/share}/rent-poc/skill-eval`，由使用者增修。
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
