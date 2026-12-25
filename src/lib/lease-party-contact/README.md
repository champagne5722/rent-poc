<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向票與公告的對照，句長規則不適用 -->
# `src/lib/lease-party-contact/`：當事人的地址與電話（租賃類契約共用）

票是 #1337（住宅租賃契約 v7，公告第二十三點當事人及其基本資料）。包租與轉租（#1317）重用這一層：`partyContactProfileOf` 決定哪些合約類型收。

## 資料

型別是 `LeasePartyContact`（`src/lib/types.ts`）。住宅租賃契約的出租人在 `fields.partyA`，承租人在 `fields.partyB`（本來就有，詢問擬約時帶入手機）。包租與轉租放在 `fields.terms.partyA`、`fields.terms.partyB`，#1317 把存取位置接上來，規則共用。

欄位名稱選 `partyA` 的理由：承租人本來就是 `partyB`，出租人用對稱的名字；包租與轉租的 `terms.partyA` 也是同一個名字、同一個型別，#1317 不必改名。

| 鍵 | 內容 |
|---|---|
| `kind` | `person` 或 `company`，沒有鍵視為個人。只換條文的標籤，不是契約的約定 |
| `registeredAddress` | 個人是戶籍地址，公司是營業登記地址 |
| `mailingAddress` | 通訊地址。公司也要印。「同戶籍地址」是畫面的輔助，後端只存實際地址，兩格都要有值 |
| `phone` | 聯絡電話 |

姓名（名稱）是 `landlordName`、`tenantName`；統一編號（身分證明文件編號）平台不蒐集：線上簽署不印這一格，紙本印空格，留給當事人自己填（`lease-notice/deviations.ts`）。

自動帶入：詢問擬約時的手機帶進 `partyB.phone`（既有）。出租人的地址與電話平台沒有來源（`control.parties` 只有 Email 與顯示名稱），由出租人或業者手填。

## 缺漏

`partyContactIssues`：承租人在前、出租人在後（公告第二十三點（一）承租人、（二）出租人），每人三項：戶籍地址（公司是營業登記地址）、通訊地址、聯絡電話。名稱是 `PARTY_CONTACT_LABELS`。附件三的修繕聯絡方式選「同本契約第二十三條出租人基本資料」時，出租人的電話本來就是必填：沒填列為缺漏，填了第二十三條印得出電話。

## 更換承租人

前一位承租人的聯絡資料（地址、電話、個人或公司）一起清掉，不留給新的承租人。四條路徑：

| 路徑 | 做法 |
|---|---|
| 複製給不同的承租人（`fieldsForCopy`） | 既有：`partyB` 清掉 |
| 複製時 Email 被案件更正過（`fieldsForCopy`） | 清掉（更正的新 Email 可能是另一個人） |
| 草稿讀取、存檔、送簽前帶入更正後的 Email（`withCorrectedTenantEmail`） | 清掉 |
| 草稿存檔時 Email 換成另一個、請求沒有同時改聯絡資料（`clearLesseeContactOnChange`） | 清掉；同時給了新的聯絡資料就用新的；大小寫與空白不同不算換人 |

出租人的聯絡資料不動。轉租合約的 `terms.partyB` 目前只有複製給不同承租人那一條路徑會清，其餘等 #1317。
