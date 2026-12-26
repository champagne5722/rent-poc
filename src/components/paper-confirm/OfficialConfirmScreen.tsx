'use client';

import { useEffect, useRef } from 'react';
import { CircleAlertIcon } from 'lucide-react';
import BusyIcon from '@/components/auth/BusyIcon';
import {
  focusOnMount,
  OfficialDoneScreen,
  OfficialFailedScreen,
  OfficialFrame,
  OfficialInvalidScreen,
  OfficialLoadingScreen,
  OfficialTitle,
  TOUCH_TARGET,
} from '@/components/public-confirm/OfficialScreens';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/reui/official/ui/card';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Field, FieldDescription, FieldLabel, FieldTitle } from '@/components/reui/official/ui/field';
import { Textarea } from '@/components/reui/official/ui/textarea';
import {
  ACKNOWLEDGE_LABEL,
  CONFIRM_BUTTON_LABEL,
  CONFIRM_TEXT,
  DECLINE_BUTTON_LABEL,
  DONE_TITLES,
  formatSignedOn,
  gateHint,
  REASON_MAX_LENGTH,
  reasonCount,
  reasonLabel,
  reviewPrompt,
  SCAN_UNAVAILABLE_HINT,
  seatLine,
} from '@/lib/paper-signing/screen-texts';
import { FRAME_TEXT } from '@/lib/public-confirm/frame-texts';
import type { ConfirmationView } from './api';
import type { AnswerError, Review, ScreenHandlers, ScreenState } from './screen-types';

// 紙本簽署的公開確認頁畫面（MIL-250 畫面段乙，spec MIL-207，ADR-0032），官方元件的版本（#1537，ADR-0121 決議 3）。簽署人從信件或簡訊的連結進來，用手機確認紙本契約是不是自己簽的，不用登入。
// 正式頁（ConfirmPage.tsx）與展示站的原型（PrototypeFlow.tsx）用同一個畫面元件：吃同一份 ScreenState 與 ScreenHandlers（screen-types.ts），狀態轉移用 state.ts 的 confirmReducer，句子、順序與標籤在 screen-texts.ts。
// 這個檔案只畫畫面，不呼叫 API，也不持有狀態。
// 畫面只有五種：載入、有效、無效、送出後、錯誤。
// 手機優先：單欄，點擊目標至少 44 px（按鈕 min-h-11，核取方塊整列，掃描檔連結）。一頁一個主角：「這是我簽的契約」是主要按鈕，另一個是次要。
// 欄位有標籤；錯誤訊息用 aria-describedby 關聯到按鈕與欄位；換步驟時焦點移到新標題；只用鍵盤能走完。
// 不顯示：物件是否在平台、合約或物件的編號、別的對方的資料、連結的期限。
// 用詞：用「確認」，不用「電子簽署」，不宣稱確認有電子簽章的效力（ADR-0032 決議 3）。

const ACK_ID = 'paper-confirm-acknowledge';
// 核取方塊是 <button role="checkbox">，axe 的 button-name 認不得外層 <label> 給的名稱：用 aria-labelledby 指到標題文字
const ACK_TITLE_ID = 'paper-confirm-acknowledge-title';
const GATE_HINT_ID = 'paper-confirm-gate-hint';
const REASON_ID = 'paper-confirm-reason';
const REASON_COUNT_ID = 'paper-confirm-reason-count';
const ERROR_ID = 'paper-confirm-error';

/** 長的公司名、姓名、地址與文件名稱在窄螢幕換行，不撐出橫向捲動。 */
const WRAP = 'min-w-0 break-words';

