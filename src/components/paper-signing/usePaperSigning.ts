'use client';

// 合約詳情讀紙本簽署的狀態（MIL-250 畫面段甲）。
// 合約不是草稿時，載入頁面一律讀一次。完成、已否認、已撤回之後重新載入，仍然讀得到每位對方何時確認或否認，這是舉證要用的紀錄。
// 回 409 not_paper_task 代表這份合約用線上送簽，畫面完全不變。沒有權限（403）與找不到（404）也不顯示這一區。
// 輪詢只在簽署中，而且已經讀到是紙本時：每 10 秒重讀一次，對方確認之後狀態就會更新。讀取同時會補送卡住的事件，不必另外呼叫。

import { useCallback, useEffect, useRef, useState } from 'react';
import { readPaperStatus, type PaperResult, type PaperStatusData } from './paper-signing-api';

export type PaperSigningState =
  | { kind: 'idle' }
  | { kind: 'not_paper' }
  | { kind: 'paper'; status: PaperStatusData }
  | { kind: 'error'; message: string; status: PaperStatusData | null };

const POLL_MS = 10_000;

/** 載入與合約狀態變動時要不要讀。草稿沒有簽署任務，不讀。其他狀態都讀，結案之後也讀。 */
export function shouldReadPaperStatus(input: { isDraft: boolean }): boolean {
  return !input.isDraft;
}

/** 要不要輪詢。只在簽署中，而且已經讀到是紙本。 */
export function shouldPollPaperStatus(input: { signing: boolean; isPaper: boolean }): boolean {
  return input.signing && input.isPaper;
}

export interface PaperSigningHandle {
  state: PaperSigningState;
  /** 立刻重讀。上傳、重發、作廢之後呼叫。回讀到的狀態，失敗回 null。 */
  reload: () => Promise<PaperStatusData | null>;
}

/**
 * @param contractId 合約編號。
 * @param isDraft 合約是草稿。草稿不讀。
 * @param signing 合約在簽署中。只有簽署中才輪詢。
 * @param version 伺服器狀態的標記。合約狀態變了（例如對方全部確認，合約完成）就重讀一次。
 */
export function usePaperSigning(contractId: string, isDraft: boolean, signing: boolean, version: string): PaperSigningHandle {
  const [state, setState] = useState<PaperSigningState>({ kind: 'idle' });
  const known = useRef<PaperStatusData | null>(null);

  /** 把讀取的結果放進狀態。回讀到的狀態，失敗回 null。 */
  const apply = useCallback((result: PaperResult<PaperStatusData>): PaperStatusData | null => {
    if (result.ok) {
      known.current = result.data;
      setState({ kind: 'paper', status: result.data });
      return result.data;
    }
    // 線上送簽的合約回 409 not_paper_task。沒有權限（viewer）或找不到時也不顯示這一區，線上送簽的畫面因此不變
    if ((result.status === 409 && result.code === 'not_paper_task') || result.status === 403 || result.status === 404) {
      known.current = null;
      setState({ kind: 'not_paper' });
      return null;
    }
    setState({ kind: 'error', message: result.message, status: known.current });
    return null;
  }, []);

  const reload = useCallback(async (): Promise<PaperStatusData | null> => apply(await readPaperStatus(contractId)), [apply, contractId]);

  // 載入與合約狀態變動時重讀
  useEffect(() => {
    if (!shouldReadPaperStatus({ isDraft })) return;
    let cancelled = false;
    void readPaperStatus(contractId).then((result) => {
      if (!cancelled) apply(result);
    });
    return () => {
      cancelled = true;
    };
  }, [isDraft, version, contractId, apply]);

  // 紙本簽署中輪詢。頁面不可見時不讀
  useEffect(() => {
    if (!signing) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (!shouldPollPaperStatus({ signing, isPaper: known.current !== null })) return;
      void reload();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [signing, reload]);

  return { state, reload };
}
