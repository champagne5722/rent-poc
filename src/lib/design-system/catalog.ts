// 設計系統展示站的清單（#1132）：應用組合與原型各一筆，總覽從這裡產生（showcase-view.ts）。

/**
 * 應用組合（#1132）：用官方外觀的元件與版型組成的完整示範頁。
 * 每一頁要符合的細節列在 docs/agents/ui.md 的「應用組合的自查表」。
 */
export interface Composition {
  id: string;
  label: string;
  summary: string;
  href: string;
  /** 這一頁示範哪一種畫面，總覽的篩選用。 */
  kind: '外框' | '列表' | '詳情' | '表單' | '編輯器' | '簽署人的頁';
}

export const COMPOSITIONS: readonly Composition[] = [
  { id: 'shell', label: '外框', kind: '外框', summary: '看側欄與頁首，側欄能展開與收合。內容怎麼排看「案件詳情」。', href: '/settings/design-system/compositions/shell' },
  { id: 'list', label: '資料列表', kind: '列表', summary: '合約與應收款項的表格，有搜尋、篩選、排序與分頁，也能勾選多筆。', href: '/settings/design-system/compositions/list' },
];

/** 原型：假資料的頁面，給使用者確認畫面與操作，確認後才串接（#1222）。 */
export const PROTOTYPES: readonly Composition[] = [
  { id: 'cases', label: '案件列表', kind: '列表', summary: '可以搜尋、篩選、排序與換頁的案件列表。內容是假資料。', href: '/settings/design-system/prototypes/cases' },
  { id: 'case-detail', label: '案件詳情', kind: '詳情', summary: '一件案件的狀態、下一步與到簽約還缺的文件。內容是假資料。', href: '/settings/design-system/prototypes/cases/case-1' },
  { id: 'case-owner-view', label: '屋主看包租案件', kind: '詳情', summary: '業者主辦的包租案件，屋主在送簽前後看到什麼，兩種做法並排。內容是假資料。', href: '/settings/design-system/prototypes/case-owner-view' },
  { id: 'asset-home', label: '資產主頁', kind: '詳情', summary: '一棟資產的待辦、每個單位、要知道的事與現金帳。內容是假資料。', href: '/settings/design-system/prototypes/asset-home' },
  { id: 'asset-sale', label: '賣掉這棟', kind: '詳情', summary: '從簽買賣合約、過戶到交接，每一步要辦的事與押金。內容是假資料。', href: '/settings/design-system/prototypes/asset-sale' },
  { id: 'asset-money', label: '現金帳', kind: '詳情', summary: '收過、付過的每一筆錢，收入扣掉支出怎麼算，記錯了怎麼改。內容是假資料。', href: '/settings/design-system/prototypes/asset-money' },
  { id: 'asset-entry', label: '記一筆', kind: '表單', summary: '記一筆收到或付出的錢，可以附單據。修正也用同一張表單。內容是假資料。', href: '/settings/design-system/prototypes/asset-entry' },
  { id: 'asset-docs', label: '文件', kind: '詳情', summary: '這間房子的合約、單據與其他文件，各和什麼有關。內容是假資料。', href: '/settings/design-system/prototypes/asset-docs' },
  { id: 'asset-matters', label: '正在辦的事', kind: '詳情', summary: '每一份合約、委託與買賣走到哪裡，哪一件在等屋主。內容是假資料。', href: '/settings/design-system/prototypes/asset-matters' },
  { id: 'property-new', label: '登錄物件', kind: '表單', summary: '依序填物件的基本資料與建號，沒填完不能送出。內容是假資料。', href: '/settings/design-system/prototypes/properties/new' },
  { id: 'case-new', label: '新增案件', kind: '表單', summary: '案件列表的「新增案件」對話框：選資產與業務，被擋下時寫出原因。內容是假資料。', href: '/settings/design-system/prototypes/cases/new' },
  { id: 'signature-editor', label: '簽名框編輯器', kind: '編輯器', summary: '在合約預覽上新增、拖曳、縮放與刪除簽名框。內容是假資料。', href: '/settings/design-system/prototypes/signature-editor' },
  { id: 'second-admin', label: '只有一位管理員的提醒', kind: '列表', summary: '成員頁與我的待辦提醒加第二位管理員，有四種組織狀況。內容是假資料。', href: '/settings/design-system/prototypes/second-admin' },
  { id: 'paper-confirm', label: '紙本簽署確認頁', kind: '簽署人的頁', summary: '簽署人用手機確認紙本合約是不是自己簽的，不用登入。內容是假資料。', href: '/settings/design-system/prototypes/paper-confirm' },
];
