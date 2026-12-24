'use client';

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Alert, AlertDescription } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/official/ui/dialog';
import { FieldDescription } from '@/components/reui/official/ui/field';
import { Spinner } from '@/components/reui/official/ui/spinner';
import FormFields, { fieldId } from './FormFields';
import { firstErrorName, formErrors, recheckErrors, settleSubmit, type FormGroupDef, type FormValues } from './form-fields';

// 對話框的表單（#1354、ADR-0119）：官方的 Dialog，欄位用整頁表單同一份 FormFields，以定義傳入。
// 由上而下：標題與一行說明、欄位、補充說明、擋下的原因與去處、按鈕列（取消在左、送出在右，官方 Dialog 範例的順序）。
// 換一個對話框只換資料：view 依目前的值算出欄位、說明、原因與能不能送出（規則在 @/lib/，例如 design-system/prototype-case-create.ts）。
// 送出前就知道會被擋下的組合（例如資產還沒核對），原因寫在按鈕上方（官方 Alert；讀取中是 role=progressbar，其他原因是 role=alert），送出停用。
// 還沒填完的必填欄位不停用送出（frontend-guidance F10）：按下送出後欄位顯示錯誤、錯誤關聯到欄位，焦點移到第一個錯的欄位；離開欄位時也檢查那一欄（F8）。
// 送出中按鈕停用並轉圈；失敗時留在對話框，寫出原因，焦點移到那一則原因；送出拋出例外時按鈕也恢復。
// 打開對話框的按鈕由呼叫端傳入（trigger）：它是列表頁的主要動作，放在頁首或工具列，不屬於這個版型。
// 關閉時清掉這一次的選擇與錯誤，下次打開是乾淨的（和正式的新增案件對話框相同）。

export interface FormNotice {
  message: string;
  /** 去處：可以排除原因的頁。 */
  link?: { label: string; href: string };
  /** 有值時畫出重試鈕（需要呼叫端給 onRetry）。 */
  retryLabel?: string;
  /** 讀取中：不是錯誤，用一般樣式；不是 live region，用 role=progressbar 表示載入中（frontend-guidance A9）。 */
  pending?: boolean;
}

export interface FormDialogView {
  title: string;
  description?: string;
  groups: readonly FormGroupDef[];
  /** 畫面上的值（例如選項不在清單時改成第一個）。 */
  values: FormValues;
  /** 欄位下方的補充說明。 */
  note?: string;
  notice: FormNotice | null;
  submitLabel: string;
  canSubmit: boolean;
}

export type FormDialogResult = { kind: 'done'; href: string } | { kind: 'failed'; notice: FormNotice };

export interface FormDialogTemplateProps {
  /** 打開對話框的按鈕（呼叫端的元素，例如列表頁的主要動作）。 */
  trigger: ReactNode;
  idPrefix: string;
  /** 一進來就打開（例如網址直接指到對話框）。 */
  defaultOpen?: boolean;
  /** 關上之後要換到的網址（一進來就打開時，關上回到原本的頁）。 */
  closeHref?: string;
  /** 打開時的樣子。原型用來切換狀況：已選好的值、送出中、送出後的原因。 */
  start: { values: FormValues; pending?: boolean; notice?: FormNotice | null };
  /** 每次值改變時重算的樣子。 */
  view: (values: FormValues, state: { pending: boolean; notice: FormNotice | null }) => FormDialogView;
  submit: (values: FormValues) => Promise<FormDialogResult>;
  cancel: string;
  /** 打開或關上時通知呼叫端（例如正式頁在打開時讀資料、關上時清掉讀過的資料）。 */
  onOpenChange?: (open: boolean) => void;
  /** 值改變時通知呼叫端（例如選了資產後，正式頁去讀這件資產的資料）。 */
  onValuesChange?: (values: FormValues) => void;
  /** 原因帶 retryLabel 時，按重試鈕要做的事（例如重讀這件資產的資料）。 */
  onRetry?: () => void;
}

