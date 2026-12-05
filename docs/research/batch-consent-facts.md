# MIL-226、MIL-227 事實檔（共有人同意門檻與同意書）

讀取日期：2026-11-29。來源：`origin/dev` 最新 commit `0adbe05b`。唯讀調研，沒有改任何檔。
縮寫：`R92`、`R95`、`R96` 是 migration `0092`、`0095`、`0096`。`A31` 是 ADR-0031。`S` 是登記申請與共有規格（未收入 repo）。
法律部分不是法律意見。依據：共有出租的同意門檻調研（未收入 repo）與本次補查。

## 0. 一頁結論

1. 純函式的底子已有：`src/lib/ownership/roster.ts:117-135` 的 `sumFractions`、`compareFractions`。缺門檻函式本身。
2. 門檻資料來自存續錨點上最新的所有權部（R92:64）。出面簽約人的列用活的對應找。
3. 目前沒有給系統內部用的讀取函式。`get_ownership_roster`（R96:371）是呼叫者視角，不能當來源。要新增內部定義者函式。
4. 送簽前提掛在 `loadSendInputs`（`src/lib/practitioner-assignment/send.ts:53`）與 `checkSendPreconditions`（`src/lib/send-preconditions/check.ts:218`）。三個呼叫端都要接。
5. 委託管理與包租由業者主辦，屋主是另一個組織。現行閘讀呼叫者自己的節點，業者沒有節點。226 的函式要以屋主組織為對象。
6. 法律最不會違法的做法：租賃、包租、委託管理都套第 820 條第 1 項。租期長不改門檻。形式與期間見第 4 節。
7. 建議 226 切 2 段，227 切 3 段以上。順序：226 資料段，227 資料表，兩張的畫面段並行。

## 1. MIL-226 送簽前檢查共有人的同意門檻

### A. 驗收條件與留言重點

票面共 15 條（Linear MIL-226，Backlog，沒有留言）：

1. 到 3. 純函式，整數分數，六種表格案例（各 1/2 兩人、各 1/3 三人、逾 2/3 一人、公同共有均等、剛好 1/2、剛好 2/3）。
4. 到 7. 租賃與包租送簽前檢查，放共用送簽前提，委託管理開放時自動套用，轉租不檢查，單獨所有不出現。
8. 到 9. 未達門檻擋下，寫人數與應有部分差距與民法第 820 條，不得寫「租約無效」。
10. 同意來源只有出面簽約的共有人，為同意書留接點。
11. 到 12. 出租人欄或委託人欄填他，權利範圍帶入他的應有部分。
13. 所有權部改變時重新計算。
14. 到 15. 沿用 MIL-205 測試寫法，`npm run verify` 通過並列出新增的 `*.pg.test.ts`。

與 2026-11-10 後模型的關係：

- 第 4、5 條成立，但委託管理與包租的主辦組織是業者（B 節第 6 點）。第 10 條改寫：門檻以存續物件上最新的所有權部為準（主控 2026-11-29）。
- 出租人欄對租賃合約是 `landlordName`、`landlordEmail`。包租與委託管理的由申請帶入（MIL-211、MIL-212）。
- 沒有條件被別張票做掉，也沒有條件碰金流。

主控留言重點（MIL-225 給 MIL-226 的接點）：

- 系統內部最新的所有權部：存續錨點上 `printed_on DESC, recorded_at DESC, id DESC` 第一份。
- 活的對應：節點在 `registry.verified_ownership_keys` 有列，含 `carried = true`。
- 算誰出面簽約用最新所有權部的活的對應。

### B. 現況

1. 分數：`src/lib/ownership/roster.ts:94-135` 有 `Fraction`、`reduceFraction`、`sumFractions`、`compareFractions`、`ONE`，全程 BigInt，檔頭（`:4`）寫明給 MIL-226 用。資料庫側有 `registry.sum_fractions`（R92:26）。門檻函式不存在。
2. 所有權部的資料：
   - `registry.ownership_rosters`（R92:64）：`ownership_type` 是 `sole`、`common`、`joint`，`printed_on`，`row_count`。
   - `registry.ownership_roster_rows`（R92:81）：`row_no`、`holder_masked`、`share_num`、`share_den`（最大 999999）、`share_presumed`。
   - `registry.ownership_roster_links`（R92:96，R95:73 改主鍵為 `(roster_id, node_id)`，R96:32 加 `carried`）：列對應到組織與節點。
   - 三張表 `REVOKE ALL FROM PUBLIC, app_rw`，讀寫只經定義者函式。只增不改（觸發器擋 UPDATE、DELETE）。
   - 公同共有（`joint`）的各列 `share_num/share_den` 就是潛在應有部分。謄本沒寫時 `share_presumed = true`，推定 1/n（R92:216 的註解）。營運者得在填所有權部時改比例。合計必須剛好等於 1（R92:171）。
