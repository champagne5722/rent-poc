'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { EMPTY_SIDEBAR, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import type { ShellPreviewData } from '@/components/reui/showcase/ShellPreview';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/official/ui/alert-dialog';
import { Button } from '@/components/reui/official/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';
import { Skeleton } from '@/components/reui/official/ui/skeleton';
import { Spinner } from '@/components/reui/official/ui/spinner';
import { shouldGuardLinkClick } from '@/lib/leave-guard';
import FormFields, { fieldId } from './FormFields';
import { blurValue, changeValue, firstErrorName, formErrors, isDirty, recheckErrors, settleSubmit, type FormGroupDef, type FormValues } from './form-fields';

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

/** 表單上方的清單（#1468，例如草稿的「送簽前還差」）：每一項連到那一欄，按下焦點移到那一欄。沒有項目時寫 empty。 */
export interface FormChecklist {
  title: string;
  empty: string;
  items: readonly { key: string; text: string; field: string }[];
}

/** 自動存檔（#1468，草稿續編）：改了之後等一下就存，狀態寫在頁首下方。存失敗時保留內容，離開前仍要確認。 */
export interface FormAutosave {
  /** 回 true 是存好了。 */
  run: (values: FormValues) => Promise<boolean>;
  text: { idle: string; dirty: string; saving: string; saved: string; failed: string };
  /** 打開時就是存檔失敗（原型的狀況）。 */
  startFailed?: boolean;
  /** 停手多久之後存，毫秒。預設 800。 */
  delayMs?: number;
}

/** 整頁的狀態（#1468）：載入中的骨架順序和載入後相同；載入失敗寫原因與重試。 */
export type FormPageState = { kind: 'loading' } | { kind: 'error'; text: string; retry: { label: string; href: string } };

