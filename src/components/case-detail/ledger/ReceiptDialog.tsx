'use client';

import { useId, useState } from 'react';
import { RenewalCaseLink } from './RenewalCaseLink';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/reui/ui/field';
import { Input } from '@/components/reui/ui/input';
import { errorProps } from '@/components/field-error';
import { todayInTaipei } from '@/components/inspection/external-completion-form';
import { errorId, fieldId } from '@/lib/repairs/form-state';
import { SelectRow, TextRow } from '../repairs/RepairFields';
import { emptyReceiptForm, firstReceiptError, money, receiptSuccessText, toReceiptFormData, validateReceipt, type ReceiptForm } from '@/lib/case-detail/ledger';
import { HOLDER_KIND_LABELS } from '@/lib/payment-accounts/input';
import { RECEIPT_HOLDER_CONFIRM_NOTE, RECEIPT_PURPOSE_LABELS } from '@/lib/labels/case-ledger-labels';
import { postReceipt, type AccountOption, type LedgerSetup } from './ledger-api';

// 登錄收租（#1042，規格 #1028 R7）。入帳寫進帳務後不能改，所以檢查通過後先開確認視窗，確認前不呼叫 API。
// 押金帳戶規則要先確認時（409），再開一個視窗顯示規則；規則擋下時（422）在表單上方顯示。
// 表單產生的冪等鍵：連點只入帳一次。成功後換新的，失敗時沿用，重試不會重複入帳。
// 平台只記錄款項，不經手款項。

export interface ReceiptDialogProps {
  caseId: string;
  setup: LedgerSetup;
  accounts: readonly AccountOption[];
  onDone: (message: string) => Promise<void>;
}

const newKey = () => `form-${crypto.randomUUID()}`;
// 預設帳戶已停用時不在選項裡，預填了也看不到，所以只預填選得到的
const defaultAccount = (setup: LedgerSetup, accounts: readonly AccountOption[], purpose: ReceiptForm['purpose']) => {
  const id = (purpose === 'rent' ? setup.defaultAccounts?.rentAccountId : setup.defaultAccounts?.depositAccountId) ?? null;
  return id !== null && accounts.some((a) => a.id === id) ? id : null;
};

