'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Flex, Typography } from 'antd';
import CardNote from '@/components/page/CardNote';
import SettingsSection from '@/components/page/SettingsSection';
import { NOTICE_STALE_TEXT, hasNoticeVersion, isNoticeStale } from '@/lib/labels/consent-notice-labels';
import {
  backfillObjectedText,
  BACKFILL_AGREED_TEXT,
  BACKFILL_NOTE,
  BACKFILL_NOT_SUBMITTER_TEXT,
  BACKFILL_TITLE,
  BACKFILL_VIEWER_TEXT,
  noticeFailureText,
  NOTICE_AGREE_LABEL,
  NOTICE_AGREED_TEXT,
  NOTICE_LOAD_FAILED_TEXT,
  NOTICE_LOADING_TEXT,
  NOTICE_OBJECT_LABEL,
  NOTICE_SAVE_FAILED_TEXT,
  NOTICE_SECTION_HINT,
  NOTICE_SECTION_TITLE,
  NOTICE_VIEWER_TEXT,
  parseNoticeResponse,
  submitNoticePhase,
  type NoticeAnswer,
  type NoticeDecision,
  type PrincipalNoticeState,
  type SubmitNoticePhase,
} from '@/lib/mandate-requests/principal-notice';
import type { OwnerMandateRequest } from '@/lib/types';
import styles from './mandate-requests.module.css';

// 「申請送出者資料告知」區塊（MIL-210 畫面段）。屋主端兩個地方共用：
// - mode="submit"：送出步驟，租賃單位清單與「送出申請」之間。同意之後才能送出。階段由 onPhaseChange 回報給父層，父層決定送出鍵是否停用。
// - mode="backfill"：舊的申請（送出時沒有記錄告知）在詳情補同意。同意成功後呼叫 onRecorded，父層重讀申請，申請上有版本後這個區塊就消失。
// 告知全文照伺服端回傳的原文顯示，含【待法務確認】，不改字。viewer 與不是送出者的成員只有說明，沒有按鈕。
// `reloadKey` 改變時重新讀告知：送出得到 409 principal_notice_required（別的視窗改過）時，父層加一。
// `initial` 給伺服器端渲染與測試：沒有它時，掛載後自己讀 GET。

export interface PrincipalNoticeBlockProps {
  requestId: string;
  mode: 'submit' | 'backfill';
  /** 目前身分能對告知表態（admin、staff）。viewer 只看到說明。 */
  canConsent: boolean;
  /** 申請的狀態。補同意的「不同意」說明依它寫。 */
  requestStatus?: OwnerMandateRequest['status'];
  reloadKey?: number;
  initial?: { state: PrincipalNoticeState | null; answer?: NoticeAnswer };
  onPhaseChange?: (phase: SubmitNoticePhase) => void;
  onRecorded?: () => void;
}

interface ApiError {
  error?: string;
  code?: string;
}

export default function PrincipalNoticeBlock(props: PrincipalNoticeBlockProps) {
  return (
    <AntApp>
      <PrincipalNoticeBody {...props} />
    </AntApp>
  );
}

