'use client';

import { useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleCheck, CircleDashed, CircleDot, CircleX, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import { ResendConfirm, SignActionButtons, SignFeedbackView, useSignActions } from './SignActions';
import NextStepLine from '@/components/workspace/NextStepLine';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import { CopyButton, VoidButton } from './DocActionButtons';
import { DOC_ACTION_LABELS, type DocActionKey } from '@/lib/contract-doc/actions';
import type { ContractDocView, SignStatus } from '@/lib/contract-doc/view';
import { NAV_LABEL } from '@/lib/nav/labels';
import { cn } from '@/lib/utils';

// 新版文件頁（#875，規格 docs/research/rebuild-845/mock-data-spec-2026-12-17.md 的 4.6，ADR-0113）。
// 合約是案件底下的文件，沒有自己的列表：從案件的簽約清單點進來，麵包屑是「案件 › 這一件案件 › 法定文件名」。
// 版型是工作區加屬性欄（WorkspaceFrame，#877）：中間由上而下是標題、下一步、當事人、簽署進度、附件與歷程，右側是屬性與合約條件。
// 合約送簽之後不得改寫、退回草稿或刪除（data-model 2.2），所以只有草稿有「繼續編輯」，沒有刪除，也沒有把非草稿改回草稿的入口。
// 屬性欄上方的操作區（#941，#944 加上重寄簽署通知與取得簽署連結，行為在 SignActions）依合約狀態與登入者的權限顯示，對照在 lib/contract-doc/actions.ts；doc.actions 是已經濾過、接得上的操作，
// 沒有寫入權限的人（viewer、案件成員）拿到的只有讀取操作。示範資料沒有對應的 API，操作區是空的。
// 簽署狀態、當事人稱謂與推導都在 lib/contract-doc 與示範資料，這裡只排版。
// 資料庫的合約（網址是 org.contracts 的 id，#914）照實顯示，只有合約所屬組織的成員讀得到，沒有示範帳號切換。
// 還沒寫進資料庫的合約仍是示範資料（網址是案件代號）：標「示範資料」，並能切換示範帳號。

const SIGN_ICON: Record<SignStatus, { icon: LucideIcon; className: string }> = {
  signed: { icon: CircleCheck, className: 'text-success' },
  current: { icon: CircleDot, className: '' },
  waiting: { icon: CircleDashed, className: 'text-muted-foreground' },
  declined: { icon: CircleX, className: 'text-destructive' },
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

/**
 * 操作區的連結：下載與預覽連到既有的 API。「繼續編輯」在新版草稿續編（#949）做好前沒有頁面可去，不給連結（#955）。
 * 繼續編輯是待辦時才是主要動作，下載與預覽是次要（backoffice-ui：沒有待辦時沒有主要動作）。
 */
function actionHref(id: string, key: DocActionKey): { href: string; page: boolean } | null {
  const enc = encodeURIComponent(id);
  switch (key) {
    case 'preview_pdf':
      return { href: `/api/contracts/${enc}/pdf`, page: false };
    case 'signed_pdf':
      return { href: `/api/contracts/${enc}/signed-pdf`, page: false };
    case 'audit_trail':
      return { href: `/api/contracts/${enc}/audit-trail`, page: false };
    default:
      return null;
  }
}

/** 用按鈕與確認視窗做的操作（#943）：不是連結，所以不在 actionHref 裡。 */
const BUTTON_ACTIONS: readonly DocActionKey[] = ['copy', 'void'];

function DocActions({ id, documentName, keys }: { id: string; documentName: string; keys: readonly DocActionKey[] }) {
  const links = keys.flatMap((key) => {
    const target = actionHref(id, key);
    return target ? [{ key, ...target }] : [];
  });
  if (links.length === 0 && !keys.some((key) => BUTTON_ACTIONS.includes(key))) return null;
  // 順序：下一步的主要動作（複製為新草稿）排第一，下載與預覽居中，危險動作（撤回）排最後
  return (
    <>
      {keys.includes('copy') && <CopyButton id={id} />}
      {links.map(({ key, href, page }) => (
        <Button key={key} asChild size="sm" variant={key === 'edit' ? 'default' : 'outline'}>
          {page ? (
            <Link href={href}>{DOC_ACTION_LABELS[key]}</Link>
          ) : (
            <a href={href} target={key === 'preview_pdf' ? '_blank' : undefined} rel={key === 'preview_pdf' ? 'noreferrer' : undefined}>
              {DOC_ACTION_LABELS[key]}
            </a>
          )}
        </Button>
      ))}
      {keys.includes('void') && <VoidButton id={id} documentName={documentName} />}
    </>
  );
}

const ROW = 'flex min-h-11 items-start gap-2.5 border-b px-1 py-2 text-sm';

export interface ContractDocNextProps {
  doc: ContractDocView;
  /** 示範資料才有：目前看的是哪一個示範帳號。資料庫的合約不帶。 */
  account?: string;
  /** 示範資料才有：看得到這件案件的示範帳號。資料庫的合約不帶。 */
  accounts?: readonly { email: string; label: string }[];
  /** 剛完成的操作的回饋，例如複製為新草稿後導過來。 */
  notice?: string;
}

export default function ContractDocNext({ doc, account, accounts, notice }: ContractDocNextProps) {
  const router = useRouter();
  const [pending, startSwitch] = useTransition();
  const demo = account !== undefined && accounts !== undefined ? { account, accounts } : null;
  // 示範資料才帶 account；資料庫的合約沒有查詢字串
  const query = (email: string | undefined) => (email === undefined ? '' : `?account=${encodeURIComponent(email)}`);
  const switchAccount = (email: string) => startSwitch(() => router.push(`/contracts/${encodeURIComponent(doc.id)}${query(email)}`));
  // 重寄簽署通知與取得簽署連結（#944）：狀態放在這裡，重新載入頁面後簽署人可能不在了，回饋仍要留著
  const sign = useSignActions(doc.id, doc.currentSigner, () => router.refresh());
  const signed = doc.signing.filter((s) => s.status === 'signed').length;
  const { nextStep } = doc;
  // 刊登中的刊登連到前台的刊登頁（/rent/listings/[id]，#914）；前台只讀刊登中的，下架與草稿連過去是 404，所以只寫文字。示範資料的刊登沒有對應的頁面可開，同樣只寫文字
  const related = [doc.derivedFromId ? null : doc.derivedFrom, doc.conditionReport, doc.listing && !(doc.listingId && doc.listingPublished) && `連到的刊登：${doc.listing}`, doc.signingRecord.label].filter((x): x is string => Boolean(x));

  return (
    <WorkspaceFrame
      title={doc.documentName}
      trail={[
        { label: NAV_LABEL.cases, href: `/cases${query(account)}` },
        { label: doc.caseTitle, href: `/cases/${encodeURIComponent(doc.caseId)}${query(account)}` },
      ]}
      tag={
        <>
          <Badge variant="outline">{doc.statusLabel}</Badge>
          {demo && <Badge variant="outline">示範資料</Badge>}
        </>
      }
      context={
        <>
          {doc.caseName}，主辦：{doc.host}
        </>
      }
      actions={
        !demo && !sign.signer && !sign.feedback && doc.actions.every((key) => actionHref(doc.id, key) === null && !BUTTON_ACTIONS.includes(key)) ? undefined : (
        <>
          <SignActionButtons signer={sign.signer} busy={sign.busy} onOpenConfirm={sign.onOpenConfirm} onGetLink={sign.onGetLink} />
          <DocActions id={doc.id} documentName={doc.documentName} keys={doc.actions} />
          {demo && (
            <div className="min-w-0" aria-busy={pending}>
              <Select value={demo.account} onValueChange={switchAccount}>
                <SelectTrigger size="sm" className="max-w-full" aria-label="示範帳號">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {demo.accounts.map((a) => (
                    <SelectItem key={a.email} value={a.email}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <SignFeedbackView feedback={sign.feedback} busy={sign.busy} canRetry={sign.signer !== null} onGetLink={sign.onGetLink} />
          <ResendConfirm signer={sign.signer} open={sign.confirmOpen} onClose={sign.onCloseConfirm} onConfirm={sign.onConfirmResend} />
        </>
        )
      }
      aside={{ facts: doc.facts }}
    >
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      <NextStepLine headline={nextStep.headline} owner={nextStep.owner} tone={nextStep.tone} />

      <Section title="當事人">
        <dl className="border-t">
          {doc.parties.map((party) => (
            <div key={party.title} className={ROW}>
              <dt className="w-[6em] shrink-0 text-muted-foreground">{party.title}</dt>
              <dd className="min-w-0 flex-1 break-words">
                {party.names.length > 0 ? party.names.join('、') : <span className="text-muted-foreground">尚未確認</span>}
                {party.note && <span className="text-muted-foreground">（{party.note}）</span>}
              </dd>
            </div>
          ))}
        </dl>
      </Section>

      {doc.signing.length === 0 && (
        <Section title="簽署進度">
          <p className="border-t py-3 text-sm text-muted-foreground">還沒送簽。送簽後，這裡列出每位簽署人與輪到誰。</p>
        </Section>
      )}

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
            {doc.equipment.map((e, index) => (
              <li key={`${e.movableId}-${index}`} className={ROW}>
                <span className="w-[5.5em] shrink-0 tabular-nums text-muted-foreground">{e.movableId}</span>
                <span className="min-w-0 flex-1 break-words">{e.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{e.providerLabel}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">提供者只在這個畫面顯示，不會印在合約文件上。</p>
        </Section>
      )}

      {doc.attachments && (
        <Section title="附件" count={`${doc.attachments.length} 份`}>
          <ul className="border-t">
            {doc.attachments.map((a) => (
              <li key={a.kind} className={ROW}>
                <Link href={`/contracts/${encodeURIComponent(doc.id)}/attachments/${a.kind}${query(account)}`} className="min-w-0 break-words underline underline-offset-2">
                  {a.label}
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">附件隨契約書一起簽署。草稿可以填寫，送簽之後內容固定。附件二由契約帶出。</p>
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
            <Link href={`/cases/${encodeURIComponent(doc.caseId)}${query(account)}`} className="min-w-0 break-words underline underline-offset-2">
              {doc.caseTitle}（{doc.caseName}）
            </Link>
          </li>
          {doc.linkedDocuments.map((d) => (
            <li key={d.title} className={ROW}>
              <span className="min-w-0 flex-1 break-words">{d.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{d.statusLabel}</span>
            </li>
          ))}
          {doc.derivedFromId && (
            <li className={ROW}>
              <span className="w-[6em] shrink-0 text-muted-foreground">衍生自</span>
              <Link href={`/contracts/${encodeURIComponent(doc.derivedFromId)}${query(account)}`} className="min-w-0 break-words underline underline-offset-2">
                已撤回的前一份合約 #{doc.derivedFromId.slice(-6)}
              </Link>
            </li>
          )}
          {doc.derivedContracts?.map((d) => (
            <li key={d.id} className={ROW}>
              <span className="w-[6em] shrink-0 text-muted-foreground">衍生的新草稿</span>
              <Link href={`/contracts/${encodeURIComponent(d.id)}${query(account)}`} className="min-w-0 break-words underline underline-offset-2">
                合約 #{d.id.slice(-6)}
                <span className="text-muted-foreground">（{d.statusLabel}）</span>
              </Link>
            </li>
          ))}
          {doc.listingId && doc.listingPublished && (
            <li className={ROW}>
              <span className="w-[6em] shrink-0 text-muted-foreground">連到的刊登</span>
              <Link href={`/rent/listings/${encodeURIComponent(doc.listingId)}`} className="min-w-0 break-words underline underline-offset-2">
                前台的刊登頁{doc.listing && <span className="text-muted-foreground">（{doc.listing}）</span>}
              </Link>
            </li>
          )}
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
              <span className="w-[7em] shrink-0 tabular-nums text-muted-foreground">
                {h.on}
                {h.time && <span className="block text-xs">{h.time}</span>}
              </span>
              <div className="min-w-0 flex-1">
                <p className="break-words">
                  {h.label}
                  {h.actor && <span className="text-muted-foreground">（{h.actor}）</span>}
                </p>
                {h.note && <p className="mt-0.5 break-words text-xs text-muted-foreground">{h.note}</p>}
              </div>
            </li>
          ))}
        </ol>
      </Section>
    </WorkspaceFrame>
  );
}
