'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import type { CaseDetailConsentDelivery, CaseDetailConsentRecipient } from '@/lib/case-detail/view';
import { CONSENT_LINK_TEXT, createConsentLinkCopy, type ConsentLinkCopy } from '@/lib/sign-link/copy-consent-link';
import { cn } from '@/lib/utils';
import { issueConsentLink, resendConsentDelivery } from '@/lib/case-detail/consent-delivery-api';
import { INITIAL_LINK_FLOW, linkFlowClosed, linkFlowSettled, linkFlowStarted, resendSettled, type LinkFlowView } from './consent-link-flow';
import { BADGE_VARIANT, Row } from './section-parts';

// 轉租案件概況的「轉租同意確認書的交付」區（#1051，條例第 29 條第 2 項，後端 #1053）。
// 轉租契約書送簽時，系統把出租人同意轉租的文件交給每一位承租人與共同承租人，每人一份連結；這一區一人一列，寫出各自的狀態。
// 系統寄不出去時，業者在對方簽名前就看得到，並能對那一位重寄或取得連結自行轉交，不影響其他人的連結。
// 取得連結會讓這位先前的連結立刻失效，所以先開確認視窗；連結用複製的方式交給業者，畫面不顯示網址（#979、#944 的規則）。
// 複製失敗時「再試一次」只複製同一個連結，不再取得一次（取得一次就作廢一次，見 lib/sign-link/copy-consent-link）。
// 重寄信寄出之後，這位先前的連結也會失效，所以重寄同樣先確認。兩個按鈕都是 outline：每個畫面的主要按鈕歸「下一步」區（#945）。
// 文字只寫系統知道的事（lib/case-detail/consent-delivery）：寫「已寄出」，不寫「已送達」；交付沒完成不擋下簽署，只提醒。

export const CONSENT_DELIVERY_TEXT = {
  title: '轉租同意確認書的交付',
  cancel: '取消',
  close: '關閉',
  resendButton: '重寄',
  resendLabel: (name: string) => `重寄給${name}`,
  resendConfirm: '確認重寄',
  resendBusy: '重寄中…',
  linkConfirm: '取得並複製連結',
  linkBusy: '取得中…',
} as const;

/** 重寄確認視窗的標題與說明。說明只放在視窗的說明欄，讓輔助科技讀一次。 */
export function resendWords(name: string): { title: string; description: string } {
  return {
    title: `重寄給${name}？`,
    description: `會再寄一封交付信。信寄出後，先前交給${name}的連結（包括你自己轉交的）會失效，寄出後收不回。同一位收件人 24 小時內最多重寄 3 次。`,
  };
}

