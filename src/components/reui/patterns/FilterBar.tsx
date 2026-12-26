import type { ReactNode } from 'react';

// 組合元件：篩選列（#1130）。列表版型在頁首下面的一列，放檢視分頁與篩選條件。
// 這一列是列表裡唯一允許放可填元素的地方（G8，渲染後量測以 data-slot="filter-bar" 找它）。
// 只排版，不管篩選的邏輯；內容由版型傳進來。
export default function FilterBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div data-slot="filter-bar" role="group" aria-label={label} className="flex min-h-(--control-height) shrink-0 flex-wrap items-center gap-2 border-b px-(--content-padding-x) py-2">
      {children}
    </div>
  );
}
