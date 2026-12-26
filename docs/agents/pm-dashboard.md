# 進度表與儀表板的說明

這份文件說明專案進度的試算表與儀表板怎麼更新。

這個 repo 是公開的。成品的網址與識別碼不寫進來，只寫名稱與查到它的方法。

## 成品

- Sheets「rent-poc 專案管理」：代理更新的資料。
- 儀表板「rent-poc 專案進度」：使用者看的畫面。使用者只看儀表板，不改 Sheets。
- 兩個成品都是私人的 Artifact。用 artifact 清單依標題找，網址與識別碼從清單取得。
- 改資料的是代理。

## 資料的方向

進度只走一個方向：GitHub 的票，到 Sheets，再到儀表板。

- 判斷進度時讀票與地圖，不讀 Sheets 與儀表板。
- 儀表板每次開啟都直接讀 Sheets，所以只要更新 Sheets。
- 儀表板有兩個資料集，讀 Sheets 的「功能」與「規格」兩個分頁。

## Sheets 的分頁

| 分頁 | 欄位 | 儀表板讀嗎 |
| -- | -- | -- |
| 功能 | 編號、目標、功能、階段、狀態、備註、最後更新日 | 讀（A 至 G） |
| 規格 | 功能編號、規格名稱、GitHub 連結、子票已關、子票總數、規格的進度、旗標、查證依據 | 讀（只讀 A 至 G，不讀「查證依據」，因為內含 Linear 票號） |
| 定義 | 類別、名稱、定義 | 不讀 |

- 階段有兩個：Phase 1、Phase 2。
- 狀態有四個：Backlog（還沒有規格）、To do（規格已定或已拆票，還沒開始實作）、In progress（實作中）、Done（工作票全部完成並已併入 `dev`）。
- 規格的進度有五個：方向已定、規格中、已拆票、實作中、已完成。
- 功能的狀態由規格決定：
  - 全部已完成，是 Done。
  - 有任何一份實作中，或有的已完成、其餘還沒完成，是 In progress。
  - 全部在規格中或已拆票，是 To do。
  - 只有方向已定或沒有規格，是 Backlog。
  - 暫緩的功能固定是 Backlog，不依規格的進度算。

## 已停用的分頁

Sheets 的「在途」與「已結束」兩個分頁已停用。不讀也不寫。

進行中的工作與已結束的工作，記錄在票與地圖。判斷哪些工作還沒做完時，讀票的狀態與負責人。

## 更新步驟

產品功能的規格發佈、拆票完成或成果併入 `dev` 時更新。不手改數字。數字由指令從功能清單與 GitHub 的票算出，只把指令的輸出寫進試算表。

功能清單在 `docs/agents/feature-list.json`。它放人工維護的欄位：功能的編號、目標、名稱、階段、備註，與每個功能的規格票號。新增功能或規格時改這個檔，並用 PR 併入。

1. 執行指令：

   ```bash
   node scripts/progress-sheet.mjs
   ```

   指令輸出一份 payload（`kind` 是 `applyEdits`），含「功能」與「規格」兩個分頁的每一列。要看列的內容時，加 `--rows`。「最後更新日」預設是當天，用 `--date YYYY-MM-DD` 指定。

2. 用 Claude Docs 連接器的 `read` 取得試算表最近的 `revision`。
3. 把 payload 的 `base` 改成那個 `revision`。其他欄位不改。
4. 用連接器的 `update` 送出 payload。一次只送一個 `update`。被拒絕時，重讀取得新的 `revision`，再送一次。
5. 查 demo 的版本時間。指令輸出儀表板那一行完整的文字：

   ```bash
   node scripts/progress-sheet.mjs --demo-line
   ```

6. demo 換版本時，改儀表板頁面上那一行「示範站停在 … 的版本」。這一行是頁面裡的固定文字，不在 Sheets。先讀出那一行目前的時間，再用 `ArtifactData` 對儀表板的 `files/index.html` 做 `str_replace`，換成步驟 5 輸出的那一行。

指令的規則就是上面「Sheets 的分頁」寫的定義。規格的進度由票算出：

- 方向票是「方向已定」。方向票是標籤含 `wayfinder` 的票，或沒有子票、標籤沒有 `ready-for-agent`、標題不以 Spec 開頭的票。
- 規格票 CLOSED 而且子票全關，是「已完成」。
- 有子票，而且已關的子票數大於 0，是「實作中」。
- 有子票，而且都沒關，是「已拆票」。
- 其餘沒有子票的規格票，是「規格中」。
- 功能清單裡沒有 GitHub 票的規格（只在 Linear 結案），照清單寫的 `legacyProgress`。

Sheets 的寫入走 Claude Docs 連接器：

- `read` 取得分頁。
- `update` 送 `applyEdits`，`base` 用最近一次讀到的 `revision`。
- payload 只有 `kind`、`base`、`edits` 三個鍵。每個 edit 是 `writeCells`，日期是字串（`"2026-12-03"`），空格是 `null`。H 欄「查證依據」不寫。

## 寫入後的自我檢查

規則 1 與規則 2 已寫進指令。

1. 規則 1：「規格的進度」填「已完成」的條件是 GitHub 的規格票 CLOSED，而且子票全部已關。規格沒有 GitHub 票（只在 Linear 結案）時，連結留空，進度照功能清單的 `legacyProgress`。
2. 規則 2：一張 GitHub 規格票同時含 Linear 時期已做完的部分與還沒做的 GitHub 子票時，在功能清單拆成兩列。已做完的列不寫 `issue`，`legacyProgress` 填「已完成」。還沒做的列寫規格票號。

寫入後重讀兩個分頁，和 `--rows` 的輸出相同才算完成。
