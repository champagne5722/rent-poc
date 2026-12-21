'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleDot, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import DeadlineBasis, { BASIS_LIST, BasisItem } from '@/components/my-todo/DeadlineBasis';
import NextStepLine from '@/components/workspace/NextStepLine';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import CaseAbandon from './CaseAbandon';
import CaseBrokering from './CaseBrokering';
import CaseCoOwnerConsent from './CaseCoOwnerConsent';
import CaseConsentDelivery from './CaseConsentDelivery';
import CaseDetailTabs from './CaseDetailTabs';
import CaseDocumentActions from './CaseDocumentActions';
import CaseLessorNotice from './CaseLessorNotice';
import CaseMainActions from './CaseMainActions';
import CaseMandateEnd from './CaseMandateEnd';
import CaseMembers from './CaseMembers';
import type { CaseDetailDeadline, CaseDetailItem, CaseDetailMemberDocument, CaseDetailPrerequisite, CaseDetailView } from '@/lib/case-detail/view';
import type { DocumentTone } from '@/lib/case-detail/words';
import type { CaseTabKey } from '@/lib/case-detail-tabs';
import { CASE_TAB_PARAM, caseDetailTabs } from '@/lib/case-detail/tabs';
import { NAV_LABEL } from '@/lib/nav/labels';
import { cn } from '@/lib/utils';

// 新版案件詳情（#874，規格 docs/ui/daily-tasks.md 的 T7、docs/ui/linear-patterns.md 的 L9 到 L12，ADR-0113 決議 6）。
// 版型是工作區加屬性欄（WorkspaceFrame，#877）：中間由上而下是標題、下一步、前提案件、文件項目，右側是屬性與進度。
// 文件項目像議題的子議題，一項一列，寫出狀態與下一步。有文件頁的項目（合約）一列開到文件頁（#875），還沒有文件頁的項目不放連結。
// 送簽之後的合約不得改寫、退回草稿或刪除（data-model 2.2），所以這一頁沒有編輯與刪除的動作。
// 步驟、前提、文件項目與進度由案件模型推導後放在 detail 上（lib/case-detail），這裡不自己判斷。
// 示範站與正式站用同一套畫面（#981）：沒有「示範資料」標示與示範帳號切換，連結不帶 ?account=。
// 看得到什麼由登入者與案件的關係決定（#913）。
// 放棄案件（#1049）：概況最後一區，danger 樣式，確認視窗寫明不終止合約。
// 終止委託與到期（#1044）：委託管理與委託租賃概況的一區；生效中填原因並再次確認，結束後寫結果，屬性欄有到期日。
// 通知出租人（#1050）：轉租案件概況的一區，顯示寄送結果，失敗或未寄出時重寄，也能記錄書面通知；只給主辦組織。
// 轉租同意確認書的交付（#1051）：轉租案件概況的一區，送簽後一人一列寫出交付狀態，能重寄或取得連結；案件成員區的承租人與共同承租人能更正 Email；只給主辦組織。
// 共有人同意（#1052）：概況的一區，三種樣子由 detail.coOwnerConsent 的形狀決定（屋主處理、只看狀態、屋主在業者主辦的案件）。
// 主要動作（#945）：下一步那一項合約的送簽、複製為新草稿、撤回，放在屬性欄上方的動作區；和文件頁同一份判斷與同一組按鈕。非主辦的成員沒有。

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

function ItemList({ title, count, items, caseId, actions }: { title: string; count?: string; items: readonly CaseDetailItem[]; caseId: string; actions?: CaseDetailView['documentActions'] }) {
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
                <Link href={`/contracts/${encodeURIComponent(item.documentId)}`} className={cn(rowClass, 'rounded-sm hover:bg-accent')}>
                  {body}
                  <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                </Link>
              ) : (
                <div className={rowClass}>{body}</div>
              )}
              {actions?.[item.requirementKey] && <CaseDocumentActions caseId={caseId} action={actions[item.requirementKey]} />}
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

