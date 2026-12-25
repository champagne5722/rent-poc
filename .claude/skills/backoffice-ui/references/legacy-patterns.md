# 舊寫法：已知還沒符合本 skill 的共用元件

這一頁記錄現況與目標規則的落差。條目可能已經過時，動手前先用 grep 確認現況仍是條目寫的樣子。

遇到下列元件時，照 SKILL.md 的「共用元件不符合規則時」一節處理，不照抄現況。元件改完後，刪掉對應的條目。

列表、詳情與建立的目標版型是 `page-types.md` 的「官方外觀的版型」（ADR-0119 決議 9）。還沒換的頁由 #1138 到 #1141 分批換。下列條目記它們現在的元件與換頁後要刪的東西；規則在 `page-types.md`。

## 目錄

- 版型元件
- 舊頁的外觀
- 怎麼維護這一頁

## 版型元件

### DetailPage

- 現況：已支援頂層頁籤（`tabs` prop，網址的 `tab` 參數記住頁籤，用頁籤時型別不接受 `aside` 與 `wide`）。頁籤能用 `defaultKey` 指定預設頁籤（#260）。合約詳情與案件詳情已用頁籤。其他詳情頁（物件、申請、審核項目）仍用 `children` 加 `aside` 加 `wide`，且沒有遷移。案件詳情只剩一個頁籤時（沒有帳務、點交的權限，也沒有結算與事件）改用 `children` 加 `aside={null}`。`nextStep` 已改成必填（K5，#278）。在非頁籤的寫法裡，`aside` 可放多張卡片，有 `wide` 區，`header.extra` 型別上可放 primary。
- 目標：換成官方外觀的詳情版型。換之前，`aside` 至多一張卡片，lint 規則 K4 仍擋下 `header.extra` 的 primary。
- 移除條件：用 `DetailPage` 的頁都換成官方外觀。
- 受影響的規則：K4、K5、K11。

### NextStep

- 現況：antd 詳情頁的主要動作放在 `NextStep` 的 `actions`。
- 目標：主要動作在頁首右端，至多一個（官方外觀的版型）。
- 移除條件：用 `NextStep` 的頁都換成官方外觀。
- 受影響的規則：K3、K4。

### WorkspaceFrame

- 現況：新框架（ReUI）的案件詳情、合約文件與附件、資產詳情與建約用 `src/components/workspace/WorkspaceFrame`：版型原本叫「工作區加屬性欄」：中間是置中窄欄（最寬 760px），右邊是屬性欄（寬 300px），動作在屬性欄上方；視窗小於 1024px 時屬性欄收進頁首的按鈕。檢查表 K34 到 K40 與 `WorkspaceFrame.test.ts` 守住它現在的結構。
- 目標：換成官方外觀的版型：一欄，沒有右欄，主要動作在頁首右端，屬性在「下一步」之下、頁籤之外；建立頁是整頁表單或對話框。
- 移除條件：用 `WorkspaceFrame` 的頁都換成官方外觀，K34 到 K40 一起刪掉。
- 受影響的規則：K34 到 K40。

### SettingsSection

- 現況：沒有 `description` 欄位，傳入時型別檢查失敗。詳情頁與表單頁仍有人拿它當一般卡片用。
- 目標：不用 `description` 寫常駐說明。詳情頁與表單頁用 `Card size="small"`。
- 移除條件：呼叫端不再傳 `description`，詳情頁與表單頁改用 Card。
- 受影響的規則：K2、R8。

## 舊頁的外觀

還沒刪的 antd 頁只修錯，修的時候維持它現在的樣子：

- 值取自 `src/lib/legacy-antd-theme.yaml`，寫成 antd token 或 `var(--...)`。這份檔隨舊頁一起刪除（ADR-0121）。
- 內容放在卡片或表格容器裡，不直接放在頁面背景上。卡片不巢狀，不寫 `boxShadow`。
- 頁首用 `PageHeader`，空狀態用 `EmptyState`，操作結果用 `message`，就地確認用 Popconfirm，要填原因用 `Modal.confirm`。長頁的錯誤訊息用 `FocusOnShow` 包住。
- 間距用 spacing 的名稱：卡片之間 `lg`，卡片內的小組 `md`，欄位之間 `sm`，按鈕之間 `xs`。
- 主模型與元件的紀錄在 `docs/ui/backoffice-framework.md` 與 `docs/ui/composite-components.md`。

## 怎麼維護這一頁

- 元件修好後，同一個提交刪掉對應條目。
- 這一頁沒有條目時，刪掉這個檔案，並刪掉 SKILL.md 中指向它的那一句。
- 不在這一頁新增規則。規則寫在其他 reference。