3. 讀取函式：`registry.get_ownership_roster`（R96:371，呼叫者視角，不回 ID）、`registry.ownership_roster_for_item`（R95:717，只有營運者）、TypeScript 的 `roster-repository.ts:28`、`:59`。沒有給系統內部、以某組織為出面簽約人、回最新所有權部加該組織列的函式。
4. 現有的送簽閘（MIL-205）：`gate.ts:64` 的 `canSendContract`，`:82` 的 `leasingAuthorityFactsOf`，`send-facts.ts:16` 的 `loadLeasingAuthorityFacts`（合約類型不綁物件時回 undefined），`repository.ts:127` 的 `getOwnershipGate`（讀呼叫者自己的節點），`preconditions.ts:162` 的 `checkLeasingAuthorityPreconditions`。
5. 送簽路徑，四種合約：

   | 合約 | 合約類型 `requiresProperty` | 送簽支援 | 送簽 route | 現況 |
   |---|---|---|---|---|
   | 租賃 `lease` | 是 | 是 | `src/app/api/contracts/[id]/send/route.ts:17` | 經 `loadSendInputs` 載入閘 |
   | 委託管理 `management` | 否（`contract-types/management.ts:80`） | 否（`:79`，`sendSupported: false`） | 同上，route 在 `:35` 擋下 | 完全沒有閘。`loadLeasingAuthorityFacts` 回 undefined |
   | 包租 `master_lease` | 是（`master-lease.ts:41`） | 是 | 同上 | 載入閘，但讀的是業者組織自己的節點 |
   | 轉租 `sublease` | 是（`sublease.ts:55`） | 是 | 同上 | 同包租 |

   - 同一個 route 服務四種合約。分流在 `contractTypeDefinition`，不在 route。
   - `loadSendInputs` 的呼叫端有三處：`send/route.ts:24`、`src/app/api/contracts/[id]/practitioners/route.ts:46`（送簽預覽）、`src/lib/contract-wizard-load.ts:57`（精靈）。三處共用同一組事實，新增的檢查必須三處一致。
   - `evaluateSend` 在 `src/lib/practitioner-assignment/service.ts:140` 與 `:241` 把 `leasingAuthority` 傳給 `checkSendPreconditions`。
   - 精靈的前端原因清單：`src/lib/contract-wizard.ts:221` 的 `sendBlockReasons`，加上伺服器回的 `reasons`。
6. 建案件路徑：`POST /api/contracts` 帶 `case_kind` 在 `route.ts:75`，委託管理案件不走這條（MIL-212）。閘在 `route.ts:99` 與 `property-entry.ts:84`，都讀主辦組織自己的節點。業者組織有營運資料列（R92:16）但沒有節點，所以業者建案件在現行閘下被擋。缺口由 MIL-210、211、212 處理，不在這批。
7. 合約欄位與權利範圍：
   - 租賃合約標的條文只有地址、名稱、型態、面積（`src/lib/contract-clauses.ts:84-88`），沒有權利範圍。
   - 包租與轉租合約的標示條文有「權利範圍」，內容放自由文字 `titleNote`（`src/lib/master-lease-clauses.ts:99`、`sublease-clauses.ts:121`，型別在 `src/lib/lease-family-terms.ts:29`）。
   - 委託管理合約的標的在委託標的清單（`src/lib/mandate-schedule`），沒有權利範圍欄。
   - `landlordName`、`landlordEmail` 在 `src/lib/contract-types/lease.ts:92-93` 初始為空。委託人是 `mandatorName`、`mandatorEmail`。
   - 結論：權利範圍沒有結構化欄位。票面的「現況是空白」仍正確。
8. 測試先例：`contracts.gate-send.route.test.ts:30`、`gate.test.ts`，共用案例表加資料庫函式跑同一份的做法在 `outcome-cases.ts`、`ownership-change-cases.ts`。建議沿用。

### 門檻計算（題 1）

