// 唯一的狀態圖示（Linear 式）：Backlog 虛線圈、待辦空心圈、進行中半圈、完成打勾。
// lucide 沒有半圈與虛線圈的組合，所以這裡是知識庫唯一自己畫的圖示，顏色取 --status-*。
import { statusLabel, type StatusKey } from "./tokens"

export function StatusIcon({ s, className = "size-3.5" }: { s?: StatusKey | string; className?: string }) {
  const common = { viewBox: "0 0 14 14", className: `shrink-0 ${className}`, role: "img", "aria-label": statusLabel(s) } as const
  if (s === "Backlog") return <svg {...common} style={{ color: "var(--status-backlog)" }}><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="1.6 1.6" /></svg>
  if (s === "To do") return <svg {...common} style={{ color: "var(--status-todo)" }}><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
  if (s === "In progress") return <svg {...common} style={{ color: "var(--status-progress)" }}><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M7 3.5 A3.5 3.5 0 0 1 7 10.5 Z" fill="currentColor" /></svg>
  if (s === "Done") return <svg {...common} style={{ color: "var(--status-done)" }}><circle cx="7" cy="7" r="6.25" fill="currentColor" /><path d="M4.3 7.2 6.1 9 9.7 5.2" fill="none" stroke="var(--background)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
  return <svg {...common}><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeOpacity=".3" strokeWidth="1.5" /></svg>
}
