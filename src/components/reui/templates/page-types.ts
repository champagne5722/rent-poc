// 設計系統 v2 的六種頁面類型。每個後台頁面先選一種，再用那一種的頁面範本組合。
// 名稱與「主要工作」來自設計系統草案的頁面類型一節（2026-12-20）。template 是已經做好的範本檔，還沒做的是 null。
// 設計系統設定頁列出這份清單；之後「每頁都宣告頁面類型」的守門測試也以它為準。

export interface PageType {
  id: 'overview' | 'module-list' | 'inbox' | 'detail' | 'guided-create' | 'settings';
  name: string;
  /** 這一頁的主要工作：用它判斷一頁屬於哪一種。 */
  purpose: string;
  /** src/components/reui/templates/ 裡的範本檔。 */
  template: string | null;
}

export const PAGE_TYPES: readonly PageType[] = [
  { id: 'overview', name: '總覽', purpose: '一眼看全局，決定先處理哪一件', template: 'OverviewTemplate.tsx' },
  { id: 'module-list', name: '固定模組列表', purpose: '在同一種東西裡找、篩、比較', template: null },
  { id: 'inbox', name: '收件', purpose: '一件一件處理進來的事', template: null },
  { id: 'detail', name: '詳情', purpose: '看一件東西，並做下一步', template: null },
  { id: 'guided-create', name: '引導式建立', purpose: '一步一步建立一件東西', template: 'GuidedCreateTemplate.tsx' },
  { id: 'settings', name: '設定', purpose: '偶爾調整設定', template: 'SettingsTemplate.tsx' },
];
