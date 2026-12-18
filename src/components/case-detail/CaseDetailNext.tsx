'use client';

import { useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleDot, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import NextStepLine from '@/components/workspace/NextStepLine';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import type { CaseDetailItem, CaseDetailPrerequisite, CaseDetailView } from '@/lib/case-detail/view';
import type { DocumentTone } from '@/lib/case-detail/words';
import { NAV_LABEL } from '@/lib/nav/labels';
import { cn } from '@/lib/utils';

// 新版案件詳情（#874，規格 docs/ui/daily-tasks.md 的 T7、docs/ui/linear-patterns.md 的 L9 到 L12，ADR-0113 決議 6）。
// 版型是工作區加屬性欄（WorkspaceFrame，#877）：中間由上而下是標題、下一步、前提案件、文件項目，右側是屬性與進度。
// 文件項目像議題的子議題，一項一列，寫出狀態與下一步。有文件頁的項目（合約）一列開到文件頁（#875），還沒有文件頁的項目不放連結。
// 送簽之後的合約不得改寫、退回草稿或刪除（data-model 2.2），所以這一頁沒有編輯與刪除的動作。
// 步驟、前提、文件項目與進度由案件模型推導後放在 detail 上（lib/case-detail），這裡不自己判斷。
// 資料目前是示範資料，所以標「示範資料」，並能切換示範帳號。資料庫接上後，這兩樣一起拿掉。

const ITEM_ICON: Record<DocumentTone, { icon: LucideIcon; className: string }> = {
  done: { icon: CircleCheck, className: 'text-success' },
  current: { icon: CircleDot, className: '' },
  todo: { icon: CircleDashed, className: 'text-muted-foreground' },
  error: { icon: CircleAlert, className: 'text-destructive' },
};

function SectionHead({ title, count }: { title: string; count?: string }) {
  return (
    <div className="flex min-h-9 items-center gap-2 text-sm">
      <h2 className="font-medium">{title}</h2>
      {count && <span className="text-muted-foreground tabular-nums">{count}</span>}
    </div>
  );
}

function ItemList({ title, count, items, account }: { title: string; count?: string; items: readonly CaseDetailItem[]; account: string }) {
  return (
    <section aria-label={title}>
      <SectionHead title={title} count={count} />
      <ol className="border-t">
        {items.map((item, index) => {
          const { icon: Icon, className } = ITEM_ICON[item.tone];
          const body = (
            <>
              <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', className)} />
              <div className="min-w-0 flex-1">
                <p className={cn('break-words', item.tone === 'current' && 'font-medium', item.tone === 'todo' && 'text-muted-foreground')}>
                  {item.title}
                  {!item.required && <span className="font-normal text-muted-foreground">（選填）</span>}
                </p>
                {item.next && <p className="mt-0.5 break-words text-xs text-muted-foreground">{item.next}</p>}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">{item.statusLabel}</span>
            </>
          );
          const rowClass = 'flex min-h-11 items-start gap-2.5 px-1 py-2 text-sm';
          return (
            <li key={`${item.title}-${index}`} className="border-b">
              {item.documentId ? (
                <Link href={`/contracts/${encodeURIComponent(item.documentId)}?ui=next&account=${encodeURIComponent(account)}`} className={cn(rowClass, 'rounded-sm hover:bg-accent')}>
                  {body}
                  <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                </Link>
              ) : (
                <div className={rowClass}>{body}</div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Prerequisites({ items, account }: { items: readonly CaseDetailPrerequisite[]; account: string }) {
  return (
    <section aria-label="前提案件">
      <SectionHead title="前提案件" />
      <ul className="border-t">
        {items.map((p, index) => (
          <li key={index} className="flex min-h-11 items-center gap-2.5 border-b px-1 py-2 text-sm">
            {p.effective ? <CircleCheck aria-hidden className="size-4 shrink-0 text-success" /> : <CircleDashed aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
            <span className="min-w-0 flex-1 break-words">
              {p.own && p.caseId ? (
                <Link href={`/cases/${encodeURIComponent(p.caseId)}?ui=next&account=${encodeURIComponent(account)}`} className="underline underline-offset-2">
                  {p.caseName}
                </Link>
              ) : (
                <span>{p.caseName}</span>
              )}
              {p.own ? <span className="text-muted-foreground">（{p.stateLabel}）</span> : <span className="text-muted-foreground">（別家業者）</span>}
            </span>
            <span className={cn('shrink-0 text-xs', p.effective ? 'text-muted-foreground' : 'font-medium')}>{p.effective ? '已生效' : '尚未生效'}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export interface CaseDetailNextProps {
  detail: CaseDetailView;
  /** 目前看的是哪一個示範帳號。 */
  account: string;
  /** 看得到這件案件的示範帳號。 */
  accounts: readonly { email: string; label: string }[];
}

export default function CaseDetailNext({ detail, account, accounts }: CaseDetailNextProps) {
  const router = useRouter();
  const [pending, startSwitch] = useTransition();
  const query = (email: string) => `ui=next&account=${encodeURIComponent(email)}`;
  const switchAccount = (email: string) => startSwitch(() => router.push(`/cases/${encodeURIComponent(detail.id)}?${query(email)}`));
  const { nextStep } = detail;

  return (
    <WorkspaceFrame
      title={detail.title}
      trail={[{ label: NAV_LABEL.cases, href: `/cases?${query(account)}` }]}
      tag={
        <>
          <Badge variant="outline">{detail.stateLabel}</Badge>
          <Badge variant="outline">示範資料</Badge>
        </>
      }
      context={
        <>
          {detail.caseName}，主辦：{detail.host}
        </>
      }
      actions={
        <div className="min-w-0" aria-busy={pending}>
          <Select value={account} onValueChange={switchAccount}>
            <SelectTrigger size="sm" className="max-w-full" aria-label="示範帳號">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {accounts.map((a) => (
                <SelectItem key={a.email} value={a.email}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      }
      aside={{ facts: detail.facts }}
    >
      <NextStepLine headline={nextStep.headline} owner={nextStep.owner} tone={nextStep.tone} />
      {detail.prerequisites.length > 0 && <Prerequisites items={detail.prerequisites} account={account} />}
      {detail.signingItems.length > 0 && <ItemList title="到簽約的文件項目" count={`${detail.progress.done}/${detail.progress.total}`} items={detail.signingItems} account={account} />}
      {detail.otherItems.length > 0 && <ItemList title="選填與生效後的文件項目" items={detail.otherItems} account={account} />}
      {detail.signingItems.length + detail.otherItems.length === 0 && <p className="text-sm text-muted-foreground">沒有要處理的文件項目。</p>}
    </WorkspaceFrame>
  );
}