輸入：最新所有權部的列（分子、分母）、出面簽約人的列號、同意書涵蓋的列號集合。

1. 分母：總人數 `n = row_count`。每列一人，公同共有也一列一人。
2. 單獨所有（`sole`）：1 列，1/1。不出現檢查。
3. 同意集合 `C`：出面簽約人那一列，加上有效同意書涵蓋的列。去重。
4. 分子：`S = sumFractions(C 的各列 share_num/share_den)`。BigInt，通分約分。分母上限 999999，加總後分母可能很大，BigInt 不會溢位。SQL 側用 `numeric`。
5. 條件 A：`k > n/2`，用整數判斷 `2k > n`。而且 `compareFractions(S, 1/2) = 1`。
6. 條件 B：`compareFractions(S, 2/3) = 1`。
7. 通過條件：A 成立，或 B 成立。
8. 嚴格大於。1/2 不過，2/3 不過。測試必含這兩個邊界。
9. 管理約定通過核對且授權簽約人出租時，視為通過，不看 A、B。見 MIL-227。
10. 列上沒有對應（那位共有人不在平台上）：算法與有對應完全相同。對應只用來找出面簽約人自己的那一列。其他人的同意只來自同意書涵蓋的列。
    - 不能把「別人在平台上」當成同意。那是洩漏平台成員，也不是法律上的同意。
11. 出面簽約人在最新所有權部沒有活的對應：fail closed，擋下。原因文字用固定句。
12. 差距：人數差 `max(0, floor(n/2) + 1 - k)`，應有部分差距用分數顯示，A、B 兩條路徑都列。
13. 「需要你與陳○同意」：n 最多 50，列依應有部分排序，貪婪加驗證找最小集合。集合有多個時寫「還差 1 位，可以是下列任一位」。兩人各 1/2 時集合唯一，寫「需要你與陳○同意」。遮罩姓名是屋主本來就讀得到的名單。
14. 回傳形狀建議：`{ met, byRule, agreedCount, total, agreedShare, shortfall, candidates }`。純函式，前後端共用，放 `src/lib/ownership/consent-threshold.ts`。

六種案例要換成具體數字，放共用案例表：

| 案例 | n | 同意 | 預期 |
|---|---|---|---|
| 各 1/2 兩人，只有簽約人 | 2 | 1/2，1 人 | 不過（人數不過半，部分不過半） |
| 各 1/2 兩人，兩人 | 2 | 1/1，2 人 | 過 |
| 各 1/3 三人，只有簽約人 | 3 | 1/3，1 人 | 不過 |
| 各 1/3 三人，兩人 | 3 | 2/3，2 人 | 過（A 成立） |
| 一人 3/4，另兩人各 1/8 | 3 | 3/4，1 人 | 過（B 成立，人數不計） |
| 公同共有均等（配偶加兩子女，各 1/3） | 3 | 兩人 | 過；一人不過 |
| 剛好 1/2：一人 1/2，另三人各 1/6 | 4 | 1/2，1 人 | 不過 |
| 剛好 2/3：一人 2/3，另兩人各 1/6 | 3 | 2/3，1 人 | 不過（人數 1 不過半，部分不逾 2/3） |

### C. 要動的檔與段數

資料段（M）：

- 新增 `src/lib/ownership/consent-threshold.ts` 與測試，加共用案例表檔。
- 新增 migration（內部定義者函式）：`registry.consent_basis(...)`。輸入是出面簽約的組織與物件的租賃單位，輸出最新所有權部的各列、出面簽約人的列號、是否有對應。`app_rw` 不能直接呼叫的版本加一個給送簽用的包裝，只回「達到或未達到」與差距，不回其他共有人的組織或節點 ID。
- 新增 `src/lib/ownership/consent-facts.ts`：`loadCoOwnerConsentFacts(tx, contract)`，與 `loadLeasingAuthorityFacts` 並列。
- 改 `checkSendPreconditions` 與 `SendPreconditionFacts`（`check.ts:65-75`、`:242-244`）：新增 `coOwnerConsent?` 事實與原因碼 `co_owner_consent_below_threshold`、`co_owner_consent_signer_not_on_roster`。
- 改 `loadSendInputs`（`send.ts:53`）、`practitioners/route.ts:46`、`contract-wizard-load.ts:57`。
- 契約欄位帶入：出租人欄由出面簽約人填；權利範圍帶入需要新欄位或把 `titleNote` 結構化（見 F 節技術題）。
- 測試：兩份案例表、route 層、真實 RLS 的 `*.pg.test.ts`。