function ContractSummary({ view }: { view: ConfirmationView }) {
  const address = view.property_address.trim();
  const rows = [
    { key: 'practice', label: CONFIRM_TEXT.practiceLabel, value: view.practice_name },
    { key: 'a', label: view.party_a.title, value: view.party_a.name },
    { key: 'b', label: view.party_b.title, value: view.party_b.name },
    ...(address === '' ? [] : [{ key: 'address', label: CONFIRM_TEXT.addressLabel, value: address }]),
    { key: 'signed', label: CONFIRM_TEXT.signedOnLabel, value: formatSignedOn(view.signed_on) },
  ];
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

function AnswerErrorAlert({ error, onReload }: { error: AnswerError; onReload: () => void }) {
  return (
    <Alert variant="destructive" id={ERROR_ID}>
      <CircleAlertIcon aria-hidden />
      <AlertTitle className={WRAP}>{error.message}</AlertTitle>
      {error.kind === 'stale' && (
        <AlertDescription>
          <Button type="button" variant="outline" className={TOUCH_TARGET} onClick={onReload}>
            {FRAME_TEXT.reload}
          </Button>
        </AlertDescription>
      )}
    </Alert>
  );
}

function ReviewPanel({ view, review, handlers }: { view: ConfirmationView; review: Review; handlers: ScreenHandlers }) {
  const confirming = review.answer === 'confirmed';
  // 送出失敗時，錯誤訊息只關聯到送出鈕。原因欄本身沒有錯，不指向錯誤（frontend-guidance F12）
  const describedBy = review.error ? ERROR_ID : undefined;
  const submitRef = useRef<HTMLButtonElement>(null);
  // 送出失敗（可以再按一次）後，焦點回到送出鈕：送出中按鈕停用，焦點會掉到頁面最上面。鍵盤使用者可以直接再送一次
  const retry = review.error?.kind === 'retry' ? review.error : null;
  useEffect(() => {
    if (retry) submitRef.current?.focus();
  }, [retry]);
  return (
    // 送出用原生的送出按鈕（F14）。原因欄是多行輸入，Enter 是換行，不會送出
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        handlers.onSubmit();
      }}
    >
      <h2 className="text-base font-medium" tabIndex={-1} ref={focusOnMount}>
        {CONFIRM_TEXT.reviewTitle}
      </h2>
      <p className={WRAP}>{reviewPrompt(review.answer)}</p>
      {confirming ? (
        <p className={`${WRAP} rounded-xl border bg-muted p-4 font-medium`}>{view.statement.text}</p>
      ) : (
        <Field>
          <FieldLabel htmlFor={REASON_ID}>{reasonLabel()}</FieldLabel>
          <Textarea
            id={REASON_ID}
            name="reason"
            rows={3}
            maxLength={REASON_MAX_LENGTH}
            value={review.reason}
            disabled={review.submitting}
            aria-describedby={REASON_COUNT_ID}
            onChange={(event) => handlers.onReason(event.target.value)}
          />
          {/* 字數寫成「0 / 200」，用 aria-describedby 關聯到原因欄 */}
          <FieldDescription id={REASON_COUNT_ID} className="text-right">
            {reasonCount(review.reason)}
          </FieldDescription>
        </Field>
      )}
      {review.error && <AnswerErrorAlert error={review.error} onReload={handlers.onReload} />}
      <div className="flex flex-col gap-2">
        <Button ref={submitRef} type="submit" size="lg" className={`${TOUCH_TARGET} w-full`} disabled={review.submitting} aria-busy={review.submitting || undefined} aria-describedby={describedBy}>
          {review.submitting && <BusyIcon />}
          {confirming ? CONFIRM_TEXT.submitConfirm : CONFIRM_TEXT.submitDecline}
        </Button>
        <Button type="button" variant="outline" size="lg" className={`${TOUCH_TARGET} w-full`} disabled={review.submitting} onClick={handlers.onBack}>
          {CONFIRM_TEXT.back}
        </Button>
      </div>
    </form>
  );
}

function ChoicePanel({ view, acknowledged, handlers }: { view: ConfirmationView; acknowledged: boolean; handlers: ScreenHandlers }) {
  const gate = acknowledged ? undefined : GATE_HINT_ID;
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-medium">{CONFIRM_TEXT.choiceTitle}</h2>
      <p className={`${WRAP} rounded-xl border bg-muted p-4 font-medium`}>{view.statement.text}</p>
      <div className="flex flex-col gap-2">
        <Button type="button" size="lg" className={`${TOUCH_TARGET} w-full`} disabled={!acknowledged} aria-describedby={gate} onClick={() => handlers.onStart('confirmed')}>
          {CONFIRM_BUTTON_LABEL}
        </Button>
        <Button type="button" variant="outline" size="lg" className={`${TOUCH_TARGET} w-full`} disabled={!acknowledged} aria-describedby={gate} onClick={() => handlers.onStart('declined')}>
          {DECLINE_BUTTON_LABEL}
        </Button>
      </div>
      {!acknowledged && (
        <p id={GATE_HINT_ID} className="text-sm text-muted-foreground">
          {gateHint()}
        </p>
      )}
    </div>
  );
}

