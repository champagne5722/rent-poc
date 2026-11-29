'use client';

// 合約詳情讀紙本簽署的狀態（MIL-250 畫面段甲）。
// 只在簽署中讀。回 409 not_paper_task 代表這份合約用線上送簽，畫面完全不變。沒有權限（403）與找不到（404）也不顯示這一區。
// 是紙本時，每 10 秒重讀一次，對方確認之後狀態就會更新。讀取同時會補送卡住的事件，不必另外呼叫。

import { useCallback, useEffect, useRef, useState } from 'react';
import { readPaperStatus, type PaperStatusData } from './paper-signing-api';

export type PaperSigningState =
  | { kind: 'idle' }
  | { kind: 'not_paper' }
  | { kind: 'paper'; status: PaperStatusData }
  | { kind: 'error'; message: string; status: PaperStatusData | null };

const POLL_MS = 10_000;

export interface PaperSigningHandle {
  state: PaperSigningState;
  /** 立刻重讀。上傳、重發、作廢之後呼叫。回讀到的狀態，失敗回 null。 */
  reload: () => Promise<PaperStatusData | null>;
}

/**
 * @param contractId 合約編號。
 * @param enabled 合約在簽署中。不在簽署中，而且先前沒讀到紙本時，不呼叫 API。
 * @param version 伺服器狀態的標記。合約狀態變了（例如對方全部確認，合約完成）就重讀一次。
 */
export function usePaperSigning(contractId: string, enabled: boolean, version: string): PaperSigningHandle {
  const [state, setState] = useState<PaperSigningState>({ kind: 'idle' });
  const known = useRef<PaperStatusData | null>(null);
  const settled = useRef(false);

  const reload = useCallback(async (): Promise<PaperStatusData | null> => {
    const result = await readPaperStatus(contractId);
    if (result.ok) {
      known.current = result.data;
      settled.current = true;
      setState({ kind: 'paper', status: result.data });
      return result.data;
    }
    // 線上送簽的合約回 409 not_paper_task。沒有權限（viewer）或找不到時也不顯示這一區，線上送簽的畫面因此不變
    if ((result.status === 409 && result.code === 'not_paper_task') || result.status === 403 || result.status === 404) {
      known.current = null;
      settled.current = true;
      setState({ kind: 'not_paper' });
      return null;
    }
    setState({ kind: 'error', message: result.message, status: known.current });
    return null;
  }, [contractId]);

  // 合約狀態變動時重讀。不在簽署中時，只有先前是紙本才重讀（取得完成或否認的結果）
  useEffect(() => {
    if (!enabled && known.current === null) return;
    void reload();
  }, [enabled, version, reload]);

  // 紙本簽署中輪詢。頁面不可見時不讀
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (!settled.current || known.current === null) return;
      void reload();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, reload]);

  return { state, reload };
}
