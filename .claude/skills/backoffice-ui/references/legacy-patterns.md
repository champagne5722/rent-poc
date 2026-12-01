# 舊寫法：已知還沒符合本 skill 的共用元件

這一頁記錄現況與目標規則的落差。條目可能已經過時，動手前先用 grep 確認現況仍是條目寫的樣子。

遇到下列元件時，照 SKILL.md 的「共用元件不符合規則時」一節處理，不照抄現況。元件改完後，刪掉對應的條目。

## 目錄

- 版型元件
- 設計文件
- 精靈
- 怎麼維護這一頁

## 版型元件

### DetailPage

- 現況：已支援頂層頁籤（`tabs` prop，網址的 `tab` 參數記住頁籤，用頁籤時型別不接受 `aside` 與 `wide`）。頁籤能用 `defaultKey` 指定預設頁籤（#260）。合約詳情與案件詳情已用頁籤。其他詳情頁（物件、申請、審核項目）仍用 `children` 加 `aside` 加 `wide`，且沒有遷移。案件詳情只剩一個頁籤時（沒有帳務、點交的權限，也沒有結算與事件）改用 `children` 加 `aside={null}`。在非頁籤的寫法裡，`nextStep` 是選填，`aside` 可放多張卡片，有 `wide` 區，`header.extra` 型別上可放 primary。
- 目標：`nextStep` 必填。`aside` 至多一張卡片。`header.extra` 只放次要動作。
- 移除條件：其他詳情頁遷移完，`nextStep` 改必填，非頁籤的寫法補上 `aside` 至多一張卡片的限制。
- 受影響的規則：K4、K5、K11。

### NextStep

- 現況：註解與合約詳情已符合目標。其他詳情頁的頁首 `extra` 仍可能放 primary，沒有遷移。
- 目標：主要動作在「下一步」的動作欄。頁首不放 primary。
- 移除條件：其他詳情頁的主要動作搬進 `NextStep` 的 `actions`。
- 受影響的規則：K3、K4。

### SettingsSection

- 現況：有 `description`，詳情頁與表單頁也拿它當一般卡片用。
- 目標：不用 `description` 寫常駐說明。詳情頁與表單頁用 `Card size="small"`。
- 移除條件：呼叫端不再傳 `description`，詳情頁與表單頁改用 Card。
- 受影響的規則：K2、R8。

## 設計文件

- `DESIGN.md` 的 `Table.headerBg` 與 `colors.canvas` 同值。表格放在 canvas 上時，表頭與背景混在一起。表格放進容器後，這個值是否保留，由主控另票決定。
- 移除條件：`DESIGN.md` 改完。

## 精靈

- `WizardFrame` 的內容區卡片間距是 `md`。目標是 `lg`。
- 委託管理精靈第 2 步最多 9 張卡片，且用兩欄排欄位。目標：每步至多 5 張卡片，單欄。
- 移除條件：`WizardFrame` 與委託管理精靈改完。

## 怎麼維護這一頁

- 元件修好後，同一個提交刪掉對應條目。
- 這一頁沒有條目時，刪掉這個檔案，並刪掉 SKILL.md 中指向它的那一句。
- 不在這一頁新增規則。規則寫在其他 reference。
