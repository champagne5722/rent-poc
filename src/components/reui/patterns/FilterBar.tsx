import type { ReactNode } from 'react';

// 組合元件：篩選列（#1130）。列表版型在頁首下面的一列，放檢視分頁與篩選條件。
// 這一列是列表裡唯一允許放可填元素的地方（G8，渲染後量測以 data-slot="filter-bar" 找它）。
// 只排版，不管篩選的邏輯；內容由版型傳進來。
// inset="table"：ReUI 版的左右內縮和表格第一格、頁尾相同（theme-reui.css 的 data-inset 規則），工具列的左右緣才和表格文字、頁尾同一條線（#1222）。Linear 版沒有這條規則，維持內容欄的內縮。
export default function FilterBar({ label, children, inset = 'content' }: { label: string; children: ReactNode; inset?: 'content' | 'table' }) {
  return (
    <div data-slot="filter-bar" role="group" aria-label={label} data-inset={inset === 'table' ? 'table' : undefined} className="flex min-h-(--control-height) shrink-0 flex-wrap items-center gap-2 border-b px-(--content-padding-x) py-2">
      {children}
    </div>
  );
}