function Prerequisites({ items }: { items: readonly CaseDetailPrerequisite[] }) {
  return (
    <section aria-label="前提案件">
      <SectionHead title="前提案件" />
      <ul className="border-t">
        {items.map((p, index) => (
          <li key={index} className="flex min-h-11 items-center gap-2.5 border-b px-1 py-2 text-sm">
            {p.effective ? <CircleCheck aria-hidden className="size-4 shrink-0 text-success" /> : <CircleDashed aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
            <span className="min-w-0 flex-1 break-words">
              {p.own && p.caseId ? (
                <Link href={`/cases/${encodeURIComponent(p.caseId)}`} className="underline underline-offset-2">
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
  /**
   * 概況以外的頁籤內容（#1046）：帳務、點交與修繕、結算放 #1040 到 #1044 的畫面，事件放 #966 的畫面。
   * 沒有傳內容的頁籤不顯示，也不掛載。只有概況時不畫頁籤列。
   */
  panes?: Partial<Record<Exclude<CaseTabKey, 'overview'>, ReactNode>>;
}

export default function CaseDetailNext({ detail, panes = {} }: CaseDetailNextProps) {
  const { nextStep } = detail;
  const scope = detail.scope ?? 'host';
  const available = (Object.keys(panes) as CaseTabKey[]).filter((key) => panes[key as Exclude<CaseTabKey, 'overview'>] != null);
  const plan = caseDetailTabs({ kind: detail.kind, state: detail.state, scope, available });
  const gotoLabel = plan.linkToTab ? plan.tabs.find((t) => t.key === plan.linkToTab)?.label : undefined;

  // 文件項目列上的操作只給主辦組織（#1047）；案件成員即使資料裡帶了也不畫
  const documentActions = scope === 'host' ? detail.documentActions : undefined;

  const overview = (
    <>
      {detail.deadlines.length > 0 && <Deadlines items={detail.deadlines} />}
      {detail.prerequisites.length > 0 && <Prerequisites items={detail.prerequisites} />}
      {detail.signingItems.length > 0 && <ItemList title="到簽約的文件項目" count={`${detail.progress.done}/${detail.progress.total}`} items={detail.signingItems} caseId={detail.id} actions={documentActions} />}
      {detail.otherItems.length > 0 && <ItemList title="選填與生效後的文件項目" items={detail.otherItems} caseId={detail.id} actions={documentActions} />}
      {detail.memberDocuments && detail.memberDocuments.length > 0 && <MemberDocuments items={detail.memberDocuments} />}
      {detail.signingItems.length + detail.otherItems.length === 0 && !(detail.memberDocuments && detail.memberDocuments.length > 0) && (
        <p className="text-sm text-muted-foreground">{scope === 'member' ? '文件項目由主辦組織處理，這裡只顯示案件概況。' : '沒有要處理的文件項目。'}</p>
      )}
      {/* 共有人同意（#1052）：屋主主辦的案件在這裡處理，業者主辦的案件只顯示有沒有完成與原因。放在文件項目之後；上傳按鈕在下一步沒有別的主要動作時才是 primary */}
      {detail.coOwnerConsent && <CaseCoOwnerConsent view={detail.coOwnerConsent} primary={!detail.mainAction} />}
      {/* 轉租同意確認書的交付（#1051）：轉租契約書送簽時交給每一位承租人與共同承租人。放在通知出租人之前：送簽時先交給承租人，簽完生效後才通知出租人；只給主辦組織 */}
      {scope === 'host' && detail.consentDelivery && <CaseConsentDelivery caseId={detail.id} view={detail.consentDelivery} />}
      {/* 轉租案件生效後通知出租人（#1050）。放在文件項目之後；錨點給待辦連結（#1086） */}
      {scope === 'host' && detail.lessorNotice && <CaseLessorNotice caseId={detail.id} notice={detail.lessorNotice} />}
      {scope === 'host' && detail.brokering && <CaseBrokering caseId={detail.id} brokering={detail.brokering} />}
      {detail.members && (
        <CaseMembers
          caseId={detail.id}
          members={detail.members}
          canAddCoLessee={detail.canAddCoLessee === true}
          canCorrectEmail={detail.canCorrectMemberEmail === true}
          consent={detail.consentDelivery?.applicable === true ? detail.consentDelivery : null}
        />
      )}
      {/* 委託管理與委託租賃的到期與終止（#1044）：生效中是 danger 的終止入口，結束後是結果說明；只給主辦組織 */}
      {scope === 'host' && detail.mandateEnd && <CaseMandateEnd caseId={detail.id} view={detail.mandateEnd} />}
      {/* 危險動作放概況最後（#1049）：danger 樣式，不是 primary；只給主辦組織 */}
      {scope === 'host' && detail.abandon && <CaseAbandon caseId={detail.id} view={detail.abandon} />}
    </>
  );

  return (
    <WorkspaceFrame
      title={detail.title}
      trail={[{ label: NAV_LABEL.cases, href: '/cases' }]}
      tag={<Badge variant="outline">{detail.stateLabel}</Badge>}
      context={
        <>
          {detail.caseName}，主辦：{detail.host}
        </>
      }
      actions={scope === 'host' && detail.mainAction ? <CaseMainActions action={detail.mainAction} /> : undefined}
      aside={{ facts: detail.facts }}
    >
      <NextStepLine headline={nextStep.headline} owner={nextStep.owner} tone={nextStep.tone}>
        {plan.linkToTab && gotoLabel && (
          <Link href={`?${CASE_TAB_PARAM}=${plan.linkToTab}`} className="inline-flex min-h-6 items-center text-sm underline underline-offset-2">
            前往「{gotoLabel}」
          </Link>
        )}
      </NextStepLine>
      {plan.tabs.length < 2 ? (
        overview
      ) : (
        <CaseDetailTabs
          specs={plan.tabs}
          defaultKey={plan.defaultKey}
          panes={{ overview, billing: panes.billing, handover: panes.handover, settlement: panes.settlement, events: panes.events }}
        />
      )}
    </WorkspaceFrame>
  );
}