function PrincipalNoticeBody({ requestId, mode, canConsent, requestStatus = 'pending_owner', reloadKey = 0, initial, onPhaseChange, onRecorded }: PrincipalNoticeBlockProps) {
  const [state, setState] = useState<PrincipalNoticeState | null>(initial?.state ?? null);
  const [answer, setAnswer] = useState<NoticeAnswer>(initial?.answer ?? 'none');
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<NoticeDecision | null>(null);
  const [error, setError] = useState<string | null>(null);

  const phase = submitNoticePhase({ canConsent, state, loadFailed, answer });
  const endpoint = `/api/mandate-requests/${encodeURIComponent(requestId)}/principal-notice`;

  useEffect(() => {
    onPhaseChange?.(phase);
  }, [phase, onPhaseChange]);

  const load = useCallback(async () => {
    try {
      const res = await fetch(endpoint);
      const parsed = res.ok ? parseNoticeResponse(await res.json().catch(() => null)) : null;
      if (!parsed) {
        setLoadFailed(true);
        return;
      }
      setLoadFailed(false);
      setState(parsed);
      // 重新讀到的是伺服端的事實：本頁之前按的鍵作廢
      setAnswer('none');
    } catch (loadError) {
      console.error('讀取告知失敗', loadError);
      setLoadFailed(true);
    }
  }, [endpoint]);

  // 掛載與 reloadKey 改變時讀告知。viewer 不能表態，也不需要全文，不讀。有 initial 的第一次不重讀
  const skipFirst = useRef(initial !== undefined);
  useEffect(() => {
    if (!canConsent) return;
    if (skipFirst.current) {
      skipFirst.current = false;
      return;
    }
    void load();
  }, [reloadKey, canConsent, load]);

  const decide = async (decision: NoticeDecision) => {
    // 送出的版本是畫面顯示的那份告知的版本（MIL-262）。還沒載入告知時不送
    const version = state?.version;
    if (!hasNoticeVersion(version)) return;
    setBusy(decision);
    setError(null);
    try {
      const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, version }) });
      const json: unknown = await res.json().catch(() => ({}));
      if (isNoticeStale(res.status, json)) {
        // 告知已更新：重新讀告知、清掉本頁的答案，再顯示固定文字。不自動重送
        await load();
        setError(NOTICE_STALE_TEXT);
        return;
      }
      const parsed = res.ok ? parseNoticeResponse(json) : null;
      if (!parsed) {
        setError(noticeFailureText((json as ApiError).error));
        return;
      }
      setState(parsed);
      setAnswer(decision);
      if (decision === 'agree' && mode === 'backfill') onRecorded?.();
    } catch (decideError) {
      console.error('告知表態失敗', decideError);
      setError(NOTICE_SAVE_FAILED_TEXT);
    } finally {
      setBusy(null);
    }
  };

  const fullText = state ? <Typography.Paragraph className={styles.noticeText}>{state.text}</Typography.Paragraph> : null;

  const buttons = (
    <Flex gap="small" wrap>
      <Button type={phase === 'agreed' ? 'default' : 'primary'} size="large" className={styles.touchTarget} loading={busy === 'agree'} disabled={busy !== null || !hasNoticeVersion(state?.version)} onClick={() => void decide('agree')}>
        {NOTICE_AGREE_LABEL}
      </Button>
      <Button size="large" className={styles.touchTarget} loading={busy === 'object'} disabled={busy !== null || !hasNoticeVersion(state?.version)} onClick={() => void decide('object')}>
        {NOTICE_OBJECT_LABEL}
      </Button>
    </Flex>
  );

  if (mode === 'backfill') {
    // 補同意：viewer 與不是送出者的成員在父層已分流，不會進到這裡。這裡只處理有按鈕的版本
    return (
      <SettingsSection title={BACKFILL_TITLE}>
        {phase === 'viewer' ? (
          <>
            <CardNote>{BACKFILL_NOTE}</CardNote>
            <Typography.Text type="secondary">{BACKFILL_VIEWER_TEXT}</Typography.Text>
          </>
        ) : (
          <Flex vertical gap="middle">
            {state === null && <Typography.Text type="secondary">{loadFailed ? NOTICE_LOAD_FAILED_TEXT : NOTICE_LOADING_TEXT}</Typography.Text>}
            {fullText}
            <CardNote>{BACKFILL_NOTE}</CardNote>
            {answer === 'agree' && <Alert type="success" showIcon title={BACKFILL_AGREED_TEXT} role="status" />}
            {answer === 'object' && <Alert type="warning" showIcon title={backfillObjectedText(requestStatus)} role="status" />}
            {error && <Alert type="error" showIcon title={error} role="alert" />}
            {state !== null && buttons}
          </Flex>
        )}
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={NOTICE_SECTION_TITLE}>
      {phase === 'viewer' ? (
        <>
          <CardNote>{NOTICE_SECTION_HINT}</CardNote>
          <Typography.Text type="secondary">{NOTICE_VIEWER_TEXT}</Typography.Text>
        </>
      ) : (
        <Flex vertical gap="middle">
          {state === null && <Typography.Text type="secondary">{loadFailed ? NOTICE_LOAD_FAILED_TEXT : NOTICE_LOADING_TEXT}</Typography.Text>}
          {fullText}
          <CardNote>{NOTICE_SECTION_HINT}</CardNote>
          {phase === 'agreed' && <Alert type="success" showIcon title={NOTICE_AGREED_TEXT} role="status" />}
          {error && <Alert type="error" showIcon title={error} role="alert" />}
          {state !== null && buttons}
        </Flex>
      )}
    </SettingsSection>
  );
}

/** 補同意區塊的兩種只有說明的版本（不是送出者、viewer）。不讀告知，沒有按鈕。 */
export function BackfillNotice({ view }: { view: 'not_submitter' | 'viewer' }) {
  return (
    <SettingsSection title={BACKFILL_TITLE}>
      <Typography.Text type="secondary">{view === 'not_submitter' ? BACKFILL_NOT_SUBMITTER_TEXT : BACKFILL_VIEWER_TEXT}</Typography.Text>
    </SettingsSection>
  );
}