畫面段（S，小）：

- 送簽確認頁與精靈顯示原因。落在 `src/components/ContractWizard.tsx:327` 附近與送簽原因清單。
- 屋主看到「依最新核對的謄本，需要你與陳○同意」。物件頁或合約頁一處。
- 載入 `impeccable`，遵守 `docs/agents/frontend-guidance.md`。不寫 E2E。

建議 2 段：M 中大，S 小。

### D. 安全與不洩漏

- 新表：無。新定義者函式讀跨組織的 `ownership_roster_links`。票面寫「安全相關：否」，建議改成「是」，主控讀函式全文。
- 函式只回：出面簽約人的列號、各列遮罩姓名與應有部分、是否達標。不回其他列的對應狀態與任何組織、節點 ID。
- 對同樣的所有權部與同意書，共有人在平台上與不在平台上的回應必須逐位元相同。沿用 MIL-225 的逐位元對照法（`ownership-join.route.test.ts`）。
- 承租人與業者只看「同意已達門檻」。

### E. 相依

- 等：MIL-223（已併入）。MIL-225 資料段三（migration `0098` 的「加入為共有人」補對應）不阻擋 226 的函式，但 226 的 `pg` 測試要用「加入為共有人」造資料時，要等 0098 或自己直接寫 SQL。
- 擋：MIL-227（要計入同意書）、MIL-211、MIL-212（擬約送簽要接這個前提）。
- 撞檔：`check.ts`、`send.ts`、`contract-wizard-load.ts`、`practitioners/route.ts` 與 MIL-211、MIL-212 的送簽接線撞。226 的資料段先做，211、212 再接。
- 與 MIL-225 資料段三：226 新函式只讀，不取鎖。若要取鍵的鎖，順序必須先平台鏈再鍵（MIL-225 留言「已知限制」）。
- 能同時做：226 資料段與 227 資料表設計。227 的「計入門檻」等 226 資料段。

## 2. MIL-227 上傳共有人同意書與管理約定

### A. 驗收條件與留言重點

票面共 14 條（Linear MIL-227，Backlog，沒有留言，安全相關為是）：

1. 到 2. 簽約人上傳同意書並選涵蓋的列，也得上傳管理約定。
3. 管理約定通過核對且授權簽約人出租時，視為達到門檻。
4. 到 6. 營運者在審核台核對，記錄範圍與期間，一份同意書對一份契約，文件寫更長時照文件。
7. 到 9. 通過的同意計入門檻，屋主看到人數與應有部分合計，所有權部改變後列不存在的同意不計入。
10. 到 11. 承租人與業者只看到「已達門檻」，看不到原檔與其他共有人姓名。
12. 沿用經紀人員所屬業者同意書的做法。
13. 到 14. 滲透測試，`npm run verify` 通過並列出新增的 `*.pg.test.ts`。

與新模型的關係：

- 第 5 條「一份同意書對一份契約」：契約在上傳時可能還沒送簽。建議綁「契約（草稿階段就存在）」，不綁簽署任務。
- 第 9 條與 MIL-225 資料段二相容。所有權部換新後，同意書記的是舊所有權部的列。要決定「列已不存在」的判定法，見 F 節技術題。
- 第 12 條「沿用經紀人員所屬業者同意書」要小心。那套流程（`registry.submit_consent`，`0047:449`）掛在任職上，證據檔放 `vault`（`0044`）。出租同意書掛在契約與物件上，不適用 vault 的 subject 型別。建議沿用「流程與欄位」，資料表照 `org.ownership_submissions` 的模式（`0079:160-228`）。
- 第 10、11 條與 S 的「業者看得到的內容」一致（S:83、84）。
- 沒有條件碰金流。

### B. 現況

1. 同意書相關程式：
   - 經紀人員所屬業者同意書：上傳 `src/lib/practitioners/applicant.ts:373`（`submitConsentLetter`），流程 `src/lib/practitioners/flows.ts:152`，route `src/app/api/practitioner/employments/[id]/consent-letter/route.ts`，審核台 `src/components/CredentialReviewPanel.tsx`，核對函式 `registry.record_consent_check`（`0047:665`），有效期欄位 `consent_valid_until`、`consent_ended_at`（`0047:61-62`），計時器 `src/lib/registry-rules/timers.ts`。
   - 證據檔：`src/lib/practice-entities/evidence.ts:56` 的 `storeEvidenceFiles`，順序是先寫 FileStore、再開交易登記中繼資料、失敗刪檔。
   - 這套是任職專用。審核項目型別 `consent` 的 subject 是任職（`0073:399`、`0073:447`）。
