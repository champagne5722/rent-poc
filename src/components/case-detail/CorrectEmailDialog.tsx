'use client';

import { useState } from 'react';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { errorProps } from '@/components/field-error';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import { correctMemberEmail } from './members-api';

// 案件成員區的「更正 Email」對話框（#1051）。更正承租人或共同承租人的 Email：舊 Email 立即失效，所以送出前在同一個視窗再次確認。
// 兩步：先輸入新的 Email，再看舊的與新的 Email 與會立刻失效的東西，確認後才送出。第一步按 Enter 或「更正」只進到確認；
// 真正送出只由確認那一步的按鈕觸發，避免按住 Enter 連續送出。
// 轉租案件已送簽時，確認文字寫明先前的轉租同意確認書連結會立刻失效（後端在同一個交易作廢，並對新的 Email 重新交付，#1053）。
// 更正的是這件案件的成員；已送簽的合約上記載的 Email 不改。

const ERROR_ID = 'correct-email-error';

export const CORRECT_EMAIL_TEXT = {
  button: (name: string) => `更正${name}的 Email`,
  title: (name: string) => `更正${name}的 Email`,
  description: '輸入新的 Email。舊 Email 會立刻不能再看這件案件。',
  current: '目前的 Email',
  next: '新的 Email',
  submit: '更正',
  back: '返回修改',
  confirmTitle: (name: string) => `確認更正${name}的 Email？`,
  confirm: '確認更正',
  busy: '更正中…',
  cancel: '取消',
  oldInvalid: '舊 Email 會立刻不能再看這件案件。',
  consentInvalid: (name: string) => `先前交給${name}的轉租同意確認書連結會立刻失效，系統會對新的 Email 重新交付。`,
  done: (name: string) => `已更正${name}的 Email`,
} as const;

/** 再次確認的內容：寫出舊的與新的 Email，與更正會讓什麼立刻失效。 */
export function CorrectEmailConfirm({ name, current, next, consentLinkAffected }: { name: string; current: string | null; next: string; consentLinkAffected: boolean }) {
  const row = 'flex min-h-9 items-baseline gap-3 border-b px-1 py-1.5';
  return (
    <div className="flex flex-col gap-2 text-sm">
      <dl className="border-t">
        <div className={row}>
          <dt className="w-28 shrink-0 text-muted-foreground">{CORRECT_EMAIL_TEXT.current}</dt>
          <dd className="min-w-0 flex-1 break-all">{current ?? '沒有'}</dd>
        </div>
        <div className={row}>
          <dt className="w-28 shrink-0 text-muted-foreground">{CORRECT_EMAIL_TEXT.next}</dt>
          <dd className="min-w-0 flex-1 break-all">{next}</dd>
        </div>
      </dl>
      <p>{CORRECT_EMAIL_TEXT.oldInvalid}</p>
      {consentLinkAffected && <p>{CORRECT_EMAIL_TEXT.consentInvalid(name)}</p>}
    </div>
  );
}

interface Props {
  caseId: string;
  /** 要更正的成員。null 時對話框關著。 */
  member: CaseDetailMember | null;
  /** 轉租契約書已送簽：確認文字要寫明先前的轉租同意確認書連結會立刻失效。 */
  consentLinkAffected: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}

function Body({ caseId, member, consentLinkAffected, onClose, onDone }: Props) {
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!member || busy) return;
    setBusy(true);
    setError(null);
    const result = await correctMemberEmail(caseId, member.id, email);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onDone(CORRECT_EMAIL_TEXT.done(member.name));
  };

  return (
    <Dialog
      open={member !== null}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) onClose();
      }}
    >
      <DialogContent showCloseButton={false}>
        {member && (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (step === 'edit') setStep('confirm');
            }}
          >
            <DialogHeader>
              <DialogTitle>{step === 'edit' ? CORRECT_EMAIL_TEXT.title(member.name) : CORRECT_EMAIL_TEXT.confirmTitle(member.name)}</DialogTitle>
              <DialogDescription>{step === 'edit' ? CORRECT_EMAIL_TEXT.description : member.relationLabel}</DialogDescription>
            </DialogHeader>
            {step === 'edit' ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="correct-email">{CORRECT_EMAIL_TEXT.next}</Label>
                {/* 填的是別人的 Email：autocomplete 用 section 前綴，瀏覽器不把使用者自己的資料填進去 */}
                <Input id="correct-email" type="email" inputMode="email" value={email} required autoComplete="section-cotenant email" {...errorProps(error !== null, ERROR_ID)} onChange={(e) => setEmail(e.target.value)} />
              </div>
            ) : (
              <CorrectEmailConfirm name={member.name} current={member.email} next={email.trim()} consentLinkAffected={consentLinkAffected} />
            )}
            {error && (
              <p id={ERROR_ID} role="alert" className="break-words text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={step === 'edit' ? onClose : () => setStep('edit')}>
                {step === 'edit' ? CORRECT_EMAIL_TEXT.cancel : CORRECT_EMAIL_TEXT.back}
              </Button>
              <Button type={step === 'edit' ? 'submit' : 'button'} disabled={busy} aria-busy={busy} onClick={step === 'confirm' ? () => void submit() : undefined}>
                {step === 'edit' ? CORRECT_EMAIL_TEXT.submit : busy ? CORRECT_EMAIL_TEXT.busy : CORRECT_EMAIL_TEXT.confirm}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 換一位成員就重新掛載，輸入與步驟不帶到下一位。 */
export default function CorrectEmailDialog(props: Props) {
  return <Body key={props.member?.id ?? 'closed'} {...props} />;
}
