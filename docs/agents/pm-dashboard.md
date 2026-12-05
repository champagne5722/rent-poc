# 進度表與儀表板的說明

這份文件說明「專案進度」這項證明怎麼更新。證明的登記在 `docs/agents/proof-registry.md`。

這個 repo 是公開的。成品的網址與識別碼不寫進來，只寫名稱與查到它的方法。

## 成品

- Sheets「rent-poc 專案管理」：主控更新的資料。
- 儀表板「rent-poc 專案進度」：使用者看的畫面。使用者只看儀表板，不改 Sheets。
- 兩個成品都是私人的 Artifact。用 artifact 清單依標題找，網址與識別碼從清單取得。
- 改資料的人是主控。

## 資料的方向

進度只走一個方向：GitHub 的票，到 Sheets，再到儀表板。

- 主控判斷進度時讀票與地圖，不讀 Sheets 與儀表板。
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

Sheets 的「在途」與「已結束」兩個分頁已停用。主控不讀也不寫。

進行中的工作與已結束的工作，記錄在票與地圖。主控判斷哪些工作還沒做完時，讀票的狀態與負責人。

## 更新步驟

更新時點有四個：規格發佈、拆票完成、成果併入 `dev`、主控交接。

1. 先查 GitHub 的事實。查子票數字時，把 `<規格編號>` 換成要查的規格票號：

   ```bash
   gh api graphql -f query='query($n:Int!){repository(owner:"champagne5722",name:"rent-poc"){issue(number:$n){subIssuesSummary{total completed}}}}' -F n=<規格編號>
   ```

2. 需要子票各自的狀態時：

   ```bash
   gh api repos/champagne5722/rent-poc/issues/<規格編號>/sub_issues --jq '[.[].state]|group_by(.)|map({(.[0]):length})|add'
   ```

3. 查規格是否拆票完成：

   ```bash
   gh issue view <規格編號> --json comments --jq '[.comments[]|select(.body|startswith("拆票完成"))]|length'
   ```

4. 查 demo 的版本時間：

   ```bash
   git fetch origin && git log -1 --format=%cI origin/demo
   ```

5. 在 Sheets 改「規格」分頁的子票數字與進度。再依「定義」分頁的規則改「功能」分頁的狀態，並把「最後更新日」改成當天。
6. demo 換版本時，改儀表板頁面上那一行「示範站停在 … 的版本」。這一行是頁面裡的固定文字，不在 Sheets。先讀出那一行目前的時間，再用 `ArtifactData` 對儀表板的 `files/index.html` 做 `str_replace`，換成步驟 4 查到的時間。

Sheets 的寫入走 Claude Docs 連接器：

- `read` 取得分頁。
- `update` 送 `applyEdits`，`base` 用最近一次讀到的 `revision`。
- 一次只送一個 `update`。被拒絕時，重讀取得新的 `revision`。
- 日期寫成 `{"date":"2026-12-03"}` 這種格式。

## 寫入後的自我檢查

寫入後必須檢查兩條規則。

1. 規則 1：「規格的進度」填「已完成」的條件是 GitHub 的規格票 CLOSED，而且子票全部已關。規格沒有 GitHub 票（只在 Linear 結案）時，連結留空，依據欄寫 Linear 編號。
2. 規則 2：一張 GitHub 規格票同時含 Linear 時期已做完的部分與還沒做的 GitHub 子票時，拆成兩列。已做完的列連結留空、進度填「已完成」。還沒做的列連結填規格票，子票數字照 GitHub。

檢查方法：

1. 用 `gh` 查「規格」分頁每一列「已完成」而且有 GitHub 連結的規格票，確認它是 CLOSED，而且子票全關。
2. 依「定義」分頁，確認每個功能的狀態。
