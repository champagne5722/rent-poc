'use client';

import type { FocusEvent, ReactNode } from 'react';
import Link from 'next/link';
import { SendConfirmSummary, SEND_TEXT } from '@/components/contract-doc/SendActions';
import { Button } from '@/components/reui/ui/button';
import { FieldDescription } from '@/components/reui/ui/field';
import { ANNEX_META } from '@/lib/contract-annex/view';
import type { DraftSendSigner } from '@/lib/contract-doc/send-plan';
import { SIGNATURE_ANCHOR, type DraftStep } from '@/lib/contract-draft/spec';
import type { DraftBlocker } from '@/lib/contract-draft/steps';
import { SIGNING_METHOD_TEXT, type SigningMethodChoice } from '@/lib/labels/paper-signing-labels';
import type { PdfPageMap } from '@/lib/pdf-layout';
import type { SeatView } from '@/lib/signature-routing';
import type { SignatureField } from '@/lib/types';
import { SeatSummary } from './SignatureArea';

// 草稿續編裡不是欄位的幾項（步驟引導）：合約附件、簽署方式與簽名框、確認送簽，以及草稿以外狀態的說明。
// 只排版，不打 API。狀態與存檔在 ContractDraftForm，缺項的歸屬在 lib/contract-draft/steps。

const SUBHEAD = 'text-base font-semibold';
const ERROR = 'text-sm font-normal text-destructive';

/** 記下最後聚焦的欄位（停在上次的位置用）。不產生自己的盒子，欄位之間的間距照範本的。 */
export function FocusMemory({ onFocus, children }: { onFocus: (event: FocusEvent<HTMLElement>) => void; children: ReactNode }) {
  return (
    <div onFocusCapture={onFocus} className="contents">
      {children}
    </div>
  );
}

/** 合約預覽與簽名框的容器，也是簽名框缺項連結的錨點。不在「簽署方式與簽名框」那一項時藏起來，但元件仍掛著。 */
export function SignatureRegion({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <section id={SIGNATURE_ANCHOR} tabIndex={-1} hidden={!active} aria-label="合約預覽與簽名框" className="outline-none">
      {children}
    </section>
  );
}

/** 草稿以外的狀態：內容不能再改。 */
export function ReadOnlyNote() {
  return (
    <p role="status" className="font-normal text-muted-foreground">
      這份合約已離開草稿，內容不能再修改。要改內容，請撤回後複製為新草稿。
    </p>
  );
}

