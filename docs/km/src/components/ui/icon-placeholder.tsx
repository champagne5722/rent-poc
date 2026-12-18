// ReUI 原始碼用 IconPlaceholder 切換圖示庫；這裡固定用 lucide-react，只匯入用到的圖示。
// 新抓 ReUI 元件後若出現新的 lucide 名稱，把它加進下面兩處。
import { Circle, ArrowLeftRightIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronUpIcon, CircleAlertIcon, CopyIcon, CornerDownRightIcon, EllipsisVerticalIcon, FolderPlusIcon, GripVerticalIcon, LayersIcon, ListFilterIcon, ListFilterPlusIcon, LoaderCircleIcon, MinusIcon, MoreHorizontalIcon, PanelLeftIcon, PlusIcon, RefreshCwIcon, RotateCwIcon, SlidersHorizontalIcon, UngroupIcon, XIcon } from "lucide-react"
import type { LucideProps } from "lucide-react"

const MAP: Record<string, React.ComponentType<LucideProps>> = { ArrowLeftRightIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronUpIcon, CircleAlertIcon, CopyIcon, CornerDownRightIcon, EllipsisVerticalIcon, FolderPlusIcon, GripVerticalIcon, LayersIcon, ListFilterIcon, ListFilterPlusIcon, LoaderCircleIcon, MinusIcon, MoreHorizontalIcon, PanelLeftIcon, PlusIcon, RefreshCwIcon, RotateCwIcon, SlidersHorizontalIcon, UngroupIcon, XIcon }

type Props = LucideProps & { lucide: string; tabler?: string; hugeicons?: string; phosphor?: string; remixicon?: string }

export function IconPlaceholder({ lucide, tabler: _t, hugeicons: _h, phosphor: _p, remixicon: _r, ...props }: Props) {
  void _t; void _h; void _p; void _r
  const Icon = MAP[lucide] ?? Circle
  return <Icon {...props} />
}
