'use client';

import { useRef } from 'react';
import BusyIcon from '@/components/auth/BusyIcon';
import { TOUCH_TARGET, WRAP } from '@/components/public-confirm/OfficialScreens';
import { Button } from '@/components/reui/official/ui/button';
import { hasNoticeVersion } from '@/lib/labels/consent-notice-labels';
import { objectButtonLabel } from '@/lib/mandate-requests/owner-flow-texts';
import {
  backfillObjectedText,
  BACKFILL_AGREED_TEXT,
  BACKFILL_NOTE,
  BACKFILL_NOT_SUBMITTER_TEXT,
  BACKFILL_TITLE,
  BACKFILL_VIEWER_TEXT,
  NOTICE_AGREE_LABEL,
  NOTICE_AGREED_TEXT,
  NOTICE_LOAD_FAILED_TEXT,
  NOTICE_LOADING_TEXT,
  NOTICE_OBJECT_LABEL,
  NOTICE_SECTION_HINT,
  NOTICE_SECTION_TITLE,
  NOTICE_VIEWER_TEXT,
  type NoticeAnswer,
  type PrincipalNoticeState,
  type SubmitNoticePhase,
} from '@/lib/mandate-requests/principal-notice';
import type { OwnerMandateRequest } from '@/lib/types';
import { usePrincipalNotice } from '../flow/usePrincipalNotice';
import { Notice, Section, submitterValue, useRefocusWhenIdle } from './bits';

// 「申請送出者資料告知」區塊，官方元件的版本（MIL-210、#1538）。屋主端兩個地方用：
// - mode="submit"：送出步驟，租賃單位清單與「送出申請」之間。同意之後才能送出。
// - mode="backfill"：舊的申請（送出時沒有記錄告知）補同意。
// 告知全文照伺服端回傳的原文顯示，換行保留，不改字。viewer 與不是送出者的成員只有說明，沒有按鈕。
// 狀態與動作在 flow/usePrincipalNotice.ts，與舊的後台區塊共用。表態用原生表單的送出（兩顆送出鈕各帶一個值）。
// 一個畫面至多一顆主要按鈕：送出步驟的「同意」是次要按鈕（主要按鈕是「送出申請」）；補同意的畫面沒有別的主要按鈕，維持主要。

export interface PrincipalNoticePanelProps {
  requestId: string;
  mode: 'submit' | 'backfill';
  canConsent: boolean;
  requestStatus?: OwnerMandateRequest['status'];
  reloadKey?: number;
  initial?: { state: PrincipalNoticeState | null; answer?: NoticeAnswer };
  onPhaseChange?: (phase: SubmitNoticePhase) => void;
  onRecorded?: () => void;
  /** 按下「同意」或「不同意」、送出之前呼叫：父層清掉標題下方先前的提示。告知載入造成的階段改變不呼叫。 */
  onStart?: () => void;
}

const SECTION_ID = 'owner-notice';
const ERROR_ID = 'owner-notice-error';

export default function PrincipalNoticePanel({ requestId, mode, canConsent, requestStatus = 'pending_owner', reloadKey = 0, initial, onPhaseChange, onRecorded, onStart }: PrincipalNoticePanelProps) {
  const { state, answer, loadFailed, busy, error, phase, decide } = usePrincipalNotice({ requestId, mode, canConsent, reloadKey, initial, onPhaseChange, onRecorded });
  const agreeRef = useRef<HTMLButtonElement>(null);
  useRefocusWhenIdle(busy !== null, agreeRef);
  const title = mode === 'backfill' ? BACKFILL_TITLE : NOTICE_SECTION_TITLE;
  const note = mode === 'backfill' ? BACKFILL_NOTE : NOTICE_SECTION_HINT;
  const viewerText = mode === 'backfill' ? BACKFILL_VIEWER_TEXT : NOTICE_VIEWER_TEXT;

  if (phase === 'viewer') {
    return (
      <Section id={SECTION_ID} title={title}>
        <p className={`${WRAP} text-sm`}>{note}</p>
        <p className={`${WRAP} text-sm text-muted-foreground`}>{viewerText}</p>
      </Section>
    );
  }

  const disabled = busy !== null || !hasNoticeVersion(state?.version);
  return (
    <Section id={SECTION_ID} title={title}>
      {state === null && <p className="text-sm text-muted-foreground">{loadFailed ? NOTICE_LOAD_FAILED_TEXT : NOTICE_LOADING_TEXT}</p>}
      {state && <p className={`${WRAP} whitespace-pre-line rounded-xl border p-4 text-base`}>{state.text}</p>}
      <p className={`${WRAP} text-sm`}>{note}</p>
      {mode === 'backfill' && answer === 'agree' && <Notice kind="success" title={BACKFILL_AGREED_TEXT} />}
      {mode === 'backfill' && answer === 'object' && <Notice kind="warning" title={backfillObjectedText(requestStatus)} />}
      {mode === 'submit' && phase === 'agreed' && <Notice kind="success" title={NOTICE_AGREED_TEXT} />}
      <div id={ERROR_ID}>{error && <Notice kind="error" live title={error} />}</div>
      {state !== null && (
        // 表態用原生的送出鈕：兩顆鈕各帶 decision 的值。送出中停用並標 aria-busy；做完後焦點回到第一顆鈕
        <form
          noValidate
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            const decision = submitterValue(event);
            if (decision !== 'agree' && decision !== 'object') return;
            onStart?.();
            void decide(decision);
          }}
        >
          <Button ref={agreeRef} type="submit" name="decision" value="agree" size="lg" variant={mode === 'submit' || phase === 'agreed' ? 'outline' : 'default'} className={`${TOUCH_TARGET} w-full sm:w-auto`} disabled={disabled} aria-busy={busy === 'agree' || undefined} aria-describedby={error ? ERROR_ID : undefined}>
            {busy === 'agree' && <BusyIcon />}
            {NOTICE_AGREE_LABEL}
          </Button>
          <Button type="submit" name="decision" value="object" size="lg" variant="outline" className={`${TOUCH_TARGET} w-full sm:w-auto`} disabled={disabled} aria-label={objectButtonLabel(NOTICE_OBJECT_LABEL, title)} aria-busy={busy === 'object' || undefined} aria-describedby={error ? ERROR_ID : undefined}>
            {busy === 'object' && <BusyIcon />}
            {NOTICE_OBJECT_LABEL}
          </Button>
        </form>
      )}
    </Section>
  );
}

/** 補同意區塊的兩種只有說明的版本（不是送出者、viewer）。不讀告知，沒有按鈕。 */
export function BackfillNoticeText({ view }: { view: 'not_submitter' | 'viewer' }) {
  return (
    <Section id={SECTION_ID} title={BACKFILL_TITLE}>
      <p className={`${WRAP} text-sm text-muted-foreground`}>{view === 'not_submitter' ? BACKFILL_NOT_SUBMITTER_TEXT : BACKFILL_VIEWER_TEXT}</p>
    </Section>
  );
}
