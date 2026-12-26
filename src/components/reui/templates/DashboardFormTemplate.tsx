'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { EMPTY_SIDEBAR, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import type { ShellPreviewData } from '@/components/reui/blocks/sidebar-07/shell-data';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/official/ui/alert-dialog';
import { Button } from '@/components/reui/official/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';
import { Spinner } from '@/components/reui/official/ui/spinner';
import { shouldGuardLinkClick } from '@/lib/leave-guard';
import FormFields, { fieldId } from './FormFields';
import { blurValue, changeValue, fieldError, firstErrorName, formErrors, isDirty, recheckErrors, resolve, settleSubmit, type Dynamic, type FormGroupDef, type FormValues } from './form-fields';

// 表單頁的版型（#1354、ADR-0119）：和 DashboardListTemplate、DashboardDetailTemplate 同一層，外框是官方的 sidebar-07。
// 由上而下：頁首（標題）、欄位（FormFields，以定義傳入）、送出失敗的原因、按鈕列（送出在左、取消在右，backoffice-ui 的表單規則）。
// 換一頁表單只換資料：欄位定義、一開始的值、送出要做的事、取消去哪裡。
// 檢查照正式頁：離開欄位時檢查那一欄，送出時檢查全部，被擋下時焦點移到第一個錯的欄位。
// 送出中按鈕停用並轉圈，不能重複送出。失敗時欄位保留，原因寫在按鈕上方，焦點移到那一則原因（按鈕停用時焦點會掉到 body，所以失敗後要有去處）。
// 成功時換到下一頁（送出要做的事回傳網址）。送出拋出例外時按鈕也恢復（settleSubmit）。
// 有未送出的內容時離開這一頁（站內連結、取消、重新整理或關閉分頁）先確認。

export type FormSubmitResult = { kind: 'done'; href: string } | { kind: 'failed'; message: string };

export interface LeaveConfirmText {
  title: string;
  description: string;
  confirm: string;
  cancel: string;
}

export interface DashboardFormTemplateProps {
  title: string;
  groups: readonly FormGroupDef[];
  initialValues: FormValues;
  /** 算「有沒有未送出的內容」的基準。沒寫時是 initialValues；原型打開時已帶入內容的狀況，傳表單原本的預設值。 */
  pristineValues?: FormValues;
  submit: { /** 按鈕的字。會跟著填的內容變時寫成函式。 */ label: Dynamic<string>; run: (values: FormValues) => Promise<FormSubmitResult> };
  cancel: { label: string; href: string };
  leave: LeaveConfirmText;
  /** 打開時的樣子（原型用來切換狀況）：已按過送出而有欄位錯誤、送出中、送出失敗的原因。 */
  start?: { showErrors?: boolean; submitting?: boolean; failure?: string };
  /** 這個身分不能做這件事：保留頁首，內容換成原因，不放動作。 */
  unavailable?: string;
  /** 沒有權限開這一頁（展示站的身分）：有這一項時不顯示任何資料。 */
  notice?: string;
  shell: ShellPreviewData;
  account?: AccountActions;
  parent: { label: string; href: string };
  banner?: ReactNode;
  /** 欄位 id 的前綴。 */
  idPrefix?: string;
}

