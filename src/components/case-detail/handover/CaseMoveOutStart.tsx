'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { startMoveOut, type StartMoveOutNotice } from '@/components/inspection/inspection-api';
import { todayInTaipei } from '@/components/settlement/settlement-form';
import { fieldId } from '@/lib/repairs/form-state';
import { END_REASON_PRIVACY_HINT, END_REASON_TEXT_MAX } from '@/lib/inspection-records/end-reason';
import { MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { AreaRow, SelectRow, TextRow } from '../repairs/RepairFields';
import {
  asksLessorTermination,
  emptyMoveOutForm,
  endReasonOptions,
  firstMoveOutError,
  moveOutNoticeText,
  MUTUAL_TERMINATION_TEXT,
  offersMutualTermination,
  toMoveOutBody,
  validateMoveOut,
  type MoveOutErrors,
  type MoveOutForm,
} from './move-out-start';

// 新版案件詳情「點交與修繕」頁籤的「發起退租」（#1043，規格 #1028 User Story 6，API 在 #1038）。
// 生效中的租賃類案件在點交區下面有一區：按「發起退租」開表單，結束原因選填。
// 租賃與轉租案件（#1786）：到期，或雙方同意提前終止（填雙方同意的日期與終止日，補充說明選填）。原本的「提前終止」拿掉，
// 欄位旁寫明一方通知終止還不能登記、補償由雙方談而系統不計算；確認視窗寫記錯時怎麼更正。包租案件照舊是到期或提前終止。
// 包租案件提前終止要說明是不是屋主提前終止，是的話填知悉日；伺服器回 subleaseNotice 時，
// 發起後先顯示「五日內通知轉租承租人」的提醒，使用者關掉提醒才重新讀取頁面（案件已進退租中，這一區隨狀態消失）。
// 發起退租與結束原因寫進案件事件，之後刪不掉，所以檢查通過後先開確認視窗，確認前不呼叫 API；提前終止在確認視窗再寫一次。
// 權限與狀態的檢查在 API：沒有權限時這一區不顯示（呼叫端用 meta.canWrite 決定）。取消退租（R10）不在這個元件。

export interface CaseMoveOutStartProps {
  caseId: string;
  caseKind: string;
}

const BY_LESSOR_OPTIONS = [
  { value: 'yes', label: '是，屋主提前終止' },
  { value: 'no', label: '否' },
] as const;

/** 確認視窗的說明。提前終止多寫終止日與「寫入後不能刪除」。 */
export function moveOutConfirmText(form: MoveOutForm): {
  title: string;
  lines: string[];
} {
  const lines: string[] = [];
  if (form.endReason === 'mutual_termination') {
    lines.push(`結束原因：雙方同意提前終止。雙方同意的日期 ${form.agreedOn}，終止日 ${form.terminationDate}。`);
    lines.push('這兩個日期會寫進案件紀錄，寫入後無法刪除。');
    lines.push(MUTUAL_TERMINATION_TEXT.correction);
  } else if (form.endReason === 'early_termination') {
    lines.push(`結束原因：提前終止，終止日 ${form.terminationDate}。`);
    lines.push('結束原因會寫進案件紀錄，寫入後無法刪除。');
  } else if (form.endReason === 'expiry') {
    lines.push('結束原因：到期。');
  } else {
    lines.push('沒有填結束原因。');
  }
  lines.push(MOVE_OUT_TEXT.startConfirmBody);
  return {
    title:
      form.endReason === 'mutual_termination'
        ? '確定登記雙方同意提前終止並發起退租？'
        : form.endReason === 'early_termination'
          ? '確定提前終止並發起退租？'
          : '確定發起退租？',
    lines,
  };
}

/** 表單欄位。不碰網路，方便測試。 */
export function MoveOutFields({
  scope,
  caseKind,
  form,
  errors,
  onChange,
}: {
  scope: string;
  caseKind: string;
  form: MoveOutForm;
  errors: MoveOutErrors;
  onChange: <K extends keyof MoveOutForm>(name: K) => (value: MoveOutForm[K]) => void;
}) {
  const set = onChange;
  const early = form.endReason === 'early_termination';
  const mutual = form.endReason === 'mutual_termination';
  const reasonCount = [...form.reason.trim()].length;
  const noteCount = [...form.note.trim()].length;
  const options = endReasonOptions(caseKind);
  return (
    <>
      <SelectRow
        scope={scope}
        name="endReason"
        label="結束原因（選填）"
        emptyLabel="不填寫"
        hint={offersMutualTermination(caseKind) ? MUTUAL_TERMINATION_TEXT.otherCases : undefined}
        value={form.endReason}
        options={options}
        error={errors.endReason}
        onChange={(v) => set('endReason')(options.find((o) => o.value === v)?.value ?? '')}
      />
      {mutual && (
        <>
          <p className="break-words text-sm text-muted-foreground">{MUTUAL_TERMINATION_TEXT.recordOnly}</p>
          <TextRow
            scope={scope}
            name="agreedOn"
            label="雙方同意的日期"
            required
            type="date"
            hint="雙方談好的那一天，不能晚於今天。"
            value={form.agreedOn}
            error={errors.agreedOn}
            onChange={set('agreedOn')}
          />
          <TextRow
            scope={scope}
            name="terminationDate"
            label="終止日"
            required
            type="date"
            hint="雙方談好租約結束的日期，必須在租期內。"
            value={form.terminationDate}
            error={errors.terminationDate}
            onChange={set('terminationDate')}
          />
          <AreaRow
            scope={scope}
            name="note"
            label="補充說明（選填）"
            rows={3}
            hint={
              <>
                {END_REASON_PRIVACY_HINT}
                <span className="mt-1 block tabular-nums">
                  {noteCount}／{END_REASON_TEXT_MAX} 字
                </span>
              </>
            }
            value={form.note}
            error={errors.note}
            onChange={set('note')}
          />
        </>
      )}
      {early && (
        <>
          <TextRow
            scope={scope}
            name="terminationDate"
            label="終止日"
            required
            type="date"
            hint="必須在租期內。"
            value={form.terminationDate}
            error={errors.terminationDate}
            onChange={set('terminationDate')}
          />
          <AreaRow
            scope={scope}
            name="reason"
            label="提前終止的原因"
            required
            rows={3}
            hint={
              <>
                {END_REASON_PRIVACY_HINT}
                <span className="mt-1 block tabular-nums">
                  {reasonCount}／{END_REASON_TEXT_MAX} 字
                </span>
              </>
            }
            value={form.reason}
            error={errors.reason}
            onChange={set('reason')}
          />
          {asksLessorTermination(caseKind) && (
            <SelectRow
              scope={scope}
              name="byLessor"
              label="是不是屋主提前終止"
              required
              value={form.byLessor}
              options={BY_LESSOR_OPTIONS}
              error={errors.byLessor}
              onChange={(v) => set('byLessor')(v === 'yes' || v === 'no' ? v : '')}
            />
          )}
          {asksLessorTermination(caseKind) && form.byLessor === 'yes' && (
            <TextRow
              scope={scope}
              name="knownOn"
              label="知悉日"
              required
              type="date"
              hint="包租業者知悉屋主提前終止的日期，不能晚於今天。必須在知悉的次日起五日內通知轉租承租人。"
              value={form.knownOn}
              error={errors.knownOn}
              onChange={set('knownOn')}
            />
          )}
        </>
      )}
    </>
  );
}

export default function CaseMoveOutStart({ caseId, caseKind }: CaseMoveOutStartProps) {
  const scope = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [form, setForm] = useState<MoveOutForm>(emptyMoveOutForm);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  // 連點時狀態還沒更新，用 ref 擋住第二次送出
  const sending = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<StartMoveOutNotice | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const today = todayInTaipei();
  const errors = submitted ? validateMoveOut(form, caseKind, today) : {};
  const set =
    <K extends keyof MoveOutForm>(name: K) =>
    (value: MoveOutForm[K]) =>
      setForm((f) => ({ ...f, [name]: value }));

  const reset = () => {
    setForm(emptyMoveOutForm());
    setSubmitted(false);
    setFailure(null);
    setConfirmOpen(false);
  };
  const changeOpen = (next: boolean) => {
    reset();
    setOpen(next);
  };
  const refresh = () => startRefresh(() => router.refresh());

  const onAsk = () => {
    setSubmitted(true);
    setFailure(null);
    const first = firstMoveOutError(validateMoveOut(form, caseKind, today));
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setConfirmOpen(true);
  };

  const onSend = async () => {
    if (busy || sending.current) return;
    sending.current = true;
    setBusy(true);
    const result = await startMoveOut(caseId, toMoveOutBody(form, caseKind));
    setBusy(false);
    sending.current = false;
    setConfirmOpen(false);
    if (!result.ok) {
      // 表單維持開啟並保留輸入，讓使用者看到哪裡被擋下
      setFailure(result.message);
      return;
    }
    const subleaseNotice = result.data.subleaseNotice ?? null;
    changeOpen(false);
    if (moveOutNoticeText(subleaseNotice)) setNotice(subleaseNotice);
    else refresh();
  };

  const noticeText = moveOutNoticeText(notice);
  const confirm = moveOutConfirmText(form);

  return (
    <section aria-label="發起退租">
      <h2 className="flex min-h-9 items-center text-sm font-medium">發起退租</h2>
      <div className="flex flex-col gap-3 border-t py-3 text-sm">
        <p className="font-medium">{MOVE_OUT_TEXT.startTitle}</p>
        <p className="break-words text-muted-foreground">{MOVE_OUT_TEXT.startDetail}</p>
        <div>
          <Button size="sm" variant="outline" disabled={refreshing} onClick={() => setOpen(true)}>
            {MOVE_OUT_TEXT.startButton}
          </Button>
        </div>
      </div>

      <Dialog open={open} onOpenChange={(next) => !busy && changeOpen(next)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{MOVE_OUT_TEXT.startConfirmTitle}</DialogTitle>
            <DialogDescription>結束原因選填。發起後案件進入退租中，才能建立退租點交。</DialogDescription>
          </DialogHeader>
          <form
            noValidate
            id={`${scope}-form`}
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              onAsk();
            }}
          >
            {failure && (
              <Alert variant="destructive" role="alert">
                <AlertDescription className="break-words">{failure}</AlertDescription>
              </Alert>
            )}
            <MoveOutFields scope={scope} caseKind={caseKind} form={form} errors={errors} onChange={set} />
          </form>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>
              取消
            </Button>
            <Button type="submit" form={`${scope}-form`} disabled={busy}>
              {MOVE_OUT_TEXT.startButton}
            </Button>
          </DialogFooter>
          <AlertDialog open={confirmOpen} onOpenChange={(next) => !busy && setConfirmOpen(next)}>
            <AlertDialogContent size="sm">
              <AlertDialogHeader>
                <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
                <AlertDialogDescription className="break-words">{confirm.lines.join('')}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={busy}>返回修改</AlertDialogCancel>
                <AlertDialogAction
                  disabled={busy}
                  aria-busy={busy}
                  onClick={(e) => {
                    e.preventDefault();
                    void onSend();
                  }}
                >
                  {busy ? '發起中…' : MOVE_OUT_TEXT.startConfirmOk}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </DialogContent>
      </Dialog>

      {/* 屋主提前終止包租：已發起退租，提醒在五日內通知轉租承租人。關掉之後才重新讀取頁面 */}
      <AlertDialog
        open={noticeText !== null}
        onOpenChange={(next) => {
          if (next) return;
          setNotice(null);
          refresh();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>已發起退租。{noticeText?.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2 break-words">
                {noticeText?.lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>知道了</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