2. 謄本送件的模式，較適合照抄：
   - `org.ownership_submissions`（`0079:160-228`）：RLS `org_isolation`，只增不改，`object_key` 與 `sha256` 不給 `app_rw` 讀，`GRANT SELECT` 只列非敏感欄位。
   - `org.read_ownership_file`（`0079:589`）：讀原檔只經這個函式，同交易寫 `vault.read` 稽核事件，營運者或組織成員才能呼叫。
   - 審核台項目型別 `review_items.type`（`0079:14-24` 的 CHECK 清單，含 `leasing_authority`、`anchor_rekey`）。新增型別要重寫這個 CHECK。
3. 告知同意：`src/lib/consent/notices.ts:12` 的 `NOTICE_TYPES` 只有四種，沒有共有人同意書個資。要新增型別與版本，標待法務確認（MIL-62）。
4. 簽署模組不能用（一標的一份文件，簽署人限自己組織，`0084`，S:219）。「共有人同意」在 `src`、`docs/adr` 沒有實作。

### C. 資料（題 4）

建議的表（`org` schema，仿 `ownership_submissions`），暫名 `org.co_owner_consents`：

| 欄位 | 說明 |
|---|---|
| `id` | ULID |
| `org_id` | 上傳者的組織。RLS 依此 |
| `kind` | `consent_letter` 或 `management_agreement` |
| `contract_id` | 對應的合約。一份同意書對一份合約。管理約定另議，見 F 節 |
| `anchor_id`、`roster_id` | 存續錨點，與上傳當下選列所依的所有權部 |
| `covered_rows` | 涵蓋的列號陣列，必為 `roster_id` 內的列 |
| `scope_note` | 營運者記錄的涵蓋事項（出租、委託管理、含轉租與否） |
| `valid_from`、`valid_until` | 營運者記錄的期間。文件寫更長時照文件 |
| `status` | `pending_review`、`verified`、`rejected`、`ended` |
| `object_key`、`sha256`、`byte_size`、`content_type`、`file_name` | 檔案。key 與 sha256 不給 `app_rw` 讀 |
| 核對欄位 | `decided_by`、`decided_at`、`reason`。可放獨立的 `registry` 表仿 `ownership_decisions`（`0079:134-150`） |

- 檔案：FileStore 的 `general` 用途，key 前綴 `org/<org_id>/`，CHECK 保證（同 `0079:188`）。型別限 pdf、png、jpeg。
- 狀態轉移由定義者函式做，不直接 `UPDATE`。核對記錄只增不改，狀態變化另寫事件列。
- 計入門檻：函式讀 `status = 'verified'` 且期間涵蓋現在、`contract_id` 相符、`covered_rows` 都在最新所有權部上的同意書。
- 所有權部換新之後「列已不存在」：新舊所有權部用遮罩姓名加登記次序對應（R96 的 `ownership_change_plan`，`R96:160`）。建議同意書記列的身分用「遮罩姓名加登記次序」加 `roster_id`，換所有權部後以同一個對應規則判斷列是否還在。對應不出來時視為不在，不計入。這與 MIL-225 的 `ambiguous` 規則一致，方向安全。
- 被判不合格：狀態 `rejected`，記原因（固定文字，不透露他人資訊）。上傳者可重傳新的一份。舊的留存，不刪（只增不改）。`pending_review` 的項目同一份合約只有一張待審（仿 `review_items_one_open_leasing_authority`，`0079:26`）。
- 核對流程與審核台接點：
  - 新增 `review_items.type`，如 `co_owner_consent`。subject 是同意書 ID。payload 放上傳組織的 ID（只給營運者，仿 `claimant_org_id`）。
  - 營運者看：原檔、涵蓋列的遮罩姓名與應有部分、出面簽約人的列、合約類型。營運者決定：通過（記範圍與期間）或不通過（原因）。
  - 審核台路徑仿 `src/app/desk/ownership/[id]` 與 `src/app/api/desk/ownership/[id]/decision`。
