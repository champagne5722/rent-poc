import type { DetailSection } from './DashboardDetailTemplate';

// 詳情版型的分區（#1354）：資料列是空的表格只剩表頭，沒有東西可看，整個分區不畫。
// 放在獨立的檔案，不必載入版型元件就能測。
export const visibleSections = (sections: readonly DetailSection[]): readonly DetailSection[] =>
  sections.filter((section) => section.block.kind !== 'table' || section.block.rows.length > 0);
