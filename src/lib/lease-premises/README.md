<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向票與公告的對照，句長規則不適用 -->
# `src/lib/lease-premises/`：租賃標的（租賃類契約共用）

票是 #1337（住宅租賃契約 v7，公告第二點租賃標的）與 #1317（包租契約書 v6 公告第一點、轉租契約書 v5 公告第二點）。三種合約用同一層，不另做一套：做法和 `src/lib/lease-payment-terms/` 相同，`premisesProfileOf` 依合約類型與範本版本決定收不收。包租 v5 以下與轉租 v4 以下不收，行為不變。

## 資料放哪裡

| 資料 | 合約欄位 | 來源 |
|---|---|---|
| 登記標示：基地坐落、專有部分面積、主建物、附屬建物、共有部分、車位的有無與位置、無門牌時的房屋稅籍編號 | `premises`（型別 `PremisesMark`，`src/lib/premises-mark/`） | 建立草稿時從物件帶入，之後與物件脫鉤，草稿上得修改；重新帶入是 `POST /api/contracts/[id]/premises/reload` |
| 門牌 | `propertyAddress` | 物件的地址快照 |
| 專有部分建號 | `propertyBuildingNo` | 建立草稿時從物件的建號資料帶入（`anchorKeyText`，例如 `01234-000`）；舊物件沒有建號資料時沒有這個鍵，草稿上得手填 |
| 專有部分權利範圍 | `rightsScope` | 伺服器端建立草稿時算出，不讓人改：屋主自管用最新核對的所有權部；業者代管讀不到屋主的所有權部，改用委託管理申請的值（`registry.request_unit_marks`，`ownership/consent-facts.ts` 的 `practiceRightsScopeOf`，和委託管理契約同一個來源與換算，只有委託人自己的應有部分，不含其他共有人的資料）；兩個來源都沒有時不帶。包租與轉租的來源見下一節 |
| 租賃範圍、車位使用時間、其他、有無他項權利與種類、有無查封登記 | `premisesTerms`（型別 `LeasePremisesTerms`） | 每份契約自己填，物件沒有 |

`premises` 是空物件與沒有這個鍵視為同一件事：存檔與重新帶入用 `settlePremisesKey`（`src/lib/premises-mark/contract-draft.ts`），兩種寫法互換不算內容改動，審閱期的交付日不會被清空。條文都印公告的空白表單。

### 包租與轉租的權利範圍（#1317）

| 合約 | 來源 | 位置 |
|---|---|---|
| 包租 v6 | 這個案件的來源申請：出租人（送出申請的屋主）自己的應有部分 | `requestRightsScopeOf`（`src/lib/ownership/consent-facts.ts`） |
| 轉租 v5 | 涵蓋這個租賃單位、已簽完、案件生效中的包租契約。包租契約是 v5 以下時沒有這個值 | `coveringMasterLeaseCaseOf`（`src/lib/contracts/covering-master-lease.ts`） |

都只讀得到目前組織自己的案件。轉租只帶權利範圍：包租契約的租賃範圍、他項權利、查封與示意圖都不帶，每份契約自己選。

## 檔案

| 檔案 | 內容 |
|---|---|
| `terms.ts` | 標籤（也是缺漏的 `field`）、選項、字數上限、`premisesIssues`（送簽前的缺漏）、`premisesTermsInputError`（存草稿的形狀檢查）、`buildingNoInputError`、整理存檔的值 |
| `scope.ts` | 給契約本文以外的地方讀（附件二、轉租後通知出租人的信）。`leaseScopeOf`：這份契約的租賃範圍，新版本讀 `premisesTerms`，舊版本讀 `terms.scope`。`premisesPlaceOf`：租賃標的寫哪一間，新版本而且沒有門牌時是房屋稅籍編號，其餘是地址（#1492）。資料庫的 `org.owner_sublease_notice`（migration 0525）是同一個規則，兩邊要一起改 |
| `layout-diagram*.ts` | 位置格局示意圖：影像、資料與檔案、印這一頁的判斷（見下一節） |
| `fixtures.ts` | 測試用：填好的登記標示與契約的項目 |

條文在 `src/lib/lease-notice/premises-clause.ts`，三份公告共用。公告不同的三處寫在 `PremisesWording`，由各自的條文檔傳入。

## 缺漏

