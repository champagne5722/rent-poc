import type { ReactNode } from 'react';
import { CircleAlertIcon, TriangleAlertIcon } from 'lucide-react';
import { PRODUCT_NAME } from '@/components/auth/product-name';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/reui/official/ui/card';
import { Skeleton } from '@/components/reui/official/ui/skeleton';
import { FRAME_TEXT } from '@/lib/public-confirm/frame-texts';

// 公開確認頁的外殼與固定畫面，官方元件的版本（#1537，ADR-0121 決議 3）。只畫畫面，不呼叫 API，也不持有狀態。
// 三個公開連結頁（紙本簽署確認、代辦確認、轉租同意）共用同一組畫面與同一份文字（src/lib/public-confirm/frame-texts.ts）：載入、連結無法使用、暫時無法開啟、送出後。
// 對方用手機：單欄，寬螢幕時置中並限制寬度；按鈕至少 44 px 高（min-h-11，不用固定高度：A3、C9）。
// 根節點帶 data-official：官方設定的顏色、字型與根字級由 theme-official.css 套上。

/** 元素掛上畫面時，把焦點移進去。步驟換畫面後，讀螢幕的人與鍵盤使用者才會從新內容開始。 */
export const focusOnMount = (node: HTMLElement | null) => node?.focus();

/** 對方用手機：按鈕至少 44 px 高。 */
export const TOUCH_TARGET = 'min-h-11';

/** 長的公司名、姓名、地址與文件名稱在窄螢幕換行，不撐出橫向捲動。 */
export const WRAP = 'min-w-0 break-words';

/** 摘要資料列：窄螢幕標籤在上、值在下，寬螢幕並排。三個公開連結頁共用。 */
export function OfficialRows({ rows }: { rows: { key: string; label: string; value: ReactNode }[] }) {
  return (
    <dl className="flex flex-col rounded-xl border text-sm">
      {rows.map((row) => (
        <div key={row.key} className="flex min-w-0 flex-col gap-0.5 border-b px-4 py-2.5 last:border-b-0 sm:flex-row sm:gap-4">
          <dt className="shrink-0 text-muted-foreground sm:w-28">{row.label}</dt>
          <dd className={WRAP}>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** embedded：嵌在別的頁面裡（展示站的原型），不撐滿整個視窗的高度。 */
export function OfficialFrame({ children, embedded = false }: { children: ReactNode; embedded?: boolean }) {
  return (
    <ReuiRoot data-ds="linear" data-theme="reui" data-official="" className={`flex min-w-0 justify-center bg-background p-4 sm:p-6${embedded ? '' : ' min-h-svh'}`}>
      <main className="flex w-full max-w-xl min-w-0 flex-col gap-4">
        {/* 品牌名稱放在卡片外，用內文字重，不用標題層級，避免跟頁面標題搶 */}
        <p className="text-sm font-medium text-muted-foreground">{PRODUCT_NAME}</p>
        {children}
      </main>
    </ReuiRoot>
  );
}

/** 頁面標題：用原生 h1（frontend-guidance H1、A1）；字級與字重由 CardTitle 決定。長字在窄螢幕換行，不撐出橫向捲動。 */
export function OfficialTitle({ children, focus = false }: { children: ReactNode; focus?: boolean }) {
  return (
    <CardTitle className="text-base font-medium">
      <h1 className="min-w-0 break-words" tabIndex={focus ? -1 : undefined} ref={focus ? focusOnMount : undefined}>
        {children}
      </h1>
    </CardTitle>
  );
}

export function OfficialInvalidScreen({ message, embedded }: { message: string; embedded?: boolean }) {
  return (
    <OfficialFrame embedded={embedded}>
      <Card>
        <CardHeader>
          <OfficialTitle>{FRAME_TEXT.invalidTitle}</OfficialTitle>
        </CardHeader>
        <CardContent>
          <Alert>
            <TriangleAlertIcon aria-hidden />
            <AlertTitle className="min-w-0 break-words">{message}</AlertTitle>
          </Alert>
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}

export function OfficialFailedScreen({ onReload, embedded }: { onReload: () => void; embedded?: boolean }) {
  return (
    <OfficialFrame embedded={embedded}>
      <Card>
        <CardHeader>
          <OfficialTitle>{FRAME_TEXT.failedTitle}</OfficialTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden />
            <AlertTitle>{FRAME_TEXT.failedMessage}</AlertTitle>
          </Alert>
          <div>
            <Button type="button" variant="outline" className={TOUCH_TARGET} onClick={onReload}>
              {FRAME_TEXT.reload}
            </Button>
          </div>
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}

/** 載入中：用 progressbar，不用 live region（frontend-guidance A9）。骨架的位置與有資料時的標題、內容大致對齊。 */
export function OfficialLoadingScreen({ embedded }: { embedded?: boolean }) {
  return (
    <OfficialFrame embedded={embedded}>
      <Card role="progressbar" aria-busy="true" aria-label={FRAME_TEXT.loadingLabel}>
        <CardHeader>
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-full" />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-11 w-full" />
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}

export function OfficialDoneScreen({ title, embedded }: { title: string; embedded?: boolean }) {
  return (
    <OfficialFrame embedded={embedded}>
      <Card role="status">
        <CardHeader>
          <OfficialTitle focus>{title}</OfficialTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm">{FRAME_TEXT.doneHint}</p>
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}