/** 對話框的原因框：讀取中是一般樣式加 role=progressbar（不播報，A9），其他原因是錯誤（官方 Alert 的 destructive，role=alert）。 */
export function FormDialogNotice({ notice, onRetry, ref }: { notice: FormNotice; onRetry?: () => void; ref?: Ref<HTMLDivElement> }) {
  return (
    <Alert ref={ref} tabIndex={-1} role={notice.pending ? 'progressbar' : 'alert'} aria-label={notice.pending ? notice.message : undefined} aria-busy={notice.pending || undefined} variant={notice.pending ? 'default' : 'destructive'} className="outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <AlertDescription className="flex flex-col gap-1">
        <p className="break-words">{notice.message}</p>
        {notice.retryLabel && onRetry && (
          <Button type="button" size="sm" variant="outline" className="self-start" onClick={onRetry}>
            {notice.retryLabel}
          </Button>
        )}
        {notice.link && (
          <Link href={notice.link.href} className="font-medium underline underline-offset-4">
            {notice.link.label}
          </Link>
        )}
      </AlertDescription>
    </Alert>
  );
}

export default function FormDialogTemplate({ trigger, idPrefix, defaultOpen = false, closeHref, start, view, submit, cancel, onOpenChange, onValuesChange, onRetry }: FormDialogTemplateProps) {
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const [values, setValues] = useState<FormValues>(start.values);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(start.pending ?? false);
  const [notice, setNotice] = useState<FormNotice | null>(start.notice ?? null);
  // 每次送出失敗加一：原因相同時也再移一次焦點。打開時就帶著原因的狀況（原型）不移焦點
  const [failureCount, setFailureCount] = useState(0);
  const noticeRef = useRef<HTMLDivElement>(null);
  const shown = view(values, { pending, notice });

  useEffect(() => {
    if (failureCount > 0) noticeRef.current?.focus();
  }, [failureCount]);

  useEffect(() => {
    onValuesChange?.(values);
  }, [values, onValuesChange]);

  const changeOpen = (next: boolean) => {
    if (!next) {
      setValues(start.values);
      setErrors({});
      setPending(false);
      setNotice(null);
      if (closeHref) router.replace(closeHref, { scroll: false });
    }
    setOpen(next);
    onOpenChange?.(next);
  };

  const onSubmit = async () => {
    // 送出前就知道會被擋下的組合，按鈕是停用的；這裡只是保險
    if (!shown.canSubmit || pending) return;
    const found = formErrors(shown.groups, shown.values);
    setErrors(found);
    const first = firstErrorName(shown.groups, found);
    if (first) {
      document.getElementById(fieldId(idPrefix, first))?.focus();
      return;
    }
    setPending(true);
    setNotice(null);
    await settleSubmit(
      () => submit(shown.values),
      (result) => {
        if (result?.kind === 'done') {
          router.push(result.href);
          return;
        }
        setPending(false);
        setNotice(result?.notice ?? null);
        setFailureCount((n) => n + 1);
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{shown.title}</DialogTitle>
          {shown.description && <DialogDescription>{shown.description}</DialogDescription>}
        </DialogHeader>
        <form
          noValidate
          aria-label={shown.title}
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmit();
          }}
        >
          <FormFields
            idPrefix={idPrefix}
            groups={shown.groups}
            values={shown.values}
            errors={errors}
            disabled={pending}
            onChange={(name, value) => {
              setValues((prev) => ({ ...prev, [name]: value }));
              setNotice(null);
              // 輸入中只清除已經出現而且改好的錯誤，不提早出新的錯誤（F8）
              setErrors((prev) => {
                if (prev[name] === undefined || value.trim() === '') return prev;
                const rest = { ...prev };
                delete rest[name];
                return rest;
              });
            }}
            onBlur={(name) => setErrors((prev) => recheckErrors(shown.groups, prev, name, shown.values))}
          />
          {shown.note && <FieldDescription>{shown.note}</FieldDescription>}
          {shown.notice && <FormDialogNotice ref={noticeRef} notice={shown.notice} onRetry={onRetry} />}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {cancel}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!shown.canSubmit || pending} aria-busy={pending || undefined}>
              {pending && <Spinner data-icon="inline-start" aria-label={shown.submitLabel} aria-hidden />}
              {shown.submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
