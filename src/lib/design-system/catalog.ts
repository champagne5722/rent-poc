// 設計系統展示站的清單（#1132）：後台用到的每一個基礎元件、組合元件與版型各一筆。
// 展示站的總覽與元件頁都從這裡產生；src/lib/ui-structure/showcase-catalog.guard.test.ts 拿它和實際檔案比對，
// 新增元件或版型而沒有登記時測試失敗。實際的範例（真的元件）在 src/components/reui/showcase/specimens.tsx。
// 守住每一筆的檢查用規格 #1128 第四節的 G 編號：白話名稱在 GUARD_PLAIN，只用在總覽的「自動檢查」區段。

export type CatalogLayer = 'ui' | 'patterns' | 'templates';
export type CatalogGroup = 'form' | 'layout' | 'navigation' | 'overlay' | 'feedback' | 'display' | 'pattern' | 'template';

export interface CatalogEntry {
  /** 網址代號：/settings/design-system/components/<id>。 */
  id: string;
  /** 元件名稱：程式裡的名稱。 */
  name: string;
  /** 中文名稱。 */
  label?: string;
  file: string;
  layer: CatalogLayer;
  group: CatalogGroup;
  /** 一句話講用途。 */
  summary: string;
  /** 什麼時候用。 */
  use?: readonly string[];
  /** 什麼時候不要用，改用什麼。 */
  avoid?: readonly string[];
  /** 鍵盤、名稱、點擊範圍的要求。 */
  a11y?: readonly string[];
  /** 守住它的檢查（G 編號）。 */
  guards: readonly string[];
  /** 版型的示範頁網址。 */
  demo?: string;
  /** 純程式檔（沒有畫面可看）：照樣登記，總覽不列出。 */
  hidden?: boolean;
}

/** 展示站比對的三個目錄。 */
export const CATALOG_DIRS = ['src/components/reui/ui', 'src/components/reui/patterns', 'src/components/reui/templates'] as const;

/** 每一項自動檢查（規格 #1128 第四節的 G 編號）在畫面上的白話名稱。G 編號只留在程式裡。 */
export const GUARD_PLAIN: Record<string, string> = {
  G1: '顏色與尺寸只能用主題裡的值',
  G2: '用到的顏色與尺寸都在主題裡',
  G3: '元件原樣使用，不改寫',
  G4: '只用基本元件組成',
  G5: '頁面只套用版型，不自己畫',
  G6: '每個頁面都指定版型',
  G7: '右欄只放查看與切換用的資料',
  G8: '能填寫的欄位只放在規定的位置',
  G9: '尺寸與字級和主題一致',
  G10: '只有內容區會捲動',
  G11: '符合無障礙要求',
  G13: '設計規範與主題的值一致',
  G14: '每頁至多一個主要按鈕，放在頁首',
  G15: '至少兩個頁面在用',
  G16: '在列表點一列直接進詳情',
  G17: '資訊頁內容的順序固定',
  G18: '「第 n／共 m」只在從列表打開時出現',
};

/** 什麼時候檢查：改程式時（原始碼檢查）或打開畫面後（渲染後量測）。 */
const ON_CODE = '每次修改時自動檢查';
const ON_SCREEN = '打開畫面後自動量測';
export const GUARD_WHEN: Record<string, string> = {
  G1: ON_CODE, G2: ON_CODE, G3: ON_CODE, G4: ON_CODE, G5: ON_CODE, G6: ON_CODE, G7: ON_CODE, G8: ON_SCREEN, G9: ON_SCREEN,
  G10: ON_SCREEN, G11: ON_SCREEN, G13: ON_CODE, G14: ON_SCREEN, G15: ON_CODE, G16: ON_SCREEN, G17: ON_SCREEN, G18: ON_SCREEN,
};

export const GROUP_LABEL: Record<CatalogGroup, string> = {
  form: '表單與輸入',
  layout: '版面與結構',
  navigation: '導覽',
  overlay: '浮層',
  feedback: '回饋與載入',
  display: '顯示',
  pattern: '組合元件',
  template: '版型',
};

const UI = 'src/components/reui/ui';
const BASE = ['G3', 'G11'] as const;

