<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向票與公告的對照，句長規則不適用 -->
# `src/lib/lease-premises/`：租賃標的（租賃類契約共用）

票是 #1337（住宅租賃契約 v7，公告第二點租賃標的）。包租與轉租（#1317）重用這一層，不另做一套：做法和 `src/lib/lease-payment-terms/` 相同，`premisesProfileOf` 決定哪些合約類型收。

## 資料放哪裡

| 資料 | 合約欄位 | 來源 |
|---|---|---|
| 登記標示：基地坐落、專有部分面積、主建物、附屬建物、共有部分、車位的有無與位置、無門牌時的房屋稅籍編號 | `premises`（型別 `PremisesMark`，`src/lib/premises-mark/`） | 建立草稿時從物件帶入，之後與物件脫鉤，草稿上得修改；重新帶入是 `POST /api/contracts/[id]/premises/reload` |
| 門牌 | `propertyAddress` | 物件的地址快照 |
| 專有部分建號 | `propertyBuildingNo` | 建立草稿時從物件的建號資料帶入（`anchorKeyText`，例如 `01234-000`）；舊物件沒有建號資料時沒有這個鍵，草稿上得手填 |
| 專有部分權利範圍 | `rightsScope` | 伺服器端建立草稿時從最新核對的所有權部算出，不讓人改 |
| 租賃範圍、車位使用時間、其他、有無他項權利與種類、有無查封登記 | `premisesTerms`（型別 `LeasePremisesTerms`） | 每份契約自己填，物件沒有 |

`premises` 是空物件與沒有這個鍵視為同一件事：存檔與重新帶入用 `settlePremisesKey`（`src/lib/premises-mark/contract-draft.ts`），兩種寫法互換不算內容改動，審閱期的交付日不會被清空。條文都印公告的空白表單。

## 檔案

| 檔案 | 內容 |
|---|---|
| `terms.ts` | 標籤（也是缺漏的 `field`）、選項、字數上限、`premisesIssues`（送簽前的缺漏）、`premisesTermsInputError`（存草稿的形狀檢查）、`buildingNoInputError`、整理存檔的值 |
| `fixtures.ts` | 測試用：填好的登記標示與契約的項目 |

條文在 `src/lib/lease-notice/premises-clause.ts`（各份公告的文字不同，各自寫）。

## 缺漏

`premisesIssues` 把登記標示的缺漏（`missingPremisesItems`，必填集合只寫在 `premises-mark/missing.ts`）和契約自己的項目合成一份，順序照公告第二點：門牌（無門牌時是房屋稅籍編號）、基地坐落、建號、面積與主建物、車位的有無與個數、他項權利、查封、租賃範圍、汽車與機車停車位的位置、車位使用時間。`PREMISES_ISSUE_ORDER` 是順序表，`premises-mark` 新增項目時必須在這裡排位置（`terms.test.ts` 會失敗）。

必填與連動：

| 項目 | 缺漏的名稱 | 什麼時候缺 |
|---|---|---|
| 門牌 | 門牌 | 沒選「無門牌」而 `propertyAddress` 是空的 |
| 建號 | 專有部分建號 | `propertyBuildingNo` 是空的 |
| 他項權利 | 有無設定他項權利；他項權利的種類 | 沒選；選「有」而沒寫種類（選「無」時留著的種類不擋） |
| 查封 | 有無查封登記 | 沒選 |
| 租賃範圍 | 租賃住宅全部或部分 | 沒選 |
| 選「部分」 | 租賃範圍：樓層、房間數或室號、面積；租賃住宅位置格局示意圖 | 對應的值沒填；位置格局示意圖目前一律缺（見下） |
| 車位使用時間 | 車位使用時間；車位使用時間的說明 | 有車位而沒選；選「其他」而沒寫說明（沒有車位時留著的值不擋） |

