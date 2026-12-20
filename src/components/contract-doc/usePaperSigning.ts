'use client';

// 文件頁讀紙本簽署的狀態（#1085，沿用 MIL-250 的做法）。
// 載入頁面時讀一次，完成、已否認、已撤回之後重新載入仍讀得到每位對方何時確認或否認（舉證用的紀錄）。
// 回 409 not_paper_task、403、404 都代表這一區不顯示。輪詢只在還沒結案的階段：每 10 秒重讀一次，
// 讀取同時會補送卡住的事件，不必另外呼叫。階段從待處理變成結案時，呼叫 onSettled，讓頁面重新讀取合約狀態。

import { useCallback, useEffect, useRef, useState } from 'react';
import { isPaperStageOpen } from './paper-signing-view';
import { readPaperStatus, type PaperResult, type PaperStatusData } from './paper-signing-api';

export type PaperSigningState =
  | { kind: 'idle' }
  | { kind: 'not_paper' }
  | { kind: 'paper'; status: PaperStatusData }
  | { kind: 'error'; message: string; status: PaperStatusData | null };

const POLL_MS = 10_000;

/** 要不要輪詢：階段還沒結案。 */
export function shouldPollPaperStatus(stage: PaperStatusData['stage']): boolean {
  return isPaperStageOpen(stage);
}

export interface PaperSigningHandle {
  state: PaperSigningState;
  /** 立刻重讀。上傳、重發、作廢之後呼叫。回讀到的狀態，失敗回 null。 */
  reload: () => Promise<PaperStatusData | null>;
}

export function usePaperSigning(contractId: string, onSettled?: () => void): PaperSigningHandle {
  const [state, setState] = useState<PaperSigningState>({ kind: 'idle' });
  const known = useRef<PaperStatusData | null>(null);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  }, [onSettled]);

  const apply = useCallback((result: PaperResult<PaperStatusData>): PaperStatusData | null => {
    if (result.ok) {
      const before = known.current;
      known.current = result.data;
      setState({ kind: 'paper', status: result.data });
      if (before && isPaperStageOpen(before.stage) && !isPaperStageOpen(result.data.stage)) settled.current?.();
      return result.data;
    }
    if ((result.status === 409 && result.code === 'not_paper_task') || result.status === 403 || result.status === 404) {
      known.current = null;
      setState({ kind: 'not_paper' });
      return null;
    }
    setState({ kind: 'error', message: result.message, status: known.current });
    return null;
  }, []);

  const reload = useCallback(async () => apply(await readPaperStatus(contractId)), [apply, contractId]);

  useEffect(() => {
    let cancelled = false;
    void readPaperStatus(contractId).then((result) => {
      if (!cancelled) apply(result);
    });
    return () => {
      cancelled = true;
    };
  }, [contractId, apply]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (!known.current || !shouldPollPaperStatus(known.current.stage)) return;
      void reload();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [reload]);

  return { state, reload };
}