export default function DashboardFormTemplate({ title, groups, initialValues, pristineValues = initialValues, submit, cancel, leave, start = {}, unavailable, notice, shell, account, parent, banner, idPrefix = 'form' }: DashboardFormTemplateProps) {
  const router = useRouter();
  const [values, setValues] = useState<FormValues>(initialValues);
  const [errors, setErrors] = useState<Record<string, string>>(() => (start.showErrors ? formErrors(groups, initialValues) : {}));
  const [submitting, setSubmitting] = useState(start.submitting ?? false);
  const [failure, setFailure] = useState<string | null>(start.failure ?? null);
  // 每次送出失敗加一：原因相同時也再移一次焦點。打開時就帶著失敗的狀況（原型）不移焦點
  const [failureCount, setFailureCount] = useState(0);
  const failureRef = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  // 已經送出成功或確認要離開：不再攔
  const [finished, setFinished] = useState(false);
  const guard = isDirty(pristineValues, values) && !finished;

  // 重新整理或關閉分頁：瀏覽器自己的確認
  useEffect(() => {
    if (!guard) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [guard]);

  // 站內連結（側欄、麵包屑、取消）：先攔下來問。按修飾鍵或中鍵是要在新分頁開，這一頁還在，不攔
  useEffect(() => {
    if (!guard) return;
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank' || !shouldGuardLinkClick(event)) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaving(`${url.pathname}${url.search}${url.hash}`);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [guard]);

  useEffect(() => {
    if (failureCount > 0) failureRef.current?.focus();
  }, [failureCount]);

  const focusField = (name: string) => {
    const el = document.getElementById(fieldId(idPrefix, name));
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'center' });
  };

  const onChange = (name: string, value: string) => {
    const next = changeValue(groups, values, name, value);
    setValues((prev) => changeValue(groups, prev, name, value));
    // 改好了就馬上拿掉已經顯示的錯誤，不等離開欄位：離開欄位才拿掉時，下面的按鈕會在按下的瞬間往上移，那一下就按空了
    setErrors((prev) => (Object.keys(prev).length === 0 ? prev : Object.fromEntries(Object.entries(prev).filter(([field]) => fieldError(groups, field, next) !== null))));
  };

  // 離開欄位時檢查那一欄；成對的欄位已經顯示過錯誤時一起重新檢查
  const onBlur = (name: string) => {
    const next = changeValue(groups, values, name, blurValue(groups, name, values[name] ?? ''));
    setValues(next);
    setErrors((prev) => recheckErrors(groups, prev, name, next));
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const found = formErrors(groups, values);
    setErrors(found);
    const first = firstErrorName(groups, found);
    if (first) {
      focusField(first);
      return;
    }
    setFailure(null);
    setSubmitting(true);
    await settleSubmit(
      () => submit.run(values),
      (result) => {
        if (result?.kind === 'done') {
          setFinished(true);
          router.push(result.href);
          return;
        }
        setSubmitting(false);
        setFailure(result?.message ?? null);
        setFailureCount((n) => n + 1);
      },
    );
  };

  const submitLabel = resolve(submit.label, values);

  if (notice) {
    return (
      <PageShell sidebar={EMPTY_SIDEBAR} parent={parent} title={title} template="form">
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </PageShell>
    );
  }

  return (
    <PageShell sidebar={sidebarFromPreview(shell, account)} parent={parent} title={title} template="form">
      <div className="@container/main flex w-full max-w-3xl flex-1 flex-col gap-6">
        {banner}
        <div data-slot="page-heading" className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        </div>
        {unavailable ? (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>{unavailable}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <form noValidate aria-label={title} onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
            <FormFields idPrefix={idPrefix} groups={groups} values={values} errors={errors} onChange={onChange} onBlur={onBlur} />
            <div role="status" aria-live="polite" className="empty:hidden">
              {failure && (
                <Alert ref={failureRef} tabIndex={-1} variant="destructive" role="note" className="outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <AlertTitle>{failure}</AlertTitle>
                </Alert>
              )}
            </div>
            <div data-slot="form-actions" className="flex flex-wrap gap-2">
              <Button type="submit" disabled={submitting} aria-busy={submitting || undefined}>
                {submitting && <Spinner data-icon="inline-start" aria-label={submitLabel} aria-hidden />}
                {submitLabel}
              </Button>
              <Button asChild variant="outline">
                <Link href={cancel.href}>{cancel.label}</Link>
              </Button>
            </div>
          </form>
        )}
      </div>
      <AlertDialog open={leaving !== null} onOpenChange={(open) => !open && setLeaving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{leave.title}</AlertDialogTitle>
            <AlertDialogDescription>{leave.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{leave.cancel}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const href = leaving;
                setFinished(true);
                setLeaving(null);
                if (href) router.push(href);
              }}
            >
              {leave.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
