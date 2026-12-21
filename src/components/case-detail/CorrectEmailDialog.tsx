'use client';

import { useEffect, useReducer, useRef, type Ref } from 'react';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { errorProps } from '@/components/field-error';
import { correctEmailConsentNote } from '@/lib/case-detail/consent-delivery';
import type { CaseDetailConsentDelivery, CaseDetailMember } from '@/lib/case-detail/view';
import { canSendCorrection, correctEmailReducer, INITIAL_CORRECT_EMAIL } from './correct-email-flow';
import { correctMemberEmail } from './members-api';
import { Row } from './section-parts';

// 案件成員區的「更正 Email」對話框（#1051）。更正承租人或共同承租人的 email：舊 email 立即失效，所以送出前在同一個視窗再次確認。
// 兩步（步驟的轉換在 correct-email-flow）：先輸入新的 email，再看舊的與新的 email 與會立刻失效的東西，確認後才送出。
// 第一步按 Enter 或「更正」只進到確認；真正送出只由確認那一步的按鈕觸發，兩步的按鈕用不同的 key，連按不會跳過確認。
// 換步後焦點移到確認內容的標題，返回修改時移到輸入框。
// 確認文字寫明：合約上記載的 email 不會改變，重新送簽前要在合約草稿改成新的 email（所有租賃類案件）。
// 轉租案件已送簽時，另依交付區的資料寫先前的轉租同意確認書連結會不會失效、系統會不會重新交付。

const ERROR_ID = 'correct-email-error';

export const CORRECT_EMAIL_TEXT = {
  /** 按鈕的可見文字短，姓名在 aria-label：長姓名與長 email 不會被按鈕擠壓。 */
  button: '更正 Email',
  buttonLabel: (name: string) => `更正${name}的 Email`,
  title: (name: string) => `更正${name}的 Email`,
  description: '輸入新的 email。',
  current: '目前的 Email',
  next: '新的 Email',
  submit: '更正',
  back: '返回修改',
  confirmTitle: (name: string) => `確認更正${name}的 Email？`,
  confirm: '確認更正',
  busy: '更正中…',
  cancel: '取消',
  oldInvalid: '舊 email 會立刻不能再看這件案件。',
  contractUnchanged: '合約上記載的 email 不會改變，重新送簽前要在合約草稿改成新的 email。',
  done: (name: string) => `已更正${name}的 Email`,
} as const;

/** 再次確認的內容：寫出舊的與新的 email，與更正會讓什麼立刻失效。consentNote 是轉租同意確認書的部分，沒有時不提。 */
export function CorrectEmailConfirm({ current, next, consentNote }: { current: string | null; next: string; consentNote: string | null }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <dl className="border-t">
        <Row label={CORRECT_EMAIL_TEXT.current}>
          <span className="break-all">{current ?? '沒有'}</span>
        </Row>
        <Row label={CORRECT_EMAIL_TEXT.next}>
          <span className="break-all">{next}</span>
        </Row>
      </dl>
      <p>{CORRECT_EMAIL_TEXT.oldInvalid}</p>
      <p>{CORRECT_EMAIL_TEXT.contractUnchanged}</p>
      {consentNote && <p>{consentNote}</p>}
    </div>
  );
}

/** 新的 email 欄位。填的是別人的 email：autocomplete 用 section 前綴，瀏覽器不把使用者自己的資料填進去。 */
export function CorrectEmailField({ value, error, onChange, inputRef }: { value: string; error: string | null; onChange: (value: string) => void; inputRef?: Ref<HTMLInputElement> }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="correct-email">{CORRECT_EMAIL_TEXT.next}</Label>
      <Input
        ref={inputRef}
        id="correct-email"
        name="email"
        type="email"
        inputMode="email"
        value={value}
        required
        autoComplete="section-cotenant email"
        {...errorProps(error !== null, ERROR_ID)}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && (
        <p id={ERROR_ID} role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

interface Props {
  caseId: string;
  /** 要更正的成員。null 時對話框關著。 */
  member: CaseDetailMember | null;
  /** 轉租案件的交付區資料：確認文字依它寫先前的連結會不會失效、系統會不會重新交付。不是轉租案件或還沒送簽是 null。 */
  consent: CaseDetailConsentDelivery | null;
  onClose: () => void;
  onDone: (message: string) => void;
}

function Body({ caseId, member, consent, onClose, onDone }: Props) {
  const [state, dispatch] = useReducer(correctEmailReducer, INITIAL_CORRECT_EMAIL);
  const { step, email, error, busy } = state;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const previousStep = useRef(step);

  // 換步後焦點移到確認內容的標題；返回修改時移到輸入框
  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    (step === 'confirm' ? titleRef.current : inputRef.current)?.focus();
  }, [step]);

  const submit = async () => {
    if (!member || !canSendCorrection(state)) return;
    dispatch({ type: 'submit' });
    const result = await correctMemberEmail(caseId, member.id, email);
    if (!result.ok) {
      dispatch({ type: 'fail', message: result.message });
      return;
    }
    onDone(CORRECT_EMAIL_TEXT.done(member.name));
  };

  const recipient = member?.partyId ? consent?.recipients.find((r) => r.partyId === member.partyId) : undefined;
  const consentNote = member ? correctEmailConsentNote(member.name, recipient, consent?.autoRedelivery === true) : null;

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
              dispatch({ type: 'next' });
            }}
          >
            <DialogHeader>
              <DialogTitle ref={titleRef} tabIndex={-1}>
                {step === 'edit' ? CORRECT_EMAIL_TEXT.title(member.name) : CORRECT_EMAIL_TEXT.confirmTitle(member.name)}
              </DialogTitle>
              <DialogDescription>{step === 'edit' ? CORRECT_EMAIL_TEXT.description : member.relationLabel}</DialogDescription>
            </DialogHeader>
            {step === 'edit' ? (
              <CorrectEmailField value={email} error={error} inputRef={inputRef} onChange={(value) => dispatch({ type: 'type', email: value })} />
            ) : (
              <>
                <CorrectEmailConfirm current={member.email} next={email.trim()} consentNote={consentNote} />
                {error && (
                  <p role="alert" className="break-words text-sm text-destructive">
                    {error}
                  </p>
                )}
              </>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={step === 'edit' ? onClose : () => dispatch({ type: 'back' })}>
                {step === 'edit' ? CORRECT_EMAIL_TEXT.cancel : CORRECT_EMAIL_TEXT.back}
              </Button>
              {/* 兩步用不同的 key：換步後是新的按鈕，連按的第二下不會落在確認的按鈕上 */}
              <Button key={step} type={step === 'edit' ? 'submit' : 'button'} disabled={busy} aria-busy={busy} onClick={step === 'confirm' ? () => void submit() : undefined}>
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
