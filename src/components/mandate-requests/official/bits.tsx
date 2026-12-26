import { useEffect, useRef, type FormEvent, type ReactNode, type RefObject } from 'react';
import { CheckCircle2Icon, CircleAlertIcon, CircleDashedIcon, CircleDotIcon, TriangleAlertIcon } from 'lucide-react';
import { WRAP } from '@/components/public-confirm/OfficialScreens';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Badge } from '@/components/reui/official/ui/badge';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import type { OwnerStepsView, OwnerStepState } from '@/lib/mandate-requests/owner-steps';
import { OWNER_STEP_TITLES } from '@/lib/mandate-requests/owner-steps';
import { statusPresentation } from '@/lib/status-presentation';
import type { MandateRequestStatus } from '@/lib/types';
import { SECTION_TEXT, STEP_STATE_TEXT } from './texts';

// 屋主申請連結頁官方版畫面共用的小件（#1538）：段落、提示、狀態標籤、步驟清單。只畫畫面，不呼叫 API。

/**
 * 動作做完（busy 從真變假）、畫面換上新狀態之後，焦點回到原來的按鈕。送出中按鈕停用，焦點會掉到頁面最上面；
 * 動作成功、按鈕不在了，ref 是空的，什麼都不做。
 */
export function useRefocusWhenIdle(busy: boolean, ref: RefObject<HTMLElement | null>): void {
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) ref.current?.focus();
    wasBusy.current = busy;
  }, [busy, ref]);
}

/** 原生表單送出時，按下的那顆送出鈕的 value。不是送出鈕或沒有 value 時回 null。 */
export function submitterValue(event: FormEvent<HTMLFormElement>): string | null {
  return (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') ?? null;
}

/** 一個段落：小標題用 h2，內容用間距分組。用 aria-labelledby 讓讀屏讀得到段落名稱。傳 headingRef 時，標題能用程式移動焦點（tabIndex -1）。 */
export function Section({ id, title, children, headingRef }: { id: string; title: string; children: ReactNode; headingRef?: RefObject<HTMLHeadingElement | null> }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="text-base font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * 提示。預設不宣告任何 role：一個畫面只有一個 polite 區塊（頁面最上方放成功提示的 status），其餘提示不重複宣告。
 * 動作失敗的提示傳 live：用 role="alert"，出現時立刻讀出。
 */
export function Notice({ kind, children, title, live = false, id }: { kind: 'success' | 'info' | 'warning' | 'error'; children?: ReactNode; title: string; live?: boolean; id?: string }) {
  const Icon = kind === 'success' ? CheckCircle2Icon : kind === 'error' ? CircleAlertIcon : TriangleAlertIcon;
  return (
    <Alert id={id} variant={kind === 'error' ? 'destructive' : 'default'} role={live ? 'alert' : undefined}>
      <Icon aria-hidden />
      <AlertTitle className={WRAP}>{title}</AlertTitle>
      {children ? <AlertDescription className={WRAP}>{children}</AlertDescription> : null}
    </Alert>
  );
}

/** 狀態標籤：用 StatusTag（官方的 Badge 加後台的狀態色），文字一定寫出來，不只靠顏色。 */
export function StatusBadge({ status }: { status: MandateRequestStatus }) {
  return <StatusTag status={statusPresentation('mandateRequest', status)} />;
}

const STEP_ICON: Record<OwnerStepState, typeof CircleDotIcon> = {
  finish: CheckCircle2Icon,
  process: CircleDotIcon,
  wait: CircleDashedIcon,
  error: CircleAlertIcon,
};

/** 屋主的三個步驟：有順序的清單，狀態用圖示加文字。位置來自資料段，這裡不判斷任何狀態。業者端不得使用，也不得讀 progress（ADR-0028 決議 1）。 */
export function StepsList({ view }: { view: OwnerStepsView }) {
  return (
    <ol aria-label={SECTION_TEXT.steps} className="flex flex-col gap-3">
      {view.items.map((item) => {
        const Icon = STEP_ICON[item.state];
        return (
          <li key={item.key} className="flex min-w-0 items-start gap-3" aria-current={item.state === 'process' || item.state === 'error' ? 'step' : undefined}>
            <Icon aria-hidden className={`mt-0.5 size-5 shrink-0 ${item.state === 'error' ? 'text-destructive' : item.state === 'wait' ? 'text-muted-foreground' : ''}`} />
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className={`${WRAP} text-sm font-medium`}>{OWNER_STEP_TITLES[item.key]}</p>
              <Badge variant={item.state === 'error' ? 'destructive' : 'outline'}>{STEP_STATE_TEXT[item.state]}</Badge>
              {item.note ? <p className={`${WRAP} text-sm text-muted-foreground`}>{item.note}</p> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