function ReadyScreen({
  scanHref,
  view,
  acknowledged,
  review,
  handlers,
  embedded,
}: {
  scanHref: string;
  view: ConfirmationView;
  acknowledged: boolean;
  review: Review | null;
  handlers: ScreenHandlers;
  embedded?: boolean;
}) {
  return (
    <OfficialFrame embedded={embedded}>
      <Card>
        <CardHeader>
          <OfficialTitle>{view.document_name}</OfficialTitle>
          <CardDescription>{CONFIRM_TEXT.intro}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <ContractSummary view={view} />
          <p className={`${WRAP} font-medium`}>{seatLine(view.seat_title)}</p>

          <section aria-labelledby="paper-confirm-notice-title" className="flex flex-col gap-3">
            <h2 id="paper-confirm-notice-title" className="text-base font-medium">
              {CONFIRM_TEXT.noticeTitle}
            </h2>
            <div className="flex flex-col gap-2 rounded-xl border bg-muted/50 p-4 text-sm">
              {view.notice.paragraphs.map((paragraph, index) => (
                <p key={index} className={WRAP}>
                  {paragraph}
                </p>
              ))}
            </div>
            {/* 整列都是標籤：點文字也能勾選，點擊區至少 44 px 高 */}
            <FieldLabel htmlFor={ACK_ID} className="min-h-11">
              <Field orientation="horizontal" className="items-center">
                <Checkbox id={ACK_ID} name="acknowledge" aria-labelledby={ACK_TITLE_ID} checked={acknowledged} disabled={review !== null} onCheckedChange={(checked) => handlers.onAcknowledge(checked === true)} />
                <FieldTitle id={ACK_TITLE_ID}>{ACKNOWLEDGE_LABEL}</FieldTitle>
              </Field>
            </FieldLabel>
          </section>

          <section aria-labelledby="paper-confirm-scan-title" className="flex flex-col gap-2">
            <h2 id="paper-confirm-scan-title" className="text-base font-medium">
              {CONFIRM_TEXT.scanTitle}
            </h2>
            <div>
              <Button asChild variant="link" className={`${TOUCH_TARGET} px-0 underline`}>
                <a href={scanHref} target="_blank" rel="noopener noreferrer">
                  {CONFIRM_TEXT.scanLink}
                </a>
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">{SCAN_UNAVAILABLE_HINT}</p>
          </section>

          <section aria-label={CONFIRM_TEXT.sectionLabel}>
            {review ? <ReviewPanel view={view} review={review} handlers={handlers} /> : <ChoicePanel view={view} acknowledged={acknowledged} handlers={handlers} />}
          </section>
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}

/**
 * scanHref：契約掃描檔的連結，用新分頁開啟。正式頁傳 scanPath(code)（同網域的相對路徑，碼不會帶到別的網域）。
 * embedded：嵌在別的頁面裡（展示站的原型），不撐滿整個視窗的高度。
 */
export default function OfficialConfirmScreen({ scanHref, state, handlers, embedded = false }: { scanHref: string; state: ScreenState; handlers: ScreenHandlers; embedded?: boolean }) {
  switch (state.phase) {
    case 'loading':
      return <OfficialLoadingScreen embedded={embedded} />;
    case 'invalid':
      return <OfficialInvalidScreen message={state.message} embedded={embedded} />;
    case 'failed':
      return <OfficialFailedScreen onReload={handlers.onReload} embedded={embedded} />;
    case 'done':
      return <OfficialDoneScreen title={DONE_TITLES[state.outcome]} embedded={embedded} />;
    case 'ready':
      return <ReadyScreen scanHref={scanHref} view={state.view} acknowledged={state.acknowledged} review={state.review} handlers={handlers} embedded={embedded} />;
  }
}