/** 包租合約的附件：各自有填寫的頁面，這裡列出還缺幾項與去處。 */
export function AnnexStepView({ contractId, blockers }: { contractId: string; blockers: readonly DraftBlocker[] }) {
  const base = `/contracts/${encodeURIComponent(contractId)}/attachments`;
  return (
    <ul className="border-t">
      {(['condition', 'repair'] as const).map((kind) => {
        const own = blockers.filter((b) => b.href === `${base}/${kind}`);
        const meta = ANNEX_META[kind];
        return (
          <li key={kind} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-1 py-3">
            <div className="min-w-0 flex-1">
              <p>
                {meta.number}　{meta.title}
              </p>
              {own.length > 0 && <p className={ERROR}>缺 {own.length} 項</p>}
            </div>
            <Button asChild variant="outline">
              <Link href={`${base}/${kind}`}>填寫{meta.number}</Link>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

export interface SigningStepViewProps {
  readOnly: boolean;
  method: SigningMethodChoice;
  methodBusy: boolean;
  methodError: string | null;
  onMethod: (method: SigningMethodChoice) => void;
  /** 簽署序列的席位。分流條件算不出序列時是 null，原因在 reason。 */
  seats: readonly SeatView[] | null;
  reason: string;
  sigFields: readonly SignatureField[];
  pageMap: PdfPageMap | null;
}

/** 簽署方式的選擇、每位簽署人的簽名框數，或紙本的列印與簽章說明。PDF 預覽與簽名框（SignatureArea）接在它下面。 */
export function SigningStepView({ readOnly, method, methodBusy, methodError, onMethod, seats, reason, sigFields, pageMap }: SigningStepViewProps) {
  const paper = method === 'paper';
  return (
    <>
      {!readOnly && (
        <fieldset className="flex flex-col gap-2">
          <legend className={SUBHEAD}>{SIGNING_METHOD_TEXT.title}</legend>
          <div role="radiogroup" aria-label={SIGNING_METHOD_TEXT.title} className="mt-2 flex flex-col gap-2">
            {(
              [
                ['online', SIGNING_METHOD_TEXT.online, SIGNING_METHOD_TEXT.onlineHint],
                ['paper', SIGNING_METHOD_TEXT.paper, SIGNING_METHOD_TEXT.paperHint],
              ] as const
            ).map(([value, label, hint]) => (
              <div key={value}>
                <label className="flex min-h-6 cursor-pointer items-center gap-2">
                  <input type="radio" name="signing-method" value={value} checked={method === value} aria-describedby={`signing-method-${value}-hint`} disabled={methodBusy} onChange={() => onMethod(value)} className="size-4 accent-primary" />
                  <span>{label}</span>
                </label>
                <FieldDescription id={`signing-method-${value}-hint`} className="pl-6 font-normal">
                  {hint}
                </FieldDescription>
              </div>
            ))}
          </div>
          {methodError && (
            <p role="alert" className={ERROR}>
              {methodError}
            </p>
          )}
        </fieldset>
      )}
      {paper ? (
        <div className="flex flex-col gap-2 rounded-(--radius-control) border bg-card p-4 font-normal">
          <h2 className="font-medium">{SIGNING_METHOD_TEXT.paperGuideTitle}</h2>
          <p className="text-muted-foreground">{SIGNING_METHOD_TEXT.paperNoFields}下方預覽就是列印的版面。</p>
          <p>{SIGNING_METHOD_TEXT.paperStepsTitle}</p>
          <ol className="list-decimal space-y-0.5 pl-5">
            {SIGNING_METHOD_TEXT.paperSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="text-muted-foreground">{SIGNING_METHOD_TEXT.paperNoMail}</p>
        </div>
      ) : !readOnly && seats ? (
        <SeatSummary seats={seats} fields={sigFields} pages={pageMap} />
      ) : null}
      {!seats && !readOnly && <p className={ERROR}>{reason}。調整後才能放簽名框。</p>}
    </>
  );
}

export interface ConfirmStepViewProps {
  documentName: string;
  signers: readonly DraftSendSigner[];
  method: SigningMethodChoice;
  steps: readonly DraftStep[];
  blockers: readonly DraftBlocker[];
  /** 到某一項去補。 */
  onGo: (step: number, anchor: string | null) => void;
  /** 送簽按鈕（SendButton）。由 ContractDraftForm 接上存檔與停用條件。 */
  send: ReactNode;
}

export const CONFIRM_BLOCKERS_ID = 'confirm-blockers';

/** 最後一項：還不能送簽時列出每一項還差什麼與去處；可以送簽時核對合約與簽署順序。送簽按鈕在最下面，補齊前停用。 */
export function ConfirmStepView({ documentName, signers, method, steps, blockers, onGo, send }: ConfirmStepViewProps) {
  const groups = steps.map((step, index) => ({ step, index, own: blockers.filter((b) => b.step === index) })).filter((g) => g.own.length > 0);
  return (
    <>
      {groups.length > 0 && (
        <section aria-labelledby={CONFIRM_BLOCKERS_ID}>
          <h2 id={CONFIRM_BLOCKERS_ID} className={SUBHEAD}>
            {SEND_TEXT.blockersHeading} {blockers.length} 項
          </h2>
          <ul className="mt-2 border-t">
            {groups.map(({ step, index, own }) => (
              <li key={step.key} className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b px-1 py-3">
                <div className="min-w-0 flex-1">
                  <p>{step.title}</p>
                  <ul className="mt-1 font-normal text-muted-foreground">
                    {own.map((b, i) => (
                      <li key={`${i}-${b.text}`} className="wrap-break-word">
                        {b.text}
                      </li>
                    ))}
                  </ul>
                </div>
                {step.kind !== 'confirm' && (
                  <Button type="button" variant="outline" onClick={() => onGo(index, own[0].anchor)}>
                    前往{step.title}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="confirm-summary" className="flex flex-col gap-3">
        <h2 id="confirm-summary" className={SUBHEAD}>
          送簽的內容
        </h2>
        <div className="font-normal">
          <SendConfirmSummary documentName={documentName} signers={signers} method={method} />
        </div>
        <p className="font-normal text-muted-foreground">{SEND_TEXT.warning}</p>
      </section>
      <div className="flex items-center gap-2">{send}</div>
    </>
  );
}