export interface DashboardFormTemplateProps {
  title: string;
  groups: readonly FormGroupDef[];
  initialValues: FormValues;
  /** 算「有沒有未送出的內容」的基準。沒寫時是 initialValues；原型打開時已帶入內容的狀況，傳表單原本的預設值。 */
  pristineValues?: FormValues;
  /** 送出。沒有送出的表單（自動存檔的草稿）不寫，按鈕列只有 done 與 cancel。 */
  submit?: { label: string; run: (values: FormValues) => Promise<FormSubmitResult> };
  /** 沒有送出時，按鈕列的主要動作：連到下一頁，網址依目前的值決定。 */
  done?: { label: string; href: (values: FormValues) => string };
  cancel?: { label: string; href: string };
  autosave?: FormAutosave;
  checklist?: (values: FormValues) => FormChecklist;
  /** 頁面很長時（#1468），清單之下列出每一組的小標題當作本頁的錨點連結。值是這一列給報讀器的名稱。 */
  sectionLinks?: string;
  /** 清單與段落連結排在這一組之後（#1468：第一個可操作的項目必須是簽署方式）。沒寫時排在所有欄位之前。 */
  checklistAfter?: string;
  state?: FormPageState;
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

function Checklist({ list, onPick }: { list: FormChecklist; onPick: (name: string) => void }) {
  return (
    <Alert data-slot="form-checklist" role="region" aria-label={list.title}>
      <AlertTitle>{list.title}</AlertTitle>
      <AlertDescription>
        {list.items.length === 0 ? (
          <p>{list.empty}</p>
        ) : (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {list.items.map((item) => (
              <li key={item.key} className="break-words">
                <Button
                  variant="link"
                  className="h-auto p-0 text-left whitespace-normal"
                  type="button"
                  onClick={() => onPick(item.field)}
                >
                  {item.text}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </AlertDescription>
    </Alert>
  );
}

export default function DashboardFormTemplate({ title, groups, initialValues, pristineValues = initialValues, submit, done, cancel, autosave, checklist, sectionLinks, checklistAfter, state, leave, start = {}, unavailable, notice, shell, account, parent, banner, idPrefix = 'form' }: DashboardFormTemplateProps) {
  const router = useRouter();
  const [values, setValues] = useState<FormValues>(initialValues);
  // 自動存檔：最後存好的值是「沒有未存的內容」的基準
  const [savedValues, setSavedValues] = useState<FormValues>(pristineValues);
  // 最後一次存檔的結果。「還沒儲存」不另存一份：有和最後存好的值不同的內容就是（見 saveShown）
  const [save, setSave] = useState<'idle' | 'saving' | 'saved' | 'failed'>(autosave?.startFailed ? 'failed' : 'idle');
  const [errors, setErrors] = useState<Record<string, string>>(() => (start.showErrors ? formErrors(groups, initialValues) : {}));
  const [submitting, setSubmitting] = useState(start.submitting ?? false);
  const [failure, setFailure] = useState<string | null>(start.failure ?? null);
  // 每次送出失敗加一：原因相同時也再移一次焦點。打開時就帶著失敗的狀況（原型）不移焦點
  const [failureCount, setFailureCount] = useState(0);
  const failureRef = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  // 已經送出成功或確認要離開：不再攔
  const [finished, setFinished] = useState(false);
  const guard = isDirty(autosave ? savedValues : pristineValues, values) && !finished;
  const unsaved = isDirty(savedValues, values);
  // 存檔失敗與存檔中照實寫；否則有未存的內容是「還沒儲存」
  const saveShown = save === 'failed' || save === 'saving' ? save : unsaved ? 'dirty' : save;

  // 自動存檔：停手 800 毫秒後存。存失敗留著「儲存失敗」，下一次改動再試
  useEffect(() => {
    if (!autosave || !isDirty(savedValues, values)) return;
    const timer = setTimeout(() => {
      setSave('saving');
      void autosave.run(values).then((ok) => {
        setSave(ok ? 'saved' : 'failed');
        if (ok) setSavedValues(values);
      });
    }, autosave.delayMs ?? 800);
    return () => clearTimeout(timer);
  }, [autosave, savedValues, values]);

  // 從別頁的連結帶著欄位的錨點進來（例如「送簽前還差」），焦點移到那一欄
  useEffect(() => {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    if (hash) document.getElementById(hash)?.focus({ preventScroll: false });
  }, []);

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
    setValues((prev) => changeValue(groups, prev, name, value));
  };

  // 離開欄位時檢查那一欄；成對的欄位已經顯示過錯誤時一起重新檢查
  const onBlur = (name: string) => {
    const next = changeValue(groups, values, name, blurValue(groups, name, values[name] ?? ''));
    setValues(next);
    setErrors((prev) => recheckErrors(groups, prev, name, next));
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || !submit) return;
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
          {autosave && !unavailable && !state && (
            <p role="status" aria-live="polite" data-slot="form-save-status" data-save={saveShown} className={saveShown === 'failed' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
              {autosave.text[saveShown]}
            </p>
          )}
        </div>
        {state?.kind === 'loading' ? (
          <div className="flex flex-col gap-6" aria-busy="true">
            <div role="progressbar" aria-label="載入中" className="sr-only" />
            {/* 順序和載入後相同：清單、每一組的小標題與欄位、按鈕列 */}
            {checklist && <Skeleton className="h-20" />}
            {groups.slice(0, 3).map((group) => (
              <div key={group.id} className="flex flex-col gap-3">
                <Skeleton className="h-5 w-1/4" />
                <Skeleton className="h-9" />
                <Skeleton className="h-9" />
              </div>
            ))}
            <Skeleton className="h-9 w-40" />
          </div>
        ) : state?.kind === 'error' ? (
          <Empty role="alert">
            <EmptyHeader>
              <EmptyDescription>{state.text}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button asChild variant="outline">
                <Link href={state.retry.href}>{state.retry.label}</Link>
              </Button>
            </EmptyContent>
          </Empty>
        ) : unavailable ? (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>{unavailable}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <form noValidate aria-label={title} onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
            {(() => {
              const split = checklistAfter ? groups.findIndex((group) => group.id === checklistAfter) + 1 : 0;
              const fields = (part: readonly FormGroupDef[]) => part.length > 0 && <FormFields idPrefix={idPrefix} groups={part} values={values} errors={errors} onChange={onChange} onBlur={onBlur} />;
              return (
                <>
                  {fields(groups.slice(0, split))}
                  {checklist && <Checklist list={checklist(values)} onPick={focusField} />}
                  {sectionLinks && (
                    <nav aria-label={sectionLinks} data-slot="form-section-links">
                      <ul className="flex flex-wrap gap-x-4 gap-y-1">
                        {groups
                          .filter((group) => group.title)
                          .map((group) => (
                            <li key={group.id}>
                              <Button asChild variant="link" className="h-auto p-0">
                                <a href={`#${fieldId(idPrefix, `group-${group.id}`)}`}>{group.title}</a>
                              </Button>
                            </li>
                          ))}
                      </ul>
                    </nav>
                  )}
                  {fields(groups.slice(split))}
                </>
              );
            })()}
            <div role="status" aria-live="polite" className="empty:hidden">
              {failure && (
                <Alert ref={failureRef} tabIndex={-1} variant="destructive" role="note" className="outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <AlertTitle>{failure}</AlertTitle>
                </Alert>
              )}
            </div>
            <div data-slot="form-actions" className="flex flex-wrap gap-2">
              {submit && (
                <Button type="submit" disabled={submitting} aria-busy={submitting || undefined}>
                  {submitting && <Spinner data-icon="inline-start" aria-label={submit.label} aria-hidden />}
                  {submit.label}
                </Button>
              )}
              {done && (
                <Button asChild variant="outline">
                  <Link href={done.href(values)}>{done.label}</Link>
                </Button>
              )}
              {cancel && (
                <Button asChild variant="outline">
                  <Link href={cancel.href}>{cancel.label}</Link>
                </Button>
              )}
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
