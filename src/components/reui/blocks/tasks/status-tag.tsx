// 狀態標籤：官方的 Badge，加上後台五種業務狀態的顏色（和 patterns/ListRow 的 StatusBadge 同一組語意，data-tone 給主題檔上色）。
import { Badge } from "@/components/reui/official/ui/badge"

// 型別在這裡直接寫（形狀同 patterns/ListRow 的 status：RowTone 加 label），不匯入 ListRow：
// 屋主的申請連結頁（#1538）用它時，才不會間接引用 ListRow 匯入的舊基礎元件。
type Status = { label: string; tone: "neutral" | "progress" | "success" | "warning" | "error" }

const VARIANT = {
  neutral: "secondary",
  progress: "outline",
  success: "outline",
  warning: "outline",
  error: "destructive",
} as const satisfies Record<Status["tone"], React.ComponentProps<typeof Badge>["variant"]>

export function StatusTag({ status }: { status: Status }) {
  return (
    <Badge variant={VARIANT[status.tone]} data-tone={status.tone}>
      {status.label}
    </Badge>
  )
}