function ui(id: string, name: string, label: string, group: CatalogGroup, summary: string, more: Partial<CatalogEntry> = {}): CatalogEntry {
  return { id, name, label, file: `${UI}/${id}.tsx`, layer: 'ui', group, summary, guards: BASE, ...more };
}

export const CATALOG: readonly CatalogEntry[] = [
  // 表單與輸入
  ui('button', 'Button', '按鈕', 'form', '觸發一個動作，例如儲存、送出或取消。', {
    use: ['每個畫面至多一個主要按鈕，放在頁首右端。其他動作用外框或淡色按鈕。', '會讓資料消失或失效的動作用危險樣式，並先確認。'],
    avoid: ['換到另一頁用連結，不用按鈕。', '開與關的設定用開關，不用按鈕。'],
    a11y: ['只有圖示的按鈕必須有名稱，報讀器才讀得出它的用途。', '停用的按鈕仍要讓使用者知道為什麼不能按：原因寫在旁邊或表單的錯誤裡。'],
  }),
  ui('button-group', 'ButtonGroup', '按鈕組', 'form', '把同一件事的幾個按鈕排成一組。', { avoid: ['在幾個選項中選一個用切換按鈕組。'] }),
  ui('input', 'Input', '輸入框', 'form', '輸入一行文字、數字或日期。', {
    use: ['每個輸入框都要有標籤，寫在輸入框上方。'],
    a11y: ['有錯時標示這個欄位有錯，並把錯誤說明連到欄位，報讀器才讀得到。'],
  }),
  ui('input-group', 'InputGroup', '輸入框組', 'form', '輸入框前後加上單位、圖示或按鈕。'),
  ui('textarea', 'Textarea', '多行輸入框', 'form', '輸入多行文字，例如備註或退回原因。'),
  ui('label', 'Label', '欄位標籤', 'form', '輸入元件的名稱，點標籤會聚焦到元件。'),
  ui('field', 'Field', '欄位', 'form', '把標籤、輸入元件、提示與錯誤排成一個欄位。', { use: ['欄位旁的提示至多一句。'] }),
  ui('checkbox', 'Checkbox', '核取方塊', 'form', '可以複選的選項，或同意某件事。'),
  ui('radio-group', 'RadioGroup', '單選', 'form', '在少數幾個選項中選一個，選項全部攤開。', { avoid: ['選項超過五個時改用下拉選單。'] }),
  ui('switch', 'Switch', '開關', 'form', '立即生效的開與關。', { avoid: ['要按儲存才生效的選項用核取方塊。'] }),
  ui('native-select', 'NativeSelect', '下拉選單', 'form', '在很多選項中選一個，用瀏覽器原生的選單。'),
  ui('select', 'Select', '自訂下拉選單', 'form', '在很多選項中選一個，選單樣式和其他元件一致。'),
  ui('slider', 'Slider', '滑桿', 'form', '在一個範圍內拖曳選值。'),
  ui('toggle', 'Toggle', '切換按鈕', 'form', '可以按下與彈起的單一按鈕。'),
  ui('toggle-group', 'ToggleGroup', '切換按鈕組', 'form', '幾個切換按鈕排成一組，選一個或多個。'),
  // 版面與結構
  ui('card', 'Card', '卡片', 'layout', '有標題的白底面板，裝同一個主題的內容。', { avoid: ['卡片不放在卡片裡。'] }),
  ui('separator', 'Separator', '分隔線', 'layout', '在同一張卡片裡分開兩組內容。'),
  ui('scroll-area', 'ScrollArea', '捲動區域', 'layout', '內容超過高度時在區域內捲動。'),
  ui('aspect-ratio', 'AspectRatio', '固定長寬比', 'layout', '讓圖片或預覽維持固定的長寬比。'),
  ui('table', 'Table', '表格', 'layout', '多筆資料的欄位並排比較。'),
  ui('item', 'Item', '清單項目', 'layout', '清單裡的一筆：標題、次要文字與動作。列表版型的每一筆都是它。'),
  ui('sidebar', 'Sidebar', '側欄', 'layout', '左側的選單。整個系統共用一份，在外框裡。', { use: ['整個系統共用一份，由外框提供，頁面不自己做側欄。'] }),
  // 導覽
  ui('breadcrumb', 'Breadcrumb', '麵包屑', 'navigation', '寫出這一頁在哪一層，點上一層回去。'),
  ui('tabs', 'Tabs', '頁籤', 'navigation', '在同一頁切換並列的幾組內容。', { avoid: ['有先後順序的步驟不用頁籤。'] }),
  ui('pagination', 'Pagination', '分頁', 'navigation', '資料太多時分成幾頁。'),
  ui('navigation-menu', 'NavigationMenu', '導覽選單', 'navigation', '橫向的導覽連結，可展開下一層。'),
  ui('menubar', 'Menubar', '選單列', 'navigation', '橫向的選單列，每一項展開一組指令。'),
  ui('dropdown-menu', 'DropdownMenu', '下拉指令選單', 'navigation', '按一下按鈕展開一組指令。'),
  ui('context-menu', 'ContextMenu', '右鍵選單', 'navigation', '在一個區域按右鍵展開一組指令。'),
  // 疊層
  ui('dialog', 'Dialog', '對話框', 'overlay', '需要使用者專心處理的一小段工作。', { avoid: ['看詳情不開對話框，直接進詳情頁。'] }),
  ui('alert-dialog', 'AlertDialog', '確認視窗', 'overlay', '不能復原的動作送出前再確認一次。', { use: ['確認鍵寫出動作的名稱，例如「退回」，不寫「確定」。'] }),
  ui('sheet', 'Sheet', '抽屜', 'overlay', '從畫面側邊滑出的面板。資訊頁在窄視窗時用它放右欄。'),
  ui('popover', 'Popover', '浮出面板', 'overlay', '按一下後在旁邊浮出的小面板。'),
  ui('tooltip', 'Tooltip', '提示', 'overlay', '滑鼠移到或鍵盤聚焦時出現的補充說明。', { avoid: ['使用者必須知道的事不放在提示裡。'] }),
  ui('hover-card', 'HoverCard', '懸停卡片', 'overlay', '滑鼠停在連結上時，預覽對象的摘要。'),
  // 回饋與載入
  ui('alert', 'Alert', '警示', 'feedback', '影響整頁動作的限制或錯誤，一頁至多一個。'),
  ui('progress', 'Progress', '進度條', 'feedback', '顯示完成的比例。'),
  ui('skeleton', 'Skeleton', '骨架畫面', 'feedback', '載入中的佔位，外形和載入後相同，畫面不跳動。'),
  ui('spinner', 'Spinner', '載入圖示', 'feedback', '短暫的等待，例如按下送出後。'),
  ui('empty', 'Empty', '空狀態', 'feedback', '沒有資料、沒有權限或找不到時，寫原因與接下來會發生什麼。'),
  ui('badge', 'Badge', '標籤', 'feedback', '狀態或分類的短字。', { use: ['狀態一律用組合元件「狀態標籤」，色調只有五種。'] }),
  // 顯示
  ui('avatar', 'Avatar', '頭像', 'display', '代表一個人或組織的圖或字。'),
  ui('accordion', 'Accordion', '摺疊面板', 'display', '把長內容分成幾段，一次展開一段。', { avoid: ['頁面的主結構不用摺疊。'] }),
  ui('collapsible', 'Collapsible', '收合區塊', 'display', '展開或收起一段次要內容。'),
  ui('kbd', 'Kbd', '鍵盤按鍵', 'display', '寫出鍵盤上的按鍵。'),
  ui('icon-placeholder', 'IconPlaceholder', '圖示', 'display', '元件裡放圖示的位置。頁面不直接用它，要放圖示時用元件提供的圖示欄位。'),
  // 組合元件
  {
    id: 'filter-bar',
    name: 'FilterBar',
    label: '篩選列',
    file: 'src/components/reui/patterns/FilterBar.tsx',
    layer: 'patterns',
    group: 'pattern',
    summary: '列表頁首下面的一列，放檢視分頁與篩選條件。列表裡只有這一列能放可以填寫的欄位。',
    guards: ['G1', 'G2', 'G4', 'G8', 'G15'],
  },
  {
    id: 'row-group',
    name: 'RowGroup',
    label: '列表項目群組',
    file: 'src/components/reui/patterns/RowGroup.tsx',
    layer: 'patterns',
    group: 'pattern',
    summary: '列表的清單，每一份清單都有名稱，報讀器讀得出來。裡面放「列表項目」。',
    guards: ['G1', 'G2', 'G4', 'G15'],
  },
  {
    id: 'list-row',
    name: 'ListRow',
    label: '列表項目',
    file: 'src/components/reui/patterns/ListRow.tsx',
    layer: 'patterns',
    group: 'pattern',
    summary: '整列連到詳情：標題、次要文字、狀態標籤與最右邊的短欄位。狀態標籤也能單獨使用，色調只有五種。',
    guards: ['G1', 'G2', 'G4', 'G9', 'G15', 'G16'],
  },
  // 版型
  {
    id: 'single-template',
    name: 'SingleTemplate',
    label: '單欄',
    file: 'src/components/reui/templates/SingleTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '置中的一欄，由上而下是幾個區段。用在總覽與設定。',
    guards: ['G1', 'G2', 'G4', 'G6', 'G8', 'G9', 'G14'],
    demo: '/settings/design-system/templates/single',
  },
  {
    id: 'list-template',
    name: 'ListTemplate',
    label: '列表',
    file: 'src/components/reui/templates/ListTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '頁首、篩選列與一個捲動的列表。用在列表、收件與我的待辦。資料多、要比較欄位時用資料表。',
    guards: ['G1', 'G2', 'G4', 'G6', 'G8', 'G9', 'G14', 'G16'],
    demo: '/settings/design-system/templates/list',
  },
  {
    id: 'info-template',
    name: 'InfoTemplate',
    label: '資訊頁',
    file: 'src/components/reui/templates/InfoTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '置中的內容欄加右欄。用在詳情與引導式建立。右欄只放唯讀與導覽資料。',
    guards: ['G1', 'G2', 'G4', 'G6', 'G7', 'G8', 'G9', 'G14', 'G17', 'G18'],
    demo: '/settings/design-system/templates/info',
  },
  {
    id: 'list-table',
    name: 'ListTable',
    label: '資料表',
    file: 'src/components/reui/templates/ListTable.tsx',
    layer: 'templates',
    group: 'template',
    summary: '列表版型裡的表格：搜尋、篩選、排序、分頁，另有可勾選多筆的樣子。',
    guards: ['G1', 'G2', 'G4', 'G8', 'G9', 'G16', 'G18'],
  },
  {
    id: 'list-table-rules',
    name: 'list-table',
    label: '資料表的規則',
    file: 'src/components/reui/templates/list-table.ts',
    layer: 'templates',
    group: 'template',
    summary: '搜尋、篩選、排序、分頁與選取的規則。',
    guards: ['G1', 'G2', 'G4'],
    hidden: true,
  },
  {
    id: 'use-list-order',
    name: 'use-list-order',
    label: '列表的順序',
    file: 'src/components/reui/templates/use-list-order.ts',
    layer: 'templates',
    group: 'template',
    summary: '記下列表的順序，打開一筆之後能看上一筆與下一筆。',
    guards: ['G4', 'G18'],
    hidden: true,
  },
  {
    id: 'dashboard-list-template',
    name: 'DashboardListTemplate',
    label: '資料列表（官方範例版）',
    file: 'src/components/reui/templates/DashboardListTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '應用組合的資料列表在 ReUI 尺寸下的樣子：外框照 shadcn/ui 的 Dashboard 範例，標題、工具列、表格與分頁照 Tasks 範例。',
    guards: ['G1', 'G2', 'G4', 'G9', 'G14', 'G18'],
    hidden: true,
  },
  {
    id: 'dashboard-detail-template',
    name: 'DashboardDetailTemplate',
    label: '詳情（官方範例版）',
    file: 'src/components/reui/templates/DashboardDetailTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '詳情頁的樣子：頁首、下一步、屬性、頁籤與分區。內容以資料與區塊傳入，換一頁詳情只換資料。',
    guards: ['G1', 'G2', 'G4'],
    hidden: true,
  },
  {
    id: 'detail-sections',
    name: 'detail-sections',
    label: '詳情的分區規則',
    file: 'src/components/reui/templates/detail-sections.ts',
    layer: 'templates',
    group: 'template',
    summary: '表格區塊沒有資料列時，整個分區不畫。',
    guards: ['G1', 'G2'],
    hidden: true,
  },
  {
    id: 'dashboard-form-template',
    name: 'DashboardFormTemplate',
    label: '表單頁（官方範例版）',
    file: 'src/components/reui/templates/DashboardFormTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '整頁的表單：頁首、欄位、送出失敗的原因、按鈕列，有未送出的內容時離開先確認。欄位以定義傳入，換一頁表單只換定義。',
    guards: ['G1', 'G2', 'G4', 'G6'],
    hidden: true,
  },
  {
    id: 'form-dialog-template',
    name: 'FormDialogTemplate',
    label: '表單對話框（官方範例版）',
    file: 'src/components/reui/templates/FormDialogTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '對話框裡的表單：欄位、補充說明、擋下的原因與去處、按鈕列。和整頁表單共用同一份欄位。',
    guards: ['G1', 'G2', 'G4'],
    hidden: true,
  },
  {
    id: 'form-fields',
    name: 'FormFields',
    label: '表單的欄位',
    file: 'src/components/reui/templates/FormFields.tsx',
    layer: 'templates',
    group: 'template',
    summary: '依欄位定義畫出一組組欄位：標籤、控制項、提示與錯誤，錯誤關聯到欄位。整頁與對話框的表單共用。',
    guards: ['G1', 'G2', 'G4'],
    hidden: true,
  },
  {
    id: 'form-fields-rules',
    name: 'form-fields',
    label: '表單欄位的規則',
    file: 'src/components/reui/templates/form-fields.ts',
    layer: 'templates',
    group: 'template',
    summary: '欄位定義的型別，以及檢查、成對欄位、下層欄位清空與有沒有未送出內容的規則。',
    guards: ['G1', 'G2', 'G4'],
    hidden: true,
  },
  {
    id: 'prototype-template',
    name: 'PrototypeTemplate',
    label: '原型',
    file: 'src/components/reui/templates/PrototypeTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '假資料的頁面，最上面固定標示這是原型，可以切換沒有資料、載入失敗等狀況。',
    guards: ['G1', 'G2', 'G4', 'G6'],
    hidden: true,
  },
  {
    id: 'dashboard-shell-template',
    name: 'DashboardShellTemplate',
    label: '外框（官方範例版）',
    file: 'src/components/reui/templates/DashboardShellTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '應用組合的外框在 ReUI 尺寸下的樣子：整頁就是 shadcn/ui 的 Dashboard 範例外框，加上一件案件的內容與右欄。',
    guards: ['G1', 'G2', 'G4', 'G18'],
    hidden: true,
  },
  {
    id: 'mode-switch',
    name: 'ModeSwitch',
    label: '樣子切換',
    file: 'src/components/reui/templates/ModeSwitch.tsx',
    layer: 'templates',
    group: 'template',
    summary: '在頁首切換同一頁的幾種樣子，只在展示站出現。',
    guards: ['G1', 'G2', 'G4'],
  },
  {
    id: 'shell-template',
    name: 'ShellTemplate',
    label: '外框示範',
    file: 'src/components/reui/templates/ShellTemplate.tsx',
    layer: 'templates',
    group: 'template',
    summary: '把側欄、頁首、內容區與右欄畫在同一頁，只在應用組合的外框頁出現。',
    guards: ['G1', 'G2', 'G4', 'G6', 'G9', 'G14'],
  },
  {
    id: 'page-frame',
    name: 'PageFrame',
    label: '頁面外框',
    file: 'src/components/reui/templates/PageFrame.tsx',
    layer: 'templates',
    group: 'template',
    summary: '三種版型共用的外框：頁首列、捲動區域，資訊頁另有右欄。',
    guards: ['G1', 'G2', 'G9', 'G10', 'G14'],
  },
  {
    id: 'list-skeleton',
    name: 'ListSkeleton',
    label: '列表載入中',
    file: 'src/components/reui/templates/ListSkeleton.tsx',
    layer: 'templates',
    group: 'template',
    summary: '列表版型載入中的畫面，外形和載入後相同。',
    guards: ['G1', 'G2', 'G4'],
  },
  {
    id: 'info-skeleton',
    name: 'InfoSkeleton',
    label: '資訊頁載入中',
    file: 'src/components/reui/templates/InfoSkeleton.tsx',
    layer: 'templates',
    group: 'template',
    summary: '資訊頁版型載入中的畫面，外形和載入後相同。',
    guards: ['G1', 'G2', 'G4'],
  },
  {
    id: 'info-layout',
    name: 'info-layout',
    label: '資訊頁內容欄',
    file: 'src/components/reui/templates/info-layout.ts',
    layer: 'templates',
    group: 'template',
    summary: '資訊頁與它的載入畫面共用的內容欄寬度與間距。',
    guards: ['G1', 'G2'],
  },
  {
    id: 'theme-switch',
    name: 'ThemeSwitch',
    label: '尺寸切換',
    file: 'src/components/reui/templates/ThemeSwitch.tsx',
    layer: 'templates',
    group: 'template',
    summary: '展示站頁首的「Linear 尺寸／ReUI 預設」切換，只在展示站各頁出現。',
    guards: ['G1', 'G2'],
  },
  {
    id: 'theme',
    name: 'theme',
    label: '尺寸主題名稱',
    file: 'src/components/reui/templates/theme.ts',
    layer: 'templates',
    group: 'template',
    summary: '尺寸切換用的主題名稱與網址寫法，展示站頁面與版型共用。',
    guards: ['G1', 'G2'],
    hidden: true,
  },
];

