# 舊寫法：已知還沒符合本 skill 的共用元件

這一頁記錄現況與目標規則的落差。對照基準是 `dev` 的 commit `97fe4428`。

遇到下列元件時，照 SKILL.md 與其他 reference 的規則做，不照抄現況。元件改完後，刪掉對應的條目。

## 目錄

- 版型元件
- 設計文件
- 殼層與選單
- 精靈
- 怎麼維護這一頁

## 版型元件

### ListPage

- 現況：沒有容器。頁首、篩選列、表格直接放在 canvas 上（`src/components/page/ListPage.tsx`）。有 `intro` 欄位。
- 目標：篩選列、表格、分頁在同一張不加標題的卡片內。沒有 `intro`。
- 移除條件：`ListPage` 加了容器並刪掉 `intro`，全站呼叫端都不再傳 `intro`。
- 受影響的規則：K2、R2、R8。

### FilterBar

- 現況：永遠畫 Segmented 狀態切換，沒有「一頁一層切換」的限制。
- 目標：頁面已有頁籤時，狀態篩選用 Select。
- 移除條件：`FilterBar` 支援 Select 形式的狀態篩選，或版型能檢查切換層數。
- 受影響的規則：K12。

### DetailPage

- 現況：`nextStep` 是選填。`aside` 可放多張卡片。有 `wide` 區。沒有頂層頁籤的結構。`header.extra` 可放 primary。
- 目標：`nextStep` 必填。`aside` 至多一張卡片。用頁籤時不用側欄。`header.extra` 只放次要動作。
- 移除條件：`DetailPage` 的 props 改成符合目標，既有詳情頁遷移完。
- 受影響的規則：K4、K5、K10、K11。

### NextStep

- 現況：註解寫「頁首已有 primary 時這裡不放」，把主要動作的位置留給頁首或這裡。
- 目標：主要動作在這裡的動作欄。頁首不放 primary。
- 移除條件：註解與實作改成目標。
- 受影響的規則：K3、K4。

### SettingsSection

- 現況：有 `description`，詳情頁與表單頁也拿它當一般卡片用。
- 目標：不用 `description` 寫常駐說明。詳情頁與表單頁用 `Card size="small"`。
- 移除條件：呼叫端不再傳 `description`，詳情頁與表單頁改用 Card。
- 受影響的規則：K2、R8。

### PageHeader 與組合元件文件

- 現況：`PageHeader.tsx` 的註解與 `docs/ui/composite-components.md` 寫「列表頁寫 X 列表」「頂部列與頁首不寫同一個詞」。
- 目標：列表頁標題等於選單名稱，三處用同一個詞。
- 移除條件：註解與文件改成目標規則。
- 受影響的規則：K20、R4。

## 設計文件

- `DESIGN.md` 的 `Table.headerBg` 與 `colors.canvas` 同值。表格放在 canvas 上時，表頭與背景混在一起。表格放進容器後，這個值是否保留，由主控另票決定。
- `DESIGN.md` 的 Layout 一節寫「詳情頁用分頁（Tabs）分區」。目標是只有弱關聯內容才用頁籤。改 `DESIGN.md` 前先詢問使用者。
- `DESIGN.md` 的 Components 一節寫「需要打斷的確認用 `Modal.confirm`」。Ant Design 對不可撤銷操作主張 Popconfirm。尚無定案。
- 移除條件：`DESIGN.md` 改完。

## 殼層與選單

`src/components/AppShell.tsx` 與 `src/lib/nav.ts`：

- 選單頂端有「建立合約」按鈕。目標：拿掉，建立動作在列表頁頁首。
- 選單是平的，沒有群組。目標：有標題的群組，群組內容由產品決定。
- 選單含「設計」。目標：不進選單。
- 頂部列左側永遠顯示區域名稱，與列表頁標題同屏重複。目標：一級頁面不顯示。
- 頂部列右側有「成員」按鈕，是導覽目的地。目標：放側邊選單的設定區。這與 MIL-268 把成員管理移出選單的決定相反，改動前要使用者確認。
- 列表頁標題是「X 列表」，與選單名稱不同。目標：同一個詞。
- 移除條件：`AppShell`、`nav.ts` 與各頁標題改完。

## 精靈

- `WizardFrame` 的內容區卡片間距是 `md`。目標是 `lg`。
- 委託管理精靈第 2 步最多 9 張卡片，且用兩欄排欄位。目標：每步至多 6 張卡片，單欄。
- 移除條件：`WizardFrame` 與委託管理精靈改完。

## 怎麼維護這一頁

- 元件修好後，同一個提交刪掉對應條目。
- 這一頁沒有條目時，刪掉這個檔案，並刪掉 SKILL.md 中指向它的那一句。
- 不在這一頁新增規則。規則寫在其他 reference。
