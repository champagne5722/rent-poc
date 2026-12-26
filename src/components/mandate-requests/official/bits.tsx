import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { CheckCircle2Icon, CircleAlertIcon, CircleDashedIcon, CircleDotIcon, TriangleAlertIcon } from 'lucide-react';
import { WRAP } from '@/components/public-confirm/OfficialScreens';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Badge } from '@/components/reui/official/ui/badge';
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

/** 一個段落：小標題用 h2，內容用間距分組。用 aria-labelledby 讓讀屏讀得到段落名稱。 */
export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-base font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** 成功與狀態訊息用 role="status"（polite），失敗與錯誤用 role="alert"。已經放在一直在頁面上的 status 或 alert 區塊裡的提示，傳 live={false}，不重複宣告。 */
export function Notice({ kind, children, title, live = true }: { kind: 'success' | 'info' | 'warning' | 'error'; children?: ReactNode; title: string; live?: boolean }) {
  const Icon = kind === 'success' ? CheckCircle2Icon : kind === 'error' ? CircleAlertIcon : TriangleAlertIcon;
  return (
    <Alert variant={kind === 'error' ? 'destructive' : 'default'} role={live ? (kind === 'error' ? 'alert' : 'status') : undefined}>
      <Icon aria-hidden />
      <AlertTitle className={WRAP}>{title}</AlertTitle>
      {children ? <AlertDescription className={WRAP}>{children}</AlertDescription> : null}
    </Alert>
  );
}

/** 狀態標籤：文字一定寫出來，不只靠顏色。 */
export function StatusBadge({ status }: { status: MandateRequestStatus }) {
  const { label, tone } = statusPresentation('mandateRequest', status);
  return <Badge variant={tone === 'error' ? 'destructive' : tone === 'success' ? 'default' : 'secondary'}>{label}</Badge>;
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
