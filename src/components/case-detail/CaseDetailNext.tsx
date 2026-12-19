'use client';

import { useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleDot, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import DeadlineBasis, { BASIS_LIST, BasisItem } from '@/components/my-todo/DeadlineBasis';
import NextStepLine from '@/components/workspace/NextStepLine';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import CaseMembers from './CaseMembers';
import MockSignButton from './MockSignButton';
import type { CaseDetailDeadline, CaseDetailItem, CaseDetailMemberDocument, CaseDetailPrerequisite, CaseDetailView } from '@/lib/case-detail/view';
import type { DocumentTone } from '@/lib/case-detail/words';
import { NAV_LABEL } from '@/lib/nav/labels';
import { cn } from '@/lib/utils';

// 新版案件詳情（#874，規格 docs/ui/daily-tasks.md 的 T7、docs/ui/linear-patterns.md 的 L9 到 L12，ADR-0113 決議 6）。
// 版型是工作區加屬性欄（WorkspaceFrame，#877）：中間由上而下是標題、下一步、前提案件、文件項目，右側是屬性與進度。
// 文件項目像議題的子議題，一項一列，寫出狀態與下一步。有文件頁的項目（合約）一列開到文件頁（#875），還沒有文件頁的項目不放連結。
// 送簽之後的合約不得改寫、退回草稿或刪除（data-model 2.2），所以這一頁沒有編輯與刪除的動作。
// 步驟、前提、文件項目與進度由案件模型推導後放在 detail 上（lib/case-detail），這裡不自己判斷。
// 資料有兩種來源：示範資料（網址的案件代號是示範代號）標「示範資料」並能切換示範帳號；
// 資料庫的真實案件（#913）沒有這兩樣，連結也不帶 account，看得到什麼由登入者與案件的關係決定。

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

/** 示範資料的連結帶 account，讓帳號留得住；真實資料不帶。 */
const withAccount = (account: string | undefined) => (account ? `?account=${encodeURIComponent(account)}` : '');

function ItemList({ caseId, title, count, items, account }: { caseId: string; title: string; count?: string; items: readonly CaseDetailItem[]; account: string | undefined }) {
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
                {/* 連到文件頁的一列整列是連結，連結裡不放按鈕；模擬簽署只給沒有文件頁的項目（附件二、不動產說明書） */}
                {item.mockSignDocumentId && !item.documentId && <MockSignButton caseId={caseId} documentId={item.mockSignDocumentId} />}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">{item.statusLabel}</span>
            </>
          );
          const rowClass = 'flex min-h-11 items-start gap-2.5 px-1 py-2 text-sm';
          return (
            <li key={`${item.title}-${index}`} className="border-b">
              {item.documentId ? (
                <Link href={`/contracts/${encodeURIComponent(item.documentId)}${withAccount(account)}`} className={cn(rowClass, 'rounded-sm hover:bg-accent')}>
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

/** 案件成員的合約文件（#952）：一列一份非草稿的合約，整列連到縮減檢視。 */
function MemberDocuments({ items }: { items: readonly CaseDetailMemberDocument[] }) {
  return (
    <section aria-label="合約文件">
      <SectionHead title="合約文件" />
      <ul className="border-t">
        {items.map((d) => (
          <li key={d.contractId} className="border-b">
            <Link href={`/contracts/${encodeURIComponent(d.contractId)}`} className="flex min-h-11 items-center gap-2.5 rounded-sm px-1 py-2 text-sm hover:bg-accent">
              <span className="min-w-0 flex-1 break-words">{d.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{d.statusLabel}</span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 目前待辦的期限與依據（#900）。沒有期限的案件不畫這一段；文字與我的待辦的摘要相同。 */
function Deadlines({ items }: { items: readonly CaseDetailDeadline[] }) {
  return (
    <section aria-label="期限的依據">
      <SectionHead title="期限的依據" />
      <div className="space-y-6 border-t pt-3">
        {items.map((d, index) => {
          const due = [d.dueDate, d.dueText].filter(Boolean).join('，');
          return (
            <div key={`${d.basis.label}-${d.dueDate}-${index}`} className="space-y-2.5">
              {due && (
                <dl className={BASIS_LIST}>
                  <BasisItem label={d.dueLabel}>{due}</BasisItem>
                </dl>
              )}
              <DeadlineBasis basis={d.basis} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Prerequisites({ items, account }: { items: readonly CaseDetailPrerequisite[]; account: string | undefined }) {
  return (
    <section aria-label="前提案件">
      <SectionHead title="前提案件" />
      <ul className="border-t">
        {items.map((p, index) => (
          <li key={index} className="flex min-h-11 items-center gap-2.5 border-b px-1 py-2 text-sm">
            {p.effective ? <CircleCheck aria-hidden className="size-4 shrink-0 text-success" /> : <CircleDashed aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
            <span className="min-w-0 flex-1 break-words">
              {p.own && p.caseId ? (
                <Link href={`/cases/${encodeURIComponent(p.caseId)}${withAccount(account)}`} className="underline underline-offset-2">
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
  /** 目前看的是哪一個示範帳號。真實資料沒有。 */
  account?: string;
  /** 看得到這件案件的示範帳號。沒有時是真實資料：不標示範資料，也沒有帳號切換。 */
  accounts?: readonly { email: string; label: string }[];
}

export default function CaseDetailNext({ detail, account, accounts }: CaseDetailNextProps) {
  const router = useRouter();
  const [pending, startSwitch] = useTransition();
  const demo = accounts !== undefined && account !== undefined;
  const query = withAccount;
  const switchAccount = (email: string) => startSwitch(() => router.push(`/cases/${encodeURIComponent(detail.id)}${query(email)}`));
  const { nextStep } = detail;

  return (
    <WorkspaceFrame
      title={detail.title}
      trail={[{ label: NAV_LABEL.cases, href: `/cases${query(account)}` }]}
      tag={
        <>
          <Badge variant="outline">{detail.stateLabel}</Badge>
          {demo && <Badge variant="outline">示範資料</Badge>}
        </>
      }
      context={
        <>
          {detail.caseName}，主辦：{detail.host}
        </>
      }
      actions={
        demo ? (
          <div className="min-w-0" aria-busy={pending}>
            <Select value={account} onValueChange={switchAccount}>
              <SelectTrigger size="sm" className="max-w-full" aria-label="示範帳號">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {accounts?.map((a) => (
                  <SelectItem key={a.email} value={a.email}>
                    {a.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : undefined
      }
      aside={{ facts: detail.facts }}
    >
      <NextStepLine headline={nextStep.headline} owner={nextStep.owner} tone={nextStep.tone} />
      {detail.deadlines.length > 0 && <Deadlines items={detail.deadlines} />}
      {detail.prerequisites.length > 0 && <Prerequisites items={detail.prerequisites} account={account} />}
      {detail.signingItems.length > 0 && <ItemList caseId={detail.id} title="到簽約的文件項目" count={`${detail.progress.done}/${detail.progress.total}`} items={detail.signingItems} account={account} />}
      {detail.otherItems.length > 0 && <ItemList caseId={detail.id} title="選填與生效後的文件項目" items={detail.otherItems} account={account} />}
      {detail.memberDocuments && detail.memberDocuments.length > 0 && <MemberDocuments items={detail.memberDocuments} />}
      {detail.signingItems.length + detail.otherItems.length === 0 && !(detail.memberDocuments && detail.memberDocuments.length > 0) && (
        <p className="text-sm text-muted-foreground">{detail.scope === 'member' ? '文件項目由主辦組織處理，這裡只顯示案件概況。' : '沒有要處理的文件項目。'}</p>
      )}
      {detail.members && <CaseMembers caseId={detail.id} members={detail.members} canAddCoLessee={detail.canAddCoLessee === true} />}
    </WorkspaceFrame>
  );
}
