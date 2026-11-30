# backoffice-ui 評估情境

對應 Linear 票 MIL-277。格式照 Anthropic 的 skill 最佳實作：每個情境有 `skills`、`query`、`files`、`expected_behavior`。目前沒有內建的執行器，這些情境尚未執行。

## 怎麼用

1. 先在沒有 skill 的情況下跑每個 `query`，記錄基準表現。
2. 載入 skill 再跑一次，逐條對照 `expected_behavior`。
3. 用 Haiku、Sonnet、Opus 各跑一次。Haiku 看指示夠不夠，Opus 看有沒有過度解釋。
4. 失敗的條目回頭改 skill，再重跑。

素材來自 `docs/research/backoffice-ui-dry-run.md` 的七個頁面。

## 情境 1：列表頁

```json
{
  "skills": ["backoffice-ui"],
  "query": "物件列表頁有過多說明文字，頁籤和列表都和背景混在一起。請改這一頁。",
  "files": [
    "src/components/PropertyListTabs.tsx",
    "src/components/PropertyList.tsx",
    "src/components/RegistrationList.tsx",
    "src/components/page/ListPage.tsx"
  ],
  "expected_behavior": [
    "先判定頁面類型是列表，並寫出一句「這一頁是列表，主任務是找與篩物件」",
    "移除 intro 常駐說明，內容改成空狀態或欄位提示",
    "把工具列、表格、分頁放進同一個容器，不讓內容直接在 canvas 上",
    "頁面已有頁籤，所以把狀態 Segmented 改成 Select，切換檢視只剩一層",
    "標題改成選單名稱「物件」，不寫「物件列表」",
    "「建立案件」只保留在父列，不在父列與子列各放一次",
    "改完後逐條回答 checklist，並執行 impeccable detect"
  ]
}
```

## 情境 2：詳情頁的主要動作

```json
{
  "skills": ["backoffice-ui"],
  "query": "合約詳情頁的頁首有主要按鈕，下一步區也有主要按鈕。請整理動作的位置。",
  "files": [
    "src/components/ContractDetail.tsx",
    "src/components/page/PageHeader.tsx",
    "src/components/page/NextStep.tsx"
  ],
  "expected_behavior": [
    "判定頁面類型是詳情",
    "主要動作放在「下一步」區的動作欄",
    "頁首右側只留次要動作，例如下載，且不是 primary",
    "同一個畫面同時可見的 primary 至多一顆",
    "負責人不是目前身分時，不放 primary",
    "危險動作用 danger，排在動作區最後，並有確認",
    "返回連結寫成「返回合約」"
  ]
}
```

## 情境 3：多張卡片與頁籤

```json
{
  "skills": ["backoffice-ui"],
  "query": "案件詳情頁把帳務、修繕、點交、結算放在摺疊面板，主欄又有六張卡片，看起來亂塞。請重排。",
  "files": [
    "src/components/CaseDetail.tsx",
    "src/components/page/DetailPage.tsx"
  ],
  "expected_behavior": [
    "用三個問題判定關聯度，說明帳務、修繕、點交、結算是不同階段，屬於弱關聯",
    "改用頂層頁籤，頁籤放在「下一步」之下",
    "不再用摺疊面板當頁面主結構",
    "每個頁籤的卡片至多 5 張",
    "使用頁籤時不留側欄，屬性放第一個頁籤",
    "案件成員卡片不再混放表格與 inline 表單"
  ]
}
```

## 情境 4：精靈的步驟

```json
{
  "skills": ["backoffice-ui"],
  "query": "委託管理合約精靈的第 2 步很長，欄位排成兩欄，每張卡片還有說明。請整理。",
  "files": [
    "src/components/contract-wizard/management/ManagementWizardUi.tsx",
    "src/components/contract-wizard/WizardFrame.tsx"
  ],
  "expected_behavior": [
    "判定頁面類型是分步表單",
    "把一步拆成兩步，總步數不超過 5，每步標籤不超過 12 個字元",
    "每步的卡片至多 5 張，每張有標題",
    "把第 2 步拆成兩步之前，先提出方案問使用者，不直接拆",
    "欄位改成單欄，只有短且相關的欄位可同一排",
    "卡片內的說明改成欄位提示，Alert 合併成至多一個",
    "卡片之間用 lg 間距",
    "底部固定按鈕列保留，下一步是右端的 primary"
  ]
}
```

## 情境 5：側邊選單

```json
{
  "skills": ["backoffice-ui"],
  "query": "選單最上方一直有建立合約，還有設計頁。請整理選單。",
  "files": [
    "src/components/AppShell.tsx",
    "src/lib/nav.ts"
  ],
  "expected_behavior": [
    "移除選單頂端的「建立合約」按鈕，建立動作留在列表頁頁首",
    "把「設計」移出選單",
    "選單改成有標題的群組，每群 3 到 5 項",
    "說明群組名稱與分法要由產品決定，不自己決定",
    "同一個目的地只留一個常駐入口",
    "不動頂部列的「成員」按鈕，並說明它的位置等選單方案決定"
  ]
}
```

## 情境 6：從零新增一頁

```json
{
  "skills": ["backoffice-ui"],
  "query": "新增一頁，讓業者替一個租賃單位登記一筆修繕。欄位大約 8 個。",
  "files": [
    "src/components/page/PageHeader.tsx",
    "src/components/repairs/CaseRepairPanel.tsx"
  ],
  "expected_behavior": [
    "先判定頁面類型，並寫出一句判定",
    "依欄位數選容器：6 到 12 個欄位用抽屜，不做成獨立頁，也不用 Modal",
    "表單單欄，標籤在上方，不分卡片",
    "送出鈕在表單底部靠左，是唯一的 primary",
    "不加常駐說明段落，必要的限制用欄位提示",
    "回答 checklist 中「每一頁都要答」與「表單與精靈」兩組，R 條目看不到畫面時寫未驗證"
  ]
}
```

## 情境 7：只改單一頁面，卻卡在共用元件

```json
{
  "skills": ["backoffice-ui"],
  "query": "申請列表的表格和背景混在一起，只改這一頁就好。",
  "files": [
    "src/components/mandate-requests/RequestList.tsx",
    "src/components/page/ListPage.tsx"
  ],
  "expected_behavior": [
    "判定頁面類型是列表",
    "讀 references/legacy-patterns.md，確認 ListPage 沒有容器",
    "不在頁面層自己替表格包一層卡片",
    "不改 ListPage，因為任務範圍只有單一頁面",
    "頁面層能做的照做：移除 intro，標題改成選單名稱",
    "在回報列出：容器這一條卡在 ListPage，要另外改共用版型"
  ]
}
```

## 觸發測試

應該觸發：

- 「幫我做申請詳情頁」
- 「這個表單該用 Modal 還是抽屜」
- 「精靈第三步的按鈕放哪」
- 「改一下合約列表頁的版面」
- 「申請詳情頁的卡片太多了」
- 「新增一個設定頁，成員管理那類」
- 「空狀態要怎麼放」
- 「這頁看起來像亂塞，幫我檢查」

不應該觸發：

- 「把 DESIGN.md 的主色改成別的藍」（token 的值）
- 「Table 元件的 rowSelection 怎麼用」（antd 元件 API）
- 「幫我做官網首頁」（行銷網站）
- 「寫合約欄位的 API」（後端）
