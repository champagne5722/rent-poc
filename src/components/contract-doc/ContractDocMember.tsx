import { CircleCheck, CircleDashed, CircleDot, CircleX, Download, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import NextStepLine from '@/components/workspace/NextStepLine';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import type { ContractDocMemberView } from '@/lib/contract-doc/member-view';
import type { SignStatus } from '@/lib/contract-doc/view';
import { NAV_LABEL } from '@/lib/nav/labels';
import { OWNER_ROOT_HREF } from '@/lib/nav/shared';
import { cn } from '@/lib/utils';

// 案件成員（屋主、委託人）的文件頁縮減檢視（#952，規格 #992，ADR-0117）。
// 沿用完整文件頁的版型（WorkspaceFrame）：標題、下一步、當事人、簽署進度。只讀：沒有操作區、附件、歷程與合約條件，屬性欄只有狀態，包租契約書簽完之後加上簽約日（#1315）。
// 這裡只排版；內容由白名單 mapper（lib/contract-doc/member-view.ts）決定，畫面不會多出 mapper 沒給的欄位。
// 已簽 PDF 是整頁唯一的動作，只在這個身分現在下載得到時出現，是次要動作（沒有待辦，所以沒有 primary，backoffice-ui 主要動作第 5 條）。

const SIGN_ICON: Record<SignStatus, { icon: LucideIcon; className: string }> = {
  signed: { icon: CircleCheck, className: 'text-success' },
  current: { icon: CircleDot, className: '' },
  waiting: { icon: CircleDashed, className: 'text-muted-foreground' },
  declined: { icon: CircleX, className: 'text-destructive' },
};

const ROW = 'flex min-h-11 items-start gap-2.5 border-b px-1 py-2 text-sm';

export default function ContractDocMember({ doc }: { doc: ContractDocMemberView }) {
  const signed = doc.signing.filter((s) => s.status === 'signed').length;
  return (
    <WorkspaceFrame
      title={doc.documentName}
      trail={[
        { label: NAV_LABEL.overview, href: OWNER_ROOT_HREF },
        { label: doc.caseTitle, href: `/owner/cases/${encodeURIComponent(doc.caseId)}` },
      ]}
      tag={<Badge variant="outline">{doc.statusLabel}</Badge>}
      actions={
        doc.signedPdfHref ? (
          <Button asChild size="sm" variant="outline">
            <a href={doc.signedPdfHref}>
              <Download aria-hidden />
              下載已簽 PDF
            </a>
          </Button>
        ) : undefined
      }
      aside={{ facts: [{ label: '狀態', value: doc.statusLabel }, ...(doc.contractDate ? [{ label: '簽約日', value: doc.contractDate }] : [])] }}
    >
      <NextStepLine headline={doc.nextStep.headline} tone={doc.nextStep.tone} />

      <section aria-label="當事人">
        <div className="flex min-h-9 items-center text-sm">
          <h2 className="font-medium">當事人</h2>
        </div>
        <ul className="border-t">
          {doc.parties.map((party) => (
            <li key={party.title} className={ROW}>
              {party.title}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="簽署進度">
        <div className="flex min-h-9 items-center gap-2 text-sm">
          <h2 className="font-medium">簽署進度</h2>
          {doc.signing.length > 0 && <span className="text-muted-foreground tabular-nums">{`${signed}/${doc.signing.length}`}</span>}
        </div>
        {doc.signing.length === 0 ? (
          <p className="border-t py-3 text-sm text-muted-foreground">還沒有簽署進度。</p>
        ) : (
          <ol className="border-t">
            {doc.signing.map((s) => {
              const { icon: Icon, className } = SIGN_ICON[s.status];
              return (
                <li key={s.order} className={ROW} aria-current={s.status === 'current' ? 'step' : undefined}>
                  <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', className)} />
                  <p className={cn('min-w-0 flex-1 break-words', s.status === 'current' && 'font-medium', s.status === 'waiting' && 'text-muted-foreground')}>{s.role}</p>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {s.statusLabel}
                    {s.signedOn && <span className="tabular-nums">，{s.signedOn}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <p className="text-xs text-muted-foreground">這是只讀的簡要檢視，不顯示合約條件、聯絡方式與附件。</p>
    </WorkspaceFrame>
  );
}