權利範圍：沒有時不列缺漏，改用送簽前檢查的提醒（`notices`，`code` 是 `rights_scope_empty`，不擋送簽）。它由伺服器端算出、使用者不能改，沒有所有權部資料的物件沒有這個值，列為缺漏會讓契約永遠送不出去；業者改不了，所以只告訴他這一格是空的，條文照舊印空格。只有範本 v7 起印這一格的住宅租賃契約才提醒（`send-check.ts` 的 `premisesNotices`，文字是 `RIGHTS_SCOPE_EMPTY_NOTICE_MESSAGE`）。提醒在草稿缺漏、送不出去時也照樣列出。

車位個數：選有車位時，汽車與機車兩種個數都要填，沒有的填 0，而且不得都是 0；少一種就列缺漏「車位個數」（`parkingSpaces`，規則在 `premises-mark/missing.ts`，物件頁用同一份），條文把沒填的那一種印空格，不印 0 個。

## 下一段要接的位置：位置格局示意圖

出租一部分時，公告第二點（二）1 引用「租賃住宅位置格局示意圖」標註租賃範圍。上傳與印製要新表，在下一段做。這一段：

- `terms.ts` 的 `hasLayoutDiagram` 一律回 `false`，所以選「部分」時缺漏一定有「租賃住宅位置格局示意圖」，送不出去。下一段把它改成讀上傳的檔案。
- 條文照公告印那一句，不印圖。下一段在 `lease-notice/premises-clause.ts` 的 `premisesClause` 之後，把圖接到契約書附件，並在 `scopeLine` 指向它。
- 出租全部時不出現，也不擋。

## 印製

條文（`lease-notice/premises-clause.ts`）已經接了字尾的欄位（室號的「室」、地號的「地號」、車位編號的「號」），使用者已經寫了字尾時去掉，不印兩次，做法同樓層。填寫後才出現的寫法（主建物層數隨列數、多筆附屬建物與共有部分用「；」相接、「地上（下）」印成選的那一個、沒有時印「無」）登記在 `lease-notice/deviations.ts` 的 `LEASE_NOTICE_FILLING_RULES`。

## 存草稿

`PUT /api/contracts/[id]` 收 `fields.premisesTerms`、`fields.propertyBuildingNo`、`fields.premises`：形狀、選項與長度錯誤回 400（`premisesTermsInputError`、`buildingNoInputError`、`parsePremisesMark`）；`premises` 的 400 回應由 `premisesMarkInvalid` 組，和物件的寫入介面同一個函式。不收這些欄位的合約類型（包租、轉租，等 #1317）請求帶了也丟掉（含最上層的 `partyB`）。值整理過再存：去掉 null 與空字串、前後空白；傳 null 是清除；整理後是空的就拿掉那個鍵，不存空物件。重新帶入（`premises/reload`）也用 `settlePremisesKey`，草稿原本存空物件、物件也沒有登記標示時內容不變。

## 複製與續約

- 複製為新草稿沿用來源契約的 `premises`、`premisesTerms`、`propertyBuildingNo`，不從物件重新帶入：修約時業者改過的內容留著；要物件最新的，按重新帶入（`contracts.lease-premises.route.test.ts`）。
- 續約（`RENEWAL_KEY_SOURCE`）：`premises` 與 `propertyBuildingNo` 取新草稿的（物件現在的）；`premisesTerms` 取上一份的，但有無他項權利、種類與查封每次重新確認，不帶入（`RENEWAL_RECONFIRM_PREMISES_TERMS_KEYS`）。

## 第二十點通知

沒有自己的欄位（主控的判斷 6.1 到 6.4）：郵寄用第二十三條的通訊地址；電子郵件信箱用契約上的出租人與承租人 Email；手機簡訊用雙方的聯絡電話。三項本來就是必填，選了簡訊或電子郵件不會多出缺漏。

## #1317 怎麼接

1. `premisesProfileOf` 加上 `master_lease` 與 `sublease`（包租的租賃標的在公告第一點）。存草稿的檢查就一起生效。
2. 各自的條文改讀 `premises`、`premisesTerms` 與建號；包租與轉租的 `terms.titleNote`、`terms.scope` 由新範本版本改讀這一層。
3. 送簽前的缺漏呼叫 `premisesIssues`。