`premisesIssues` 把登記標示的缺漏（`missingPremisesItems`，必填集合只寫在 `premises-mark/missing.ts`）和契約自己的項目合成一份，順序照公告第二點：門牌（無門牌時是房屋稅籍編號）、基地坐落、建號、專有部分面積、主建物、附屬建物、共有部分、車位的有無與個數、他項權利、查封、租賃範圍、汽車與機車停車位的位置、車位使用時間。`PREMISES_ISSUE_ORDER` 是順序表，`premises-mark` 新增項目時必須在這裡排位置（`terms.test.ts` 會失敗）。面積超過兩位小數時也列入，附屬建物與共有部分只有這種情形才列（這兩項得不填）。

必填與連動：

| 項目 | 缺漏的名稱 | 什麼時候缺 |
|---|---|---|
| 門牌 | 門牌 | 沒選「無門牌」而 `propertyAddress` 是空的 |
| 建號 | 專有部分建號 | `propertyBuildingNo` 是空的 |
| 他項權利 | 有無設定他項權利；他項權利的種類 | 沒選；選「有」而沒寫種類（選「無」時留著的種類不擋） |
| 查封 | 有無查封登記 | 沒選 |
| 租賃範圍 | 租賃住宅全部或部分 | 沒選 |
| 選「部分」 | 租賃範圍：樓層、房間數或室號、面積；租賃住宅位置格局示意圖 | 對應的值沒填；沒有位置格局示意圖（見下） |
| 車位使用時間 | 車位使用時間；車位使用時間的說明 | 有車位而沒選；選「其他」而沒寫說明（沒有車位時留著的值不擋） |

權利範圍：兩個來源都沒有時不列缺漏，改用送簽前檢查的提醒（`notices`，`code` 是 `rights_scope_empty`，不擋送簽）。它由伺服器端算出、使用者不能改，沒有所有權部資料的物件沒有這個值，列為缺漏會讓契約永遠送不出去；業者改不了，所以只告訴他這一格是空的，條文照舊印空格。只有印這一格的契約才提醒（住宅租賃 v7、包租 v6、轉租 v5 起）（`send-check.ts` 的 `premisesNotices`，文字是 `RIGHTS_SCOPE_EMPTY_NOTICE_MESSAGE`）。提醒在草稿缺漏、送不出去時也照樣列出。

其他約定事項（`extra`，#1492）：有填文字時，送簽前檢查回一則提醒（`notices`，`code` 是 `extra_terms_prohibited_points`，`items` 逐項列出這一份公告不得記載或不得約定的事項），不擋送簽，也不用關鍵字判斷內容。住宅租賃 v7 用租賃公告的十項、包租 v6 用包租公告的七項、轉租 v5 用轉租公告的十項，更早的版本沒有（`lease-notice/prohibited-points.ts`）。

簽名框（#1492）：這三個版本線上簽署時，每個簽署席位在簽名頁至少要有一個簽名框。放好框之後改內容，簽名頁可能往前或往後移，框留在原來的頁碼。沒有時送簽前擋下（`signature_page_field_missing`），訊息寫明是誰、簽名頁是第幾頁。平台不自動搬框；簽名頁以外多放的框照舊允許；紙本不檢查（`send-check.ts` 的 `signaturePageBlock`）。

車位個數：選有車位時，汽車與機車兩種個數都要填，沒有的填 0，而且不得都是 0；少一種就列缺漏「車位個數」（`parkingSpaces`，規則在 `premises-mark/missing.ts`，物件頁用同一份），條文把沒填的那一種印空格，不印 0 個。

## 位置格局示意圖

出租一部分時，公告第二點（二）1 引用「租賃住宅位置格局示意圖」標註租賃範圍。做法（#1337 第二段，migration 0520）：