export default function ReceiptDialog({ caseId, setup, accounts, onDone }: ReceiptDialogProps) {
  const scope = useId();
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [holderText, setHolderText] = useState<string | null>(null);
  const [form, setForm] = useState<ReceiptForm>(() => emptyReceiptForm(todayInTaipei(), defaultAccount(setup, accounts, 'rent')));
  const [file, setFile] = useState<File | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ text: string; renewalCaseId?: string } | null>(null);
  const [key, setKey] = useState(newKey);
  const today = todayInTaipei();
  const errors = submitted ? validateReceipt(form, today) : {};
  // 內容改了就換冪等鍵：同一個鍵配不同內容，伺服器會回衝突。沒改內容的重送沿用鍵，不會重複入帳
  const set = (name: 'amount' | 'valueDate' | 'paymentAccountId') => (value: string) => {
    setKey(newKey());
    setForm((f) => ({ ...f, [name]: value }));
  };

  const reset = () => {
    setKey(newKey());
    setForm(emptyReceiptForm(todayInTaipei(), defaultAccount(setup, accounts, 'rent')));
    setFile(null);
    setSubmitted(false);
    setFailure(null);
    setConfirmOpen(false);
    setHolderText(null);
  };
  const changeOpen = (next: boolean) => {
    reset();
    setOpen(next);
  };

  const changePurpose = (value: string) => {
    setKey(newKey());
    const purpose = value === 'security_deposit' ? 'security_deposit' : 'rent';
    // 租金與押金的預設帳戶可能不同，換用途時重新預填
    setForm((f) => ({ ...f, purpose, paymentAccountId: defaultAccount(setup, accounts, purpose) ?? '' }));
  };

  const onAsk = () => {
    setSubmitted(true);
    setFailure(null);
    const first = firstReceiptError(validateReceipt(form, today));
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setConfirmOpen(true);
  };

  const onSend = async (acknowledge: boolean) => {
    if (busy) return;
    setBusy(true);
    const result = await postReceipt(caseId, toReceiptFormData(form, key, file, acknowledge));
    setBusy(false);
    setConfirmOpen(false);
    if (result.ok) {
      setKey(newKey());
      const text = (result.data.duplicate ? '這筆收租已登錄過，沒有重複入帳。' : '') + receiptSuccessText(result.data) + (result.data.evidenceReused ? '。這份證明檔已用在另一筆入帳，請確認沒有重複登錄' : '');
      changeOpen(false);
      await onDone(text);
      return;
    }
    if (result.kind === 'holder_ack') {
      setHolderText(result.text);
      return;
    }
    setFailure(result.kind === 'error' ? { text: result.message, renewalCaseId: result.renewalCaseId } : { text: `這個收款帳戶不能收取這個案件的押金。${result.text}` });
  };

  const accountOptions = accounts.map((a) => ({ value: a.id, label: `${a.name}（${a.isCash ? '現金收取' : (HOLDER_KIND_LABELS as Record<string, string>)[a.holderKind] ?? a.holderKind}）` }));
  const expected = setup.depositLedger?.expectedAmount ?? 0;
  const amountHint =
    form.purpose === 'rent'
      ? '預設配給最舊的未足額期別，超過的部分記為預收租金。'
      : `約定 ${money(expected)}，累計已收 ${money(setup.depositCollected)}。`;

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && changeOpen(next)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">登錄收租</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>登錄收租</DialogTitle>
          <DialogDescription>登錄承租人已匯入或交付的款項。金額以銀行紀錄為準，平台只記錄，不經手款項。</DialogDescription>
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
              <AlertDescription className="break-words">
                <p>{failure.text}</p>
                {failure.renewalCaseId && <RenewalCaseLink caseId={failure.renewalCaseId} />}
              </AlertDescription>
            </Alert>
          )}
          <SelectRow
            scope={scope}
            name="purpose"
            label="用途"
            required
            value={form.purpose}
            options={[
              { value: 'rent', label: RECEIPT_PURPOSE_LABELS.rent },
              { value: 'security_deposit', label: RECEIPT_PURPOSE_LABELS.security_deposit },
            ]}
            onChange={changePurpose}
          />
          <TextRow scope={scope} name="amount" label="金額（新台幣元）" required inputMode="numeric" hint={amountHint} value={form.amount} error={errors.amount} onChange={set('amount')} />
          <TextRow scope={scope} name="valueDate" label="入帳日" required type="date" value={form.valueDate} error={errors.valueDate} onChange={set('valueDate')} />
          <SelectRow
            scope={scope}
            name="paymentAccountId"
            label="收款帳戶"
            required
            value={form.paymentAccountId}
            error={errors.paymentAccountId}
            options={accountOptions}
            hint={accounts.length === 0 ? '還沒有收款帳戶，請先到收款帳戶頁新增' : undefined}
            onChange={set('paymentAccountId')}
          />
          <Field>
            <FieldLabel htmlFor={fieldId(scope, 'evidence')}>證明檔（選填）</FieldLabel>
            <Input
              id={fieldId(scope, 'evidence')}
              name="evidence"
              type="file"
              accept=".pdf,.jpg,.jpeg,.png"
              {...errorProps(false, errorId(scope, 'evidence'))}
              onChange={(e) => {
                setKey(newKey());
                setFile(e.target.files?.[0] ?? null);
              }}
            />
            <FieldDescription>匯款單或收據，PDF、JPEG 或 PNG，5 MB 以內。</FieldDescription>
          </Field>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>
            取消
          </Button>
          <Button type="submit" form={`${scope}-form`} disabled={busy}>
            登錄
          </Button>
        </DialogFooter>
        <AlertDialog open={confirmOpen} onOpenChange={(next) => !busy && setConfirmOpen(next)}>
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>確定登錄這筆收租？</AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                {RECEIPT_PURPOSE_LABELS[form.purpose]} {money(Number(form.amount) || 0)}，入帳日 {form.valueDate}。登錄後不能修改，只能由有權限的人沖銷並附原因。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>返回修改</AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                aria-busy={busy}
                onClick={(e) => {
                  e.preventDefault();
                  void onSend(false);
                }}
              >
                確認登錄
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <AlertDialog open={holderText !== null} onOpenChange={(next) => !busy && !next && setHolderText(null)}>
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>確認押金的收款帳戶持有人</AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                {holderText} {RECEIPT_HOLDER_CONFIRM_NOTE}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>返回修改</AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                aria-busy={busy}
                onClick={(e) => {
                  e.preventDefault();
                  setHolderText(null);
                  void onSend(true);
                }}
              >
                確認並登錄
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