- 稽核：`vault.upload`、`vault.read`、核對決定各寫事件。payload 只放 ID 與計數，不放姓名與檔名（稽核鏈寫入後刪不掉，見 `src/lib/ownership/repository.ts:15`）。

### 不洩漏：上傳者能否因此知道其他共有人在不在平台上

結論：做得到不洩漏，條件有五個。

1. 選列的畫面：列出的是屋主本來就讀得到的遮罩名單。每一列同樣顯示，不標任何列「在平台」。只有「你的這一列」（`is_mine`，既有行為）。
2. 上傳、審核、通過或退回的回應與通知，不隨涵蓋的列是否有對應而不同。
3. 營運者核對時看得到對應，但不得把「這一列是平台上的某人」寫進給上傳者的任何文字。退回原因用固定選項。
4. 門檻顯示只回人數與應有部分合計。不回「其中某位已在平台同意」。
5. 屋主輸入對方 email：平台不得拿它比對平台使用者，也不得寄信。第一階段紙本流程用不到，見 P2。

### D. 安全與不洩漏

- 是安全相關。主控要讀 migration 全文。
- 新表 `org.co_owner_consents`：`ENABLE` 與 `FORCE ROW LEVEL SECURITY`，政策 `org_isolation`（`org_id = current_setting('app.org_id', true)`，仿 `0079:200` 附近）。`REVOKE ALL FROM PUBLIC`。`GRANT INSERT` 與欄位級 `GRANT SELECT`（不含 `object_key`、`sha256`）給 `app_rw`。觸發器擋 UPDATE、DELETE、TRUNCATE。
- 營運者決定與狀態事件放 `registry` 表，`REVOKE ALL FROM PUBLIC, app_rw`，只經定義者函式。
- 讀原檔函式仿 `org.read_ownership_file`（成員或平台營運者，同交易稽核）。
- 給承租人與業者的函式只回布林「同意已達門檻」，以合約為對象，用合約既有的存取檢查。不收呼叫者傳入的組織或節點 ID（同 `send-facts.ts:14`）。
- 誰能讀：上傳者組織讀自己的中繼資料，原檔經函式。營運者讀全部。承租人、業者、別的組織、同物件的其他共有人讀不到。
- 滲透測試涵蓋：別的組織、承租人、業者、同物件的另一位共有人、猜 ID。回應與「不存在」逐位元相同。
- 個資：同意書含第三人姓名與簽名，見 L6。

### E. 相依

- 等：226 的純函式與 `consent_basis`。MIL-225 資料段二已併入，失效測試可做。
- 擋：無。MIL-211、MIL-212 的送簽接線只需 226。
- 撞檔：`review_items_type_check` 的 CHECK 重寫（`0073`、`0079` 都改過）。與同時有人新增審核項目型別的 migration 會撞編號與清單。派工前主控要查 `dev` 上最新的 CHECK 清單。
- 撞檔：`src/lib/consent/notices.ts`、`DeskQueue.tsx:30`。
- migration 編號：MIL-225 資料段三佔 `0098`。227 從 `0099` 起，需向主控確認。

## 3. 分段與順序（題 5）

建議派工單位：

| 段 | 內容 | 大小 | 等 |
|---|---|---|---|
| 226-M | 純函式與案例表、`consent_basis` 函式、送簽前提接線三處、契約欄位帶入 | 中 | 無 |
| 226-S | 未達門檻的訊息與「需要你與陳○」的畫面 | 小 | 226-M |
| 227-D1 | 同意書表、RLS、上傳 route、讀原檔函式、「布林」函式、告知型別 | 大 | 226-M 的函式簽名定案 |
| 227-D2 | 營運者核對函式、審核項目型別、審核台 route、期間與範圍記錄、所有權部改變失效 | 中 | 227-D1 |
| 227-S1 | 屋主上傳畫面與目前同意的人數 | 中 | 227-D1 |
| 227-S2 | 審核台核對畫面 | 中 | 227-D2 |

順序：226-M，再 227-D1。226-S 與 227-D1 可同時。227-D2 之後，227-S1 與 227-S2 並行。

227 建議拆成資料段兩次（表與函式、核對），讓主控分兩次讀安全相關的 migration。

與 MIL-211、MIL-212：