| 項目 | 做法 | 位置 |
|---|---|---|
| 資料 | 一份契約一張圖，資料列在 `org.contract_layout_diagrams`（組織隔離、建立後不得改寫）；編號放契約欄位最上層 `layoutDiagramId`，只有伺服器能寫，`PUT` 帶的值丟掉、存著的保留 | `layout-diagram.ts`、`db/migrations/0520_contract_layout_diagrams.sql` |
| 上傳與影像 | JPEG 或 PNG、10 MB 以內，檢查沿用刊登照片。只存重新編碼過的 JPEG：照拍攝方向轉正、長邊 2000 像素以內、白底，不留原檔與拍攝位置。排隊與像素上限和刊登照片共用 | `layout-diagram-image.ts`、`src/lib/image-render/shared.ts` |
| API | `/api/contracts/[id]/layout-diagram`：`POST` 上傳或換圖、`DELETE` 移除、`GET` 讀圖。寫入的權限同改草稿且只收草稿，讀的權限同讀契約；收住宅租賃契約，與包租 v6、轉租 v5 起的草稿 | `src/app/api/contracts/[id]/layout-diagram/route.ts` |
| 引用與刪除 | 還有契約（任何狀態）引用的圖，或前一手的紀錄裡的契約引用的圖（#1593，ADR-0122 決議 4），資料庫擋刪除；契約的欄位引用別的組織或不存在的圖，資料庫擋寫入。換圖、移除、刪草稿時，沒有別的契約引用才刪資料列，檔案在提交之後刪。引用由資料庫函式 `org.release_layout_diagram` 查，含這個組織看不到的 | `releaseLayoutDiagram` |
| 送簽前 | 選「部分」沒有圖時缺漏「租賃住宅位置格局示意圖」（`hasLayoutDiagram` 讀 `layoutDiagramId`） | `terms.ts` |
| 印製 | 住宅租賃 v7、包租 v6、轉租 v5 起，選「部分」而且有圖時，整份 PDF 最後加一頁：標題、一行門牌與租賃範圍、等比例縮放的圖。放最後，簽名頁與附件頁的頁碼不變。選「全部」與更早的版本不印 | `layout-diagram-page.ts`、`src/lib/pdf-layout-diagram.ts` |
| 讀圖 | 有沒有這一頁由契約欄位決定，算頁數與頁面地圖帶 `'measure'`，不讀檔。預覽、送簽、列印必須帶圖：讀不到檔案或 SHA-256 不符時停止（預覽與讀圖回 409 `layout_diagram_unreadable`，送簽回 409 且不呼叫簽署服務商），不印空白框 | `loadLayoutDiagramPrint` |
| 附件二也附同一張圖（#1492） | 包租 v6 起，附件二（同意轉租範圍確認書）的最後一頁也是這一頁，線上與紙本都附：官方備註「同意轉租範圍如為一部者，應檢附該部分位置示意圖」，而且附件二單獨交給次承租人。附件二的內容記下圖的編號，換了圖就是內容變了，出租人要重簽。單獨重送附件二時圖讀不到，回 409 `layout_diagram_unreadable`，不送出 | `src/lib/sublease-consent/`、`src/lib/case-documents/sublease-consent.ts` |
| 圖頁的門牌 | 標題下一行寫門牌與租賃範圍；沒有門牌（登記標示選了「無門牌」）時改寫「房屋稅籍編號」與編號，判斷和第二條相同（`doorplateOf`） | `layout-diagram-page.ts` |
| 提交結果不明 | 上傳或換圖時交易丟出例外，先查新圖的資料列在不在：確定不在才刪剛寫的檔，不確定（連查詢都失敗）就留著檔案，留孤兒檔比刪掉契約正在引用的圖安全 | `committedOutcome`（API 的 `route.ts`） |
| 刪草稿 | 鎖契約、讀圖的編號、刪草稿、釋放圖收成 `deleteDraftReleasingDiagram`，DELETE API 與並行測試共用 | `layout-diagram.ts` |
| 複製與續約 | 複製為新草稿沿用同一張圖；續約的 `layoutDiagramId` 取上一份的（圖跟著租賃範圍走） | `RENEWAL_KEY_SOURCE` |

條文照公告印那一句（`scopeLine` 已寫出「位置格局示意圖」的名稱），不改條文。出租全部時不出現，也不擋。送簽前檢查（唯讀）不讀檔，檔案壞掉到預覽或送簽才發現。

## 印製

條文（`lease-notice/premises-clause.ts`）已經接了字尾的欄位（樓層的「層」、室號的「室」、地號的「地號」、車位編號的「號」，汽車位也認「號車位」），使用者已經寫了字尾時去掉，不印兩次；樓層與其他欄位共用同一個做法（`bareOf`）。只填了字尾的欄位印空格。填寫後才出現的寫法（主建物層數隨列數、多筆附屬建物與共有部分用「；」相接、「地上（下）」印成選的那一個、沒有時印「無」）登記在 `lease-notice/deviations.ts` 的 `LEASE_NOTICE_FILLING_RULES`。

