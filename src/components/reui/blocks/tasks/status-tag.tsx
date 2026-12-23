// 狀態標籤：官方的 Badge，加上後台五種業務狀態的顏色（和 patterns/ListRow 的 StatusBadge 同一組語意，data-tone 給主題檔上色）。
import type { ListRowData } from "@/components/reui/patterns/ListRow"
import { Badge } from "@/components/reui/official/ui/badge"

type Status = NonNullable<ListRowData["status"]>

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
