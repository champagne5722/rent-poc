# Triage 標籤

這些 skill 以五個標準 triage 角色溝通。本檔案把這些角色對應到此 repo issue tracker 實際使用的標籤字串。

| mattpocock/skills 的標籤 | 我們 tracker 的標籤 | 意義                             |
| ------------------------ | ------------------- | -------------------------------- |
| `needs-triage`           | `needs-triage`      | 需要維護者評估此 issue           |
| `needs-info`             | `needs-info`        | 等待回報者提供更多資訊           |
| `ready-for-agent`        | `ready-for-agent`   | 規格完整，可交給 AFK agent 處理  |
| `ready-for-human`        | `ready-for-human`   | 需要人工實作                     |
| `wontfix`                | `wontfix`           | 不予處理                         |

當 skill 提到某個角色（例如「套用 AFK-ready 的 triage 標籤」），使用此表右欄對應的標籤字串。

若您實際使用的詞彙不同，直接修改右欄即可。

## GitHub 上的標籤

五個標籤都已建立在 `champagne5722/rent-poc`。`wontfix` 是 GitHub 預設就有的標籤。

從 Linear 搬來的 issue 另外帶這些標籤：

- `backlog`：原本的狀態是 Backlog。
- `Improvement`、`Feature`：Linear 原有的類型標籤。
- `wayfinder:map`、`wayfinder:research`、`wayfinder:prototype`、`wayfinder:grilling`、`wayfinder:task`：wayfinder 地圖與子票。

## 開工前對表的標籤

- `conflicts-decisions`：票上有句子和已定事項相反。由程式貼與拿掉，不要手動改；帶著它的票不得派工。做法見 `docs/decisions/README.md` 的「開工前對表」。

## 豁免標籤

- `small-fix`：PR 的標籤，豁免 CI 工作 `skill-flow-spec-audit` 的規格與決定查核（#1110）。小修正不必先寫規格。加上標籤後，下一次 push 或重新執行工作時生效。
