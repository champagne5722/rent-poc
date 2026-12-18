'use client';

import { useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleCheck, CircleDashed, CircleDot, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import NextStepLine from '@/components/workspace/NextStepLine';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import type { ContractDocView, SignStatus } from '@/lib/contract-doc/view';
import { NAV_LABEL } from '@/lib/nav/labels';
import { cn } from '@/lib/utils';

// 新版文件頁（#875，規格 docs/research/rebuild-845/mock-data-spec-2026-12-17.md 的 4.6，ADR-0113）。
// 合約是案件底下的文件，沒有自己的列表：從案件的簽約清單點進來，麵包屑是「案件 › 這一件案件 › 法定文件名」。
// 版型是工作區加屬性欄（WorkspaceFrame，#877）：中間由上而下是標題、下一步、當事人、簽署進度、附件與歷程，右側是屬性與合約條件。
// 這一頁只讀：合約送簽之後不得改寫、退回草稿或刪除（data-model 2.2），所以不放編輯、退回與刪除的動作。
// 簽署狀態、當事人稱謂與推導都在 lib/contract-doc 與示範資料，這裡只排版。
// 資料目前是示範資料，所以標「示範資料」，並能切換示範帳號。資料庫接上後，這兩樣一起拿掉。

const SIGN_ICON: Record<SignStatus, { icon: LucideIcon; className: string }> = {
  signed: { icon: CircleCheck, className: 'text-success' },
  current: { icon: CircleDot, className: '' },
  waiting: { icon: CircleDashed, className: 'text-muted-foreground' },
};

function Section({ title, count, children }: { title: string; count?: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">{title}</h2>
        {count && <span className="text-muted-foreground tabular-nums">{count}</span>}
      </div>
      {children}
    </section>
  );
}

const ROW = 'flex min-h-11 items-start gap-2.5 border-b px-1 py-2 text-sm';

export interface ContractDocNextProps {
  doc: ContractDocView;
  /** 目前看的是哪一個示範帳號。 */
  account: string;
  /** 看得到這件案件的示範帳號。 */
  accounts: readonly { email: string; label: string }[];
}

export default function ContractDocNext({ doc, account, accounts }: ContractDocNextProps) {
  const router = useRouter();
  const [pending, startSwitch] = useTransition();
  const query = (email: string) => `ui=next&account=${encodeURIComponent(email)}`;
  const switchAccount = (email: string) => startSwitch(() => router.push(`/contracts/${encodeURIComponent(doc.id)}?${query(email)}`));
  const signed = doc.signing.filter((s) => s.status === 'signed').length;
  const { nextStep } = doc;
  // 連到的刊登維持文字：前台刊登頁（/rent/listings/[id]）要用資料庫的刊登 ID，示範資料的刊登沒有對應的頁面可開
  const related = [
    doc.derivedFrom,
    doc.conditionReport,
    doc.listing && `連到的刊登：${doc.listing}`,
    doc.signingRecord.label,
  ].filter((x): x is string => Boolean(x));

  return (
    <WorkspaceFrame
      title={doc.documentName}
      trail={[
        { label: NAV_LABEL.cases, href: `/cases?${query(account)}` },
        { label: doc.caseTitle, href: `/cases/${encodeURIComponent(doc.caseId)}?${query(account)}` },
      ]}
      tag={
        <>
          <Badge variant="outline">{doc.statusLabel}</Badge>
          <Badge variant="outline">示範資料</Badge>
        </>
      }
      context={
        <>
          {doc.caseName}，主辦：{doc.host}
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
      aside={{ facts: doc.facts }}
    >
      <NextStepLine headline={nextStep.headline} owner={nextStep.owner} tone={nextStep.tone} />

      <Section title="當事人">
        <dl className="border-t">
          {doc.parties.map((party) => (
            <div key={party.title} className={ROW}>
              <dt className="w-[6em] shrink-0 text-muted-foreground">{party.title}</dt>
              <dd className="min-w-0 flex-1 break-words">
                {party.names.join('、')}
                {party.note && <span className="text-muted-foreground">（{party.note}）</span>}
              </dd>
            </div>
          ))}
        </dl>
      </Section>

      {doc.signing.length > 0 && (
        <Section title="簽署進度" count={`${signed}/${doc.signing.length}`}>
          <ol className="border-t">
            {doc.signing.map((s, index) => {
              const { icon: Icon, className } = SIGN_ICON[s.status];
              return (
                <li key={`${s.role}-${s.name}-${index}`} className={ROW} aria-current={s.status === 'current' ? 'step' : undefined}>
                  <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', className)} />
                  <div className="min-w-0 flex-1">
                    <p className={cn('break-words', s.status === 'current' && 'font-medium', s.status === 'waiting' && 'text-muted-foreground')}>
                      <span className="text-muted-foreground">{s.role}</span> {s.name}
                    </p>
                    {s.note && <p className="mt-0.5 break-words text-xs text-muted-foreground">{s.note}</p>}
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {s.statusLabel}
                    {s.signedOn && <span className="tabular-nums">，{s.signedOn}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        </Section>
      )}

      {doc.equipment && (
        <Section title="設備附件" count={`${doc.equipment.length} 項`}>
          <ul className="border-t">
            {doc.equipment.map((e) => (
              <li key={e.movableId} className={ROW}>
                <span className="w-[5.5em] shrink-0 tabular-nums text-muted-foreground">{e.movableId}</span>
                <span className="min-w-0 flex-1 break-words">{e.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{e.providerLabel}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">提供者只在這個畫面顯示，不會印在合約文件上。</p>
        </Section>
      )}

      {doc.targets && (
        <Section title="委託標的" count={`${doc.targets.length} 個租賃單位`}>
          <ul className="border-t">
            {doc.targets.map((t) => (
              <li key={t.unit} className={ROW}>
                <span className="min-w-0 flex-1 break-words">{t.unit}</span>
                <span className="shrink-0 text-xs text-muted-foreground">委託範圍：{t.scope.join('、')}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="相關內容">
        <ul className="border-t">
          <li className={ROW}>
            <span className="w-[6em] shrink-0 text-muted-foreground">所屬案件</span>
            <Link href={`/cases/${encodeURIComponent(doc.caseId)}?${query(account)}`} className="min-w-0 break-words underline underline-offset-2">
              {doc.caseTitle}（{doc.caseName}）
            </Link>
          </li>
          {doc.linkedDocuments.map((d) => (
            <li key={d.title} className={ROW}>
              <span className="min-w-0 flex-1 break-words">{d.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{d.statusLabel}</span>
            </li>
          ))}
          {related.map((line) => (
            <li key={line} className={ROW}>
              <span className="min-w-0 break-words">{line}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="合約歷程">
        <ol className="border-t">
          {doc.history.map((h, index) => (
            <li key={`${h.on}-${h.label}-${index}`} className={ROW}>
              <span className="w-[7em] shrink-0 tabular-nums text-muted-foreground">{h.on}</span>
              <span className="min-w-0 flex-1 break-words">{h.label}</span>
            </li>
          ))}
        </ol>
      </Section>
    </WorkspaceFrame>
  );
}
