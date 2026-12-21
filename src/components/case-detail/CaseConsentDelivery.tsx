'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import type { CaseDetailConsentDelivery, CaseDetailConsentRecipient } from '@/lib/case-detail/view';
import { taipeiDateOf } from '@/lib/review-period';
import { CONSENT_LINK_TEXT, createConsentLinkCopy, type ConsentLinkCopy, type ConsentLinkOutcome } from '@/lib/sign-link/copy-consent-link';
import { cn } from '@/lib/utils';
import { issueConsentLink, resendConsentDelivery } from './consent-delivery-api';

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
  resendButton: (name: string) => `重寄給${name}`,
  resendTitle: (name: string) => `重寄給${name}？`,
  resendWarning: (name: string, email: string | null) => `會再寄一封交付信${email ? `到 ${email}` : ''}。信寄出後，先前寄給${name}的連結會失效。同一位收件人 24 小時內最多重寄 3 次。`,
  resendConfirm: '確認重寄',
  resendBusy: '重寄中…',
  linkTitle: (name: string) => `取得${name}的連結？`,
  linkWarning: (name: string) => `取得新連結後，先前交給${name}的連結會立刻失效，包括已寄出的信裡的連結。其他人的連結不受影響。`,
  linkHow: '連結會複製到剪貼簿，畫面不顯示網址。這個連結之後不能再取得，要用時得重新取得。',
  linkConfirm: '取得並複製連結',
  linkBusy: '取得中…',
  expires: (date: string) => `連結有效到 ${date}。`,
} as const;

const BADGE_VARIANT = { done: 'secondary', current: 'outline', error: 'destructive' } as const;

/** 取得連結的確認視窗內容：先講失效，再講怎麼拿到連結。取得失敗時寫原因；複製被擋下時寫原因、下一步與連結取不回來。 */
export function LinkDialogBody({ name, error, blocked }: { name: string; error: string | null; blocked: { title: string; message: string } | null }) {
  if (blocked) {
    return (
      <div role="alert" className="flex flex-col gap-1.5 text-sm">
        <p className="font-medium">{blocked.title}</p>
        <p className="break-words">{blocked.message}</p>
        <p className="text-muted-foreground">{CONSENT_LINK_TEXT.blockedNote}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <p>{CONSENT_DELIVERY_TEXT.linkWarning(name)}</p>
      <p className="text-muted-foreground">{CONSENT_DELIVERY_TEXT.linkHow}</p>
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
  const close = () => {
    setOpen(false);
    setError(null);
  };
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await resendConsentDelivery(caseId, recipient.partyId);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    close();
    onDone(`${recipient.name}：${result.message}`);
    router.refresh();
  };
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {CONSENT_DELIVERY_TEXT.resendButton(recipient.name)}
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
            <AlertDialogTitle>{CONSENT_DELIVERY_TEXT.resendTitle(recipient.name)}</AlertDialogTitle>
            <AlertDialogDescription>{CONSENT_DELIVERY_TEXT.resendWarning(recipient.name, recipient.email)}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ title: string; message: string } | null>(null);
  // 取得的連結只放在這個物件裡，不進 state、不進畫面。複製被擋下之後再試一次，用的是同一個物件，所以不會再取得一次
  const copier = useRef<ConsentLinkCopy | null>(null);

  const finish = () => {
    const issued = copier.current?.hasLink() === true;
    copier.current = null;
    setOpen(false);
    setError(null);
    setBlocked(null);
    // 連結已取得（先前的連結已失效）：重新讀取，狀態改成已取得連結
    if (issued) router.refresh();
  };

  const handle = (outcome: ConsentLinkOutcome) => {
    setBusy(false);
    if (outcome.kind === 'copied') {
      // finish 會重新讀取：連結已取得，狀態改成已取得連結
      finish();
      onDone(`${outcome.message}。${CONSENT_DELIVERY_TEXT.expires(taipeiDateOf(new Date(outcome.expiresAt)))}先前的連結已失效。`);
      return;
    }
    if (outcome.kind === 'fetch_failed') {
      setError(outcome.message);
      return;
    }
    setBlocked({ title: outcome.title, message: outcome.message });
  };

  // 必須在點擊的同一個同步動作裡開始複製（Safari）：這裡不得有 await
  const confirm = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    copier.current ??= createConsentLinkCopy({
      name: recipient.name,
      origin: window.location.origin,
      fetchLink: () => issueConsentLink(caseId, recipient.partyId),
    });
    void copier.current.run().then(handle);
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {CONSENT_LINK_TEXT.button(recipient.name)}
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          if (next) setOpen(true);
          else finish();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{CONSENT_DELIVERY_TEXT.linkTitle(recipient.name)}</AlertDialogTitle>
            <AlertDialogDescription className="sr-only">{CONSENT_DELIVERY_TEXT.linkWarning(recipient.name)}</AlertDialogDescription>
          </AlertDialogHeader>
          <LinkDialogBody name={recipient.name} error={error} blocked={blocked} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{blocked ? CONSENT_DELIVERY_TEXT.close : CONSENT_DELIVERY_TEXT.cancel}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              aria-busy={busy}
              onClick={(event) => {
                event.preventDefault();
                confirm();
              }}
            >
              {busy ? CONSENT_DELIVERY_TEXT.linkBusy : blocked ? CONSENT_LINK_TEXT.retry : CONSENT_DELIVERY_TEXT.linkConfirm}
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
