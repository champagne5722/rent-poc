import type { ListRowData } from '@/components/reui/patterns/ListRow';

// 官方外框示範的資料形狀，與選單項目的圖示名稱。展示站的應用組合與原型傳這一份，page-shell.tsx 的 sidebarFromPreview 換成側欄要的形狀。

/** 選單項目的圖示。和後台側欄（AdminSidebar 的 MENU_ICONS）同一組，兩邊是否一致由 shell-data.test.ts 檢查。 */
export const MENU_ICON_NAMES: Record<string, 'ListTodo' | 'House' | 'MessagesSquare' | 'BriefcaseBusiness' | 'Inbox' | 'Bell' | 'ClipboardCheck'> = {
  workbench: 'ListTodo',
  properties: 'House',
  inquiries: 'MessagesSquare',
  cases: 'BriefcaseBusiness',
  requests: 'Inbox',
  notifications: 'Bell',
  desk: 'ClipboardCheck',
};

interface MenuEntry {
  key: string;
  label: string;
  /** 選單項目連到哪裡。沒有時連回首頁。 */
  href?: string;
}

interface Fact {
  label: string;
  value: string;
}

export interface ShellPreviewData {
  /** 給報讀器的說明。 */
  description: string;
  org: string;
  menu: { top: readonly MenuEntry[]; groups: readonly { title: string; items: readonly MenuEntry[] }[]; bottom: readonly MenuEntry[] };
  settingsLabel: string;
  /** 選中的選單項目。 */
  selected: string;
  /** 麵包屑：列表名稱與這一筆。 */
  list: string;
  record: string;
  action: { label: string; disabled: boolean };
  owner: string;
  status: NonNullable<ListRowData['status']>;
  section: { title: string; facts: readonly Fact[] };
  aside: { title: string; facts: readonly Fact[] };
  state?: 'loading' | 'error' | 'empty';
  stateText?: string;
  /** 側欄左下角的使用者。 */
  user?: { name: string; org: string };
}