- MIL-211、MIL-212 都在 Backlog，驗收條件沒有同意門檻。S:236 要求它們接門檻。建議各加一條：送簽前提包含 `coOwnerConsent`。
- 委託管理與包租的出租人欄、委託人欄「由申請帶入」。出面簽約的共有人就是申請的屋主（`mandate_requests.owner_org_id`，`0086:44`）。門檻函式要用這個組織找列。
- 業者看到的只有「同意已達門檻」（S:83）。所以門檻函式要有兩個入口：屋主組織脈絡回詳細差距，業者組織脈絡只回布林。
- `management` 的 `requiresProperty` 為 false（`management.ts:80`）。`loadLeasingAuthorityFacts` 對它回 undefined。委託管理合約的物件在委託標的清單，是多筆。檢查要對清單中每一個租賃單位的存續錨點各算一次。多筆時任一筆未達就擋，原因列出是哪一筆（用業者本來看得到的物件名稱）。
- 代管的租賃案件：建議不重算，委託管理已通過。委託後所有權部改變見 L-E。

## 4. 法律題（題 3）

把握度：高是條文原文明確，中是函釋或判決轉述，低是推論或查無。

**L1 委託管理契約是否為管理行為而適用第 820 條**

- 條號：民法第 820 條第 1 項。原文已核對（https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=B0000001&flno=820 ）：除契約另有約定外，過半數人數加過半數應有部分，應有部分逾三分之二者人數不計。
- 推論：委託他人代為出租與管理，是決定管理方法，屬管理。L1 調研標為推論（B8）。本次補查沒有找到多數決委任第三人管理的函釋或判決。
- 把握度：中低。
- 最不會違法：委託管理契約也照第 820 條第 1 項檢查。比全體同意寬，比不檢查嚴。
- 問律師：「共有人以多數決委任管理公司代為出租與管理整戶，是否屬第 820 條第 1 項管理行為？」

**L2 包租契約適用哪一條**

- 條號：民法第 820 條第 1 項。包租契約是屋主出租給包租業者，同出租（法務部 101.01.16 法律字第 10100503670 號）。
- 轉租需出租人同意（條例第 9 條）。這份同意是否與第 820 條同意合一，查無。
- 把握度：高（出租屬管理），中低（轉租同意）。
- 最不會違法：包租契約檢查一次。同意書文字涵蓋「出租給包租業並同意其轉租」。轉租契約不檢查。
- 問律師：「共有人以多數決同意出租給包租業，是否一併涵蓋同意轉租？」

**L3 租期多長會變成處分而要全體同意**

- 條號：民法第 819 條第 2 項（處分須全體同意）。土地法第 34 條之 1 不適用出租：條文沒列出租，執行要點第 3 點的處分限於有償讓與。最高法院 79 年度第 2 次民事庭會議決議（三）認為出租是管理（引自法務部 101.01.16 函）。
- 租期上限 20 年（民法第 449 條）。沒有找到台灣見解把長期出租當處分。搜尋只出現日本法，不能採用。
- 把握度：中（無明文），長期租賃見解低（查無）。
- 最不會違法：租期不改門檻。同意書寫明租期或期間上限。
- 問律師：「共有物出租到 20 年上限，是否仍屬管理？」

**L4 同意書的形式、有效期、撤回**

- 形式：第 820 條沒有形式規定（L1 調研 B2）。民法第 422 條字據要求是租約的形式，不是同意的形式。印鑑證明沒查到要求。
- 有效期：無明文，依文件。
- 撤回：沒查到。已訂立的租約，未達多數決時在當事人間仍有效（法務部 101.11.15 法律字第 10100135930 號）。
- 把握度：低到中。
- 最不會違法（平台政策）：書面，載明房屋（門牌、建號）、事項、期間上限、日期。同意人親簽或蓋章。不要求印鑑證明，不收身分證影本。營運者核對簽名人與所有權部的列。期間依文件，文件沒寫時只計入該合約。第一階段不做撤回流程，通知撤回時營運者標 `ended`，已送簽的合約不受影響。
- 問律師：「同意出租的書面是否要附身分證明或印鑑？同意後撤回對已簽租約的效力？」

**L5 共有人之間有分管契約或管理約定**