/** 重寄確認視窗的本文：收件的 email（長地址能換行）與失敗的原因。 */
export function ResendDialogBody({ name, email, error }: { name: string; email: string | null; error: string | null }) {
  return (
    <>
      <dl className="border-t">
        <Row label="收件人">
          <span className="break-all">{email ?? name}</span>
        </Row>
      </dl>
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

/** 取得連結視窗的標題與說明。複製被擋下時換成無法複製與原因；說明只放在視窗的說明欄，讓輔助科技讀一次。 */
export function linkDialogWords(name: string, blocked: { title: string; message: string } | null): { title: string; description: string } {
  if (blocked) return { title: blocked.title, description: blocked.message };
  return {
    title: `取得${name}的轉租同意確認書連結？`,
    description: `取得新連結後，先前交給${name}的連結會立刻失效，包括已寄出的信裡的連結，以及你自己轉交的。其他人的連結不受影響。`,
  };
}

/** 取得連結視窗的本文：怎麼拿到連結；寄送中時寫排隊中的信不會再寄；取得失敗或結果不明時寫原因；複製被擋下時寫連結已取得與取不回來。 */
export function LinkDialogBody({ error, blocked, queued }: { error: string | null; blocked: boolean; queued: boolean }) {
  if (blocked) return <p className="text-sm text-muted-foreground">{CONSENT_LINK_TEXT.blockedNote}</p>;
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <p className="text-muted-foreground">連結會複製到剪貼簿，畫面不顯示網址。這個連結之後不能再取得，要用時得重新取得。</p>
      {queued && <p className="text-muted-foreground">這位的交付信還在排隊，取得連結後排隊中的信不會再寄。</p>}
      {error && (
        <p role="alert" className="break-words text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function ResendAction({ caseId, recipient, onDone }: { caseId: string; recipient: CaseDetailConsentRecipient; onDone: (message: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const words = resendWords(recipient.name);
  const close = () => {
    setOpen(false);
    setError(null);
  };
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const settled = resendSettled(recipient.name, await resendConsentDelivery(caseId, recipient.partyId));
    setBusy(false);
    setError(settled.error);
    if (settled.close) close();
    if (settled.feedback) onDone(settled.feedback);
    if (settled.refresh) router.refresh();
  };
  return (
    <>
      <Button size="sm" variant="outline" aria-label={CONSENT_DELIVERY_TEXT.resendLabel(recipient.name)} onClick={() => setOpen(true)}>
        {CONSENT_DELIVERY_TEXT.resendButton}
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          if (next) setOpen(true);
          else close();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{words.title}</AlertDialogTitle>
            <AlertDialogDescription>{words.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <ResendDialogBody name={recipient.name} email={recipient.email} error={error} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{CONSENT_DELIVERY_TEXT.cancel}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              aria-busy={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {busy ? CONSENT_DELIVERY_TEXT.resendBusy : CONSENT_DELIVERY_TEXT.resendConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function LinkAction({ caseId, recipient, onDone }: { caseId: string; recipient: CaseDetailConsentRecipient; onDone: (message: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [flow, setFlow] = useState<LinkFlowView>(INITIAL_LINK_FLOW);
  // 取得的連結只放在這個物件裡，不進 state、不進畫面。複製被擋下之後再試一次，用的是同一個物件，所以不會再取得一次
  const copier = useRef<ConsentLinkCopy | null>(null);
  const words = linkDialogWords(recipient.name, flow.blocked);

  const finish = (view: LinkFlowView) => {
    copier.current = null;
    setOpen(false);
    setFlow(INITIAL_LINK_FLOW);
    // 連結已取得，或結果不明：先前的連結可能已失效，重新讀取頁面
    if (linkFlowClosed(view).refresh) router.refresh();
  };

  // 必須在點擊的同一個同步動作裡開始複製（Safari）：這裡不得有 await
  const confirm = () => {
    if (flow.busy) return;
    setFlow(linkFlowStarted(flow));
    copier.current ??= createConsentLinkCopy({
      name: recipient.name,
      origin: window.location.origin,
      fetchLink: () => issueConsentLink(caseId, recipient.partyId),
    });
    const started = linkFlowStarted(flow);
    void copier.current.run().then((outcome) => {
      const settled = linkFlowSettled(started, outcome);
      if (settled.close) {
        finish(settled.view);
        if (settled.feedback) onDone(settled.feedback);
      } else setFlow(settled.view);
    });
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        aria-label={CONSENT_LINK_TEXT.buttonLabel(recipient.name)}
        onClick={() => {
          setFlow(INITIAL_LINK_FLOW);
          setOpen(true);
        }}
      >
        {CONSENT_LINK_TEXT.button}
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (flow.busy) return;
          if (next) setOpen(true);
          else finish(flow);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{words.title}</AlertDialogTitle>
            <AlertDialogDescription>{words.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <LinkDialogBody error={flow.error} blocked={flow.blocked !== null} queued={recipient.queued} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={flow.busy}>{flow.blocked ? CONSENT_DELIVERY_TEXT.close : CONSENT_DELIVERY_TEXT.cancel}</AlertDialogCancel>
            <AlertDialogAction
              disabled={flow.busy}
              aria-busy={flow.busy}
              onClick={(event) => {
                event.preventDefault();
                confirm();
              }}
            >
              {flow.busy ? CONSENT_DELIVERY_TEXT.linkBusy : flow.blocked ? CONSENT_LINK_TEXT.retry : CONSENT_DELIVERY_TEXT.linkConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** 一位收件人一列：姓名與關係、狀態、原因與下一步，以及這位的操作。 */
export function ConsentRecipientRow({ caseId, recipient, onDone }: { caseId: string; recipient: CaseDetailConsentRecipient; onDone: (message: string) => void }) {
  return (
    <li className="flex flex-col gap-1.5 border-b px-1 py-2 text-sm">
      <div className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="break-words font-medium">{recipient.name}</span>
        <span className="text-muted-foreground">{recipient.relationLabel}</span>
        <Badge variant={BADGE_VARIANT[recipient.tone]} className="ml-auto">
          {recipient.statusLabel}
        </Badge>
      </div>
      {recipient.email && <p className="break-all text-xs text-muted-foreground">{recipient.email}</p>}
      <p className={cn('break-words', recipient.tone === 'error' ? 'text-destructive' : 'text-muted-foreground')}>{recipient.help}</p>
      {(recipient.canResend || recipient.canIssueLink) && (
        <div className="flex flex-wrap items-center gap-2">
          {recipient.canResend && <ResendAction caseId={caseId} recipient={recipient} onDone={onDone} />}
          {recipient.canIssueLink && <LinkAction caseId={caseId} recipient={recipient} onDone={onDone} />}
        </div>
      )}
    </li>
  );
}

export default function CaseConsentDelivery({ caseId, view }: { caseId: string; view: CaseDetailConsentDelivery }) {
  const [feedback, setFeedback] = useState<string | null>(null);
  return (
    <section aria-label={CONSENT_DELIVERY_TEXT.title}>
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">{CONSENT_DELIVERY_TEXT.title}</h2>
        {view.applicable && <span className="text-muted-foreground tabular-nums">{view.recipients.length}</span>}
      </div>
      {view.note && <p className="border-t pt-2 text-sm text-muted-foreground">{view.note}</p>}
      {view.reminder && <p className="border-t pt-2 text-sm font-medium">{view.reminder}</p>}
      {view.applicable && (
        <ul className="border-t">
          {view.recipients.map((recipient) => (
            <ConsentRecipientRow key={recipient.partyId ?? 'no-party'} caseId={caseId} recipient={recipient} onDone={setFeedback} />
          ))}
        </ul>
      )}
      {view.formerNote && <p className="mt-2 text-sm text-muted-foreground">{view.formerNote}</p>}
      <p role="status" className="mt-2 text-sm text-muted-foreground empty:hidden">
        {feedback}
      </p>
    </section>
  );
}
