import Link from 'next/link';
import { Badge } from '@/components/reui/ui/badge';
import { Skeleton } from '@/components/reui/ui/skeleton';
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/reui/ui/item';
import { cn } from '@/lib/utils';

// 組合元件：列表的一列（#1130）。整列是連到詳情的連結，點一列直接進詳情（#1128 D11），不開面板。
// 連結不預先抓取（#1132）：列表剛載入就點一列時，預先抓取與換頁互相競爭，內容區會停在空白（CI run 50660631082，見 ListRow.render.test.ts）。
// 列高由主題的 --row-height 決定（theme-linear.css 的 .cn-item-size-default）。
// 狀態用標籤，色調只有五種語意；警示用 --warning。不收任意節點，頁面只傳資料。

export type RowTone = 'neutral' | 'progress' | 'success' | 'warning' | 'error';

export interface ListRowData {
  id: string;
  /** 詳情頁網址。沒有網址的列只顯示，不能點。 */
  href?: string;
  title: string;
  /** 標題旁的次要文字，由左到右。 */
  details?: readonly string[];
  status?: { label: string; tone: RowTone };
  /** 最右邊的短欄位，例如等待時間。warn 為真時用警示色。 */
  trailing?: { text: string; warn?: boolean };
}

const BADGE: Record<RowTone, { variant: 'secondary' | 'outline' | 'destructive'; className?: string }> = {
  neutral: { variant: 'secondary' },
  progress: { variant: 'outline' },
  success: { variant: 'outline', className: 'text-success' },
  warning: { variant: 'outline', className: 'text-warning' },
  error: { variant: 'destructive' },
};

/** 狀態標籤：五種語意色調。列表的列與資訊頁的標題列用同一個（#1131）。 */
export function StatusBadge({ status, className }: { status: NonNullable<ListRowData['status']>; className?: string }) {
  const badge = BADGE[status.tone];
  return (
    <Badge variant={badge.variant} data-tone={status.tone} className={cn('shrink-0', badge.className, className)}>
      {status.label}
    </Badge>
  );
}

export default function ListRow({ row, loading = false }: { row: ListRowData; loading?: boolean }) {
  if (loading) {
    // 載入中：外形與列相同，內容換成灰色區塊，載入完成時版面不跳動
    return (
      <div role="listitem">
        <Item>
          <Skeleton className="h-4 w-48" />
        </Item>
      </div>
    );
  }
  const body = (
    <>
      <ItemContent className="min-w-0 flex-row items-baseline gap-3">
        <ItemTitle className="shrink-0">{row.title}</ItemTitle>
        {row.details && row.details.length > 0 && <ItemDescription className="min-w-0 truncate">{row.details.join(' · ')}</ItemDescription>}
      </ItemContent>
      {row.status && <StatusBadge status={row.status} />}
      {row.trailing && <span className={cn('shrink-0 text-sm tabular-nums', row.trailing.warn ? 'text-warning' : 'text-muted-foreground')}>{row.trailing.text}</span>}
    </>
  );
  return <div role="listitem">{row.href ? <Item asChild><Link href={row.href} prefetch={false}>{body}</Link></Item> : <Item>{body}</Item>}</div>;
}