## 存草稿

面積（登記面積與租賃範圍的面積）最多兩位小數，超過回 400 並寫明是哪一項，不四捨五入（#1492）：條文印到小數第二位，存三位會印出和登記不同的數字。物件的登記標示寫入介面用同一個規則。住宅租賃 v6 以下的草稿存檔照舊，不限小數位（`anyDecimals`）。存檔擋不到的值有三種來源：v6 草稿升版、物件的舊登記標示、續約帶入上一份。新範本送簽前由 `premisesIssues` 逐項列出，寫明是哪一項、第幾列、怎麼改。

`PUT /api/contracts/[id]` 收 `fields.premisesTerms`、`fields.propertyBuildingNo`、`fields.premises`：形狀、選項與長度錯誤回 400（`premisesTermsInputError`、`buildingNoInputError`、`parsePremisesMark`）；`premises` 的 400 回應由 `premisesMarkInvalid` 組，和物件的寫入介面同一個函式。不收這些欄位的合約（包租 v5 以下、轉租 v4 以下）請求帶了也丟掉。值整理過再存：去掉 null 與空字串、前後空白；傳 null 是清除；整理後是空的就拿掉那個鍵，不存空物件。重新帶入（`premises/reload`）也用 `settlePremisesKey`，草稿原本存空物件、物件也沒有登記標示時內容不變。

## 複製與續約

- 複製為新草稿沿用來源契約的 `premises`、`premisesTerms`、`propertyBuildingNo`，不從物件重新帶入：修約時業者改過的內容留著；要物件最新的，按重新帶入（`contracts.lease-premises.route.test.ts`）。
- 續約（`RENEWAL_KEY_SOURCE`）：`premises` 與 `propertyBuildingNo` 取新草稿的（物件現在的）；`premisesTerms` 取上一份的，但有無他項權利、種類與查封每次重新確認，不帶入（`RENEWAL_RECONFIRM_PREMISES_TERMS_KEYS`）。

## 第二十點通知

沒有自己的欄位（主控的判斷 6.1 到 6.4）：郵寄用第二十三條的通訊地址；電子郵件信箱用契約上的出租人與承租人 Email；手機簡訊用雙方的聯絡電話。三項本來就是必填，選了簡訊或電子郵件不會多出缺漏。

包租與轉租的條文相同（包租第二十點、轉租第二十一點），差別是選手機簡訊或即時通訊軟體時契約印雙方的聯絡電話（`lease-family-agreed-clauses.ts`）。

## 還沒做（新簽約頁）

- 送簽前檢查的 `notices` 必須顯示：`rights_scope_empty` 顯示 `message`；`extra_terms_prohibited_points` 顯示 `message`，並逐項列出 `items`。目前草稿頁與文件頁都沒有顯示 `notices`。
- `signature_page_field_missing` 已經列在「送簽前還差」，連結帶到簽署區域編輯器。編輯器必須讓使用者看得出哪一頁是簽名頁。
- 存檔回 400 的面積、月租金與押金，畫面必須把說明顯示在那一格旁邊。
- 租賃範圍改選「全部」時，畫面必須清掉部分範圍的面積（`premisesTerms.partArea` 傳 null）。送簽前檢查不看這個舊值，但是存檔不分範圍都檢查格式：留著三位小數的舊面積再送出，存檔會回 400，而這一格已經不在畫面上。
- 送簽前檢查的說明一律在項目後面接「還沒填」。面積、月租金與押金的格式錯誤（例如「專有部分面積共計（最多兩位小數，請改成兩位以內）還沒填」）其實已經填了，句尾必須改成符合實情的寫法，例如「需要修改」。
- 範本升版 `POST /api/contracts/{id}/template-upgrade`（只有住宅租賃契約的草稿）：畫面必須放按鈕，按之前寫明兩件事：草稿上改過的登記標示會換成物件現在的那一份，內容改動後要重新交付契約全文。成功後逐條顯示 `removed_clauses` 的標題；`pay_day_cleared` 是 `true` 時，畫面必須說明每月繳款日已清空、必須重選。原因寫「原本的 5 日和系統預填值相同，無法確認是不是雙方約定的」，不寫「你沒有選過」：使用者自己選 5 日的草稿也會清空。再重讀草稿。回 409 時顯示 `error`。
