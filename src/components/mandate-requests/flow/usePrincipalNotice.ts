'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { decideNotice, loadNotice } from '@/lib/mandate-requests/principal-notice-client';
import { submitNoticePhase, type NoticeAnswer, type NoticeDecision, type PrincipalNoticeState, type SubmitNoticePhase } from '@/lib/mandate-requests/principal-notice';

// 「申請送出者資料告知」的狀態與動作（MIL-210、#1538）。舊的後台區塊與屋主連結頁的官方版畫面共用，這裡沒有畫面元件。
// 階段由 onPhaseChange 回報給父層，父層決定送出鍵是否停用。
// `reloadKey` 改變時重新讀告知：送出得到 409 principal_notice_required（別的視窗改過）時，父層加一。
// `initial` 給伺服器端渲染與測試：沒有它時，掛載後自己讀。viewer 不能表態，也不需要全文，不讀。

export interface PrincipalNoticeOptions {
  requestId: string;
  mode: 'submit' | 'backfill';
  canConsent: boolean;
  reloadKey?: number;
  initial?: { state: PrincipalNoticeState | null; answer?: NoticeAnswer };
  onPhaseChange?: (phase: SubmitNoticePhase) => void;
  /** 補同意成功後呼叫，父層重讀申請。 */
  onRecorded?: () => void;
}

export function usePrincipalNotice({ requestId, mode, canConsent, reloadKey = 0, initial, onPhaseChange, onRecorded }: PrincipalNoticeOptions) {
  const [state, setState] = useState<PrincipalNoticeState | null>(initial?.state ?? null);
  const [answer, setAnswer] = useState<NoticeAnswer>(initial?.answer ?? 'none');
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<NoticeDecision | null>(null);
  const [error, setError] = useState<string | null>(null);

  const phase = submitNoticePhase({ canConsent, state, loadFailed, answer });

  useEffect(() => {
    onPhaseChange?.(phase);
  }, [phase, onPhaseChange]);

  const load = useCallback(async () => {
    const parsed = await loadNotice(requestId);
    if (!parsed) {
      setLoadFailed(true);
      return;
    }
    setLoadFailed(false);
    setState(parsed);
    // 重新讀到的是伺服端的事實：本頁之前按的鍵作廢
    setAnswer('none');
  }, [requestId]);

  // 掛載與 reloadKey 改變時讀告知。有 initial 的第一次不重讀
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
    setBusy(decision);
    setError(null);
    try {
      const outcome = await decideNotice(requestId, decision, state?.version);
      if (!outcome) return;
      if (outcome.kind === 'stale') {
        await load();
        setError(outcome.message);
        return;
      }
      if (outcome.kind === 'failed') {
        setError(outcome.message);
        return;
      }
      setState(outcome.state);
      setAnswer(decision);
      if (decision === 'agree' && mode === 'backfill') onRecorded?.();
    } finally {
      setBusy(null);
    }
  };

  return { state, answer, loadFailed, busy, error, phase, decide };
}