- 條號：第 820 條第 1 項「除契約另有約定外」、第 826-1 條第 1 項。法務部 113.05.28 法律字第 11303507250 號：分管契約未登記只在當事人間有效。法務部 111.09.22 法律字第 11103512120 號：占有特定部分可用多數決或全體契約，性質不同。
- 補查：下級法院判決引述，有分管契約者出租分管部分無須他共有人同意（字號與原文未核對）。
- 把握度：中。
- 最不會違法：只有營運者核對通過、明文授權簽約人出租這個租賃單位的約定，才視為達標。只涵蓋一部分（分管）時不視為達標，仍走多數決。所有權部換新後約定要重新核對，因為受讓人不一定受拘束。
- 問律師：「未登記的分管契約授權一人出租整戶，對新受讓人是否有效？平台可否因此免多數決？」

**L6 同意書上第三人的個資**

- 條號：個資法第 5、8、19、20 條（見 `co-ownership-disclosure-law.md`）。同意書含其他共有人姓名與簽名，上傳者不是本人。
- 把握度：低。
- 最不會違法：只蒐集同意書，不蒐集身分證影本與聯絡方式。新增告知型別（`NOTICE_TYPES`），標待法務確認（MIL-62）。原檔只有上傳者組織與營運者讀得到，讀寫稽核。
- 問律師：「平台蒐集他人簽名的同意書，是否須另行通知該共有人？」

## F. 要主控決定的題目

### 技術題

- T1 權利範圍怎麼帶入合約。選項：(a) 新增結構化欄位 `rightsScope`；(b) 沿用 `titleNote` 預填；(c) 只在包租與轉租預填。建議 (a)。租賃合約條文沒有權利範圍（`contract-clauses.ts:84`），自由文字無法測試。範本改版要新版本，未審閱範本在正式金鑰下不能送簽（A30 決議 6）。
- T2 門檻函式的放法。選項：(a) 資料庫定義者函式加 TypeScript 鏡像與共用案例表；(b) 只有 TypeScript。建議 (a)，與 MIL-225 的 `outcome.ts` 同做法。
- T3 業者脈絡怎麼找屋主的列。選項：(a) 由申請的 `owner_org_id`（`0086:44`）在函式內部讀；(b) 業者傳組織 ID。建議 (a)。要等 MIL-210 的資料到位才能接線，226 先做成以組織為參數的內部函式。
- T4 同意書綁合約或簽署任務。建議綁合約。複製草稿（`contracts/[id]/copy`）時不自動帶入。
- T5 所有權部換新後列是否還在。建議用 `ownership_change_plan`（R96:160）的對應規則，對應不出來時不計入。

### 產品題

- P1 差距訊息寫到什麼程度。選項：(a) 寫遮罩姓名；(b) 只寫人數與應有部分。建議最小集合唯一時用 (a)，有多個時列候選。
- P2 屋主輸入對方 email 的用途。選項：(a) 第一階段不蒐集；(b) 只存屋主自己的草稿，平台不寄信；(c) 平台寄信。建議 (a)。(c) 違反「業者不主動寄信」與不洩漏。保留欄位時選 (b)，且不得比對平台使用者。
- P3 兩位共有人都在平台上時，是否仍要上傳同意書。建議是。第一階段不做平台內互相按同意。
- P4 王先生與弟弟各有整戶單位，各自對同一間房建案件，是兩份合約各自檢查。建議第一階段不另擋。
- P5 簽約人不在最新所有權部的列上。建議 fail closed，固定原因句。

### 法律題

- L-A 委託管理適用第 820 條（L1）。建議採用，標待法務確認。
- L-B 租期長不另加嚴（L3）。建議採用。
- L-C 同意書形式（L4）。建議採保守做法，不要印鑑證明與身分證影本。
- L-D 管理約定只有明文授權簽約人出租這個租賃單位時才視為達標（L5）。建議採用。
- L-E 簽約之後所有權部才變動，已簽的合約不重新檢查，只影響之後的送簽。建議採用（法務部 101.11.15 函：租約在當事人間有效）。

## 5. 金流與查不到的事項

金流：兩張票的驗收條件都不涉及沖銷、預收抵充、押金或對帳。

沒核對或查無：

1. 台灣見解中長期租賃是否屬處分，查無。
2. 多數決委任第三人管理的函釋，查無。
3. 分管契約授權出租整戶的最高法院原文，只讀到下級法院引述，字號未核對。
4. 同意書形式與印鑑證明，無明文。
5. `0098` 在 `origin/dev` 不存在（在途），依 MIL-225 留言，沒讀 migration。MIL-210 業者營運資料列的實作範圍沒逐檔讀。