/**
 * 應用組合（#1132）：用設計變數、基礎元件、組合元件與版型組成的完整示範頁。不是第五層，所以沒有自己的檔案目錄，也不參加檔案比對。
 * 每一頁要符合的細節列在 docs/agents/ui.md 的「應用組合的自查表」。
 */
export interface Composition {
  id: string;
  label: string;
  summary: string;
  href: string;
}

export const COMPOSITIONS: readonly Composition[] = [
  { id: 'shell', label: '外框', summary: '側欄、頁首、內容區與右欄放在一起的樣子，側欄有展開與收合兩種。', href: '/settings/design-system/compositions/shell' },
  { id: 'list', label: '資料列表', summary: '合約與應收款項的表格，有搜尋、篩選、排序與分頁，也能勾選多筆。', href: '/settings/design-system/compositions/list' },
];

/** 原型：假資料的頁面，給使用者確認畫面與操作，確認後才串接（#1222）。 */
export const PROTOTYPES: readonly Composition[] = [
  { id: 'cases', label: '案件列表', summary: '可以搜尋、篩選、排序與換頁的案件列表。內容是假資料。', href: '/settings/design-system/prototypes/cases' },
  { id: 'case-detail', label: '案件詳情', summary: '一件案件的狀態、下一步與到簽約還缺的文件。內容是假資料。', href: '/settings/design-system/prototypes/cases/case-1' },
  { id: 'case-owner-view', label: '屋主看包租案件', summary: '業者主辦的包租案件，合約送簽之前與之後，屋主看到什麼：兩種做法擺在同一件案件上比。內容是假資料。', href: '/settings/design-system/prototypes/case-owner-view' },
  { id: 'property-new', label: '登錄物件', summary: '依序填物件的基本資料與建號，沒填完不能送出。內容是假資料。', href: '/settings/design-system/prototypes/properties/new' },
  { id: 'case-new', label: '新增案件', summary: '案件列表的「新增案件」對話框：選資產與業務，被擋下時寫出原因。內容是假資料。', href: '/settings/design-system/prototypes/cases/new' },
  { id: 'signature-editor', label: '簽名框編輯器', summary: '在合約預覽上新增、拖曳、縮放與刪除簽名框，也看得到唯讀與只看預覽的樣子。合約與簽署人是假資料。', href: '/settings/design-system/prototypes/signature-editor' },
  { id: 'paper-confirm', label: '紙本簽署確認頁', summary: '簽署人從信件或簡訊的連結進來，用手機確認紙本合約是不是自己簽的，不用登入。八種狀況可以切換，內容是假資料。', href: '/settings/design-system/prototypes/paper-confirm' },
];

/** 展示站清單與實際檔案的差異。純函式，測試用假資料驗它抓得到。 */
export function catalogDiff(files: readonly string[], catalog: readonly Pick<CatalogEntry, 'file'>[]) {
  const listed = catalog.map((e) => e.file);
  return { missing: files.filter((f) => !listed.includes(f)), stale: listed.filter((f) => !files.includes(f)) };
}

export const catalogEntry = (id: string) => CATALOG.find((e) => e.id === id);
