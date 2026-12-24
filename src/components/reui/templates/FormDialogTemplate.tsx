'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Alert, AlertDescription } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/official/ui/dialog';
import { FieldDescription } from '@/components/reui/official/ui/field';
import { Spinner } from '@/components/reui/official/ui/spinner';
import FormFields from './FormFields';
import type { FormGroupDef, FormValues } from './form-fields';

// 對話框的表單（#1354、ADR-0119）：官方的 Dialog，欄位用整頁表單同一份 FormFields，以定義傳入。
// 由上而下：標題與一行說明、欄位、補充說明、擋下的原因與去處、按鈕列（取消在左、送出在右，官方 Dialog 範例的順序）。
// 換一個對話框只換資料：view 依目前的值算出欄位、說明、原因與能不能送出（規則在 @/lib/，例如 design-system/prototype-case-create.ts）。
// 送出前就知道會被擋下時，原因寫在按鈕上方，送出停用；送出中按鈕停用並轉圈；失敗時留在對話框，寫出原因。
// 關閉時清掉這一次的選擇與錯誤，下次打開是乾淨的（和正式的新增案件對話框相同）。

export interface FormNotice {
  message: string;
  /** 去處：可以排除原因的頁。 */
  link?: { label: string; href: string };
  /** 正在讀取：不是錯誤，不用錯誤的樣子。 */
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
  /** 打開對話框的按鈕。 */
  trigger: string;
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
}

export default function FormDialogTemplate({ trigger, idPrefix, defaultOpen = false, closeHref, start, view, submit, cancel }: FormDialogTemplateProps) {
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const [values, setValues] = useState<FormValues>(start.values);
  const [pending, setPending] = useState(start.pending ?? false);
  const [notice, setNotice] = useState<FormNotice | null>(start.notice ?? null);
  const shown = view(values, { pending, notice });

  const changeOpen = (next: boolean) => {
    if (!next) {
      setValues(start.values);
      setPending(false);
      setNotice(null);
      if (closeHref) router.replace(closeHref, { scroll: false });
    }
    setOpen(next);
  };

  const onSubmit = async () => {
    if (!shown.canSubmit || pending) return;
    setPending(true);
    setNotice(null);
    const result = await submit(shown.values);
    if (result.kind === 'done') {
      router.push(result.href);
      return;
    }
    setPending(false);
    setNotice(result.notice);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button>{trigger}</Button>
      </DialogTrigger>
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
            errors={{}}
            disabled={pending}
            onChange={(name, value) => {
              setValues((prev) => ({ ...prev, [name]: value }));
              setNotice(null);
            }}
            onBlur={() => undefined}
          />
          {shown.note && <FieldDescription>{shown.note}</FieldDescription>}
          {shown.notice && (
            <Alert variant={shown.notice.pending ? 'default' : 'destructive'} role={shown.notice.pending ? 'status' : 'alert'}>
              <AlertDescription className="flex flex-col gap-1">
                <p className="break-words">{shown.notice.message}</p>
                {shown.notice.link && (
                  <Link href={shown.notice.link.href} className="font-medium underline underline-offset-4">
                    {shown.notice.link.label}
                  </Link>
                )}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {cancel}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!shown.canSubmit || pending} aria-busy={pending || undefined}>
              {pending && <Spinner data-icon="inline-start" aria-hidden />}
              {shown.submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
