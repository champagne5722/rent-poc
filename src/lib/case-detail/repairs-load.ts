import type { ApiResult, RepairListData } from '@/components/repairs/repair-api';

// 修繕區的載入狀態（#1107）。純函式，沒有 I/O。

export type RepairsLoad =
  | { status: 'loading' }
  | { status: 'unavailable'; message?: string }
  | ({ status: 'ready'; /** 重新載入失敗的原因。有值時畫面仍顯示上一次的資料。 */ reloadError?: string } & RepairListData);

/** 把一次載入的結果套到目前的狀態。重新載入失敗時保留上一次的資料。 */
export function applyLoadResult(prev: RepairsLoad, result: ApiResult<RepairListData>): RepairsLoad {
  if (result.ok) return { status: 'ready', ...result.data };
  if (prev.status === 'ready') return { ...prev, reloadError: result.message };
  return { status: 'unavailable', message: result.message };
}

/** 只認最後送出的那一次載入：較早送出的回應晚到時判為過期，離開頁面後全部過期。 */
export function createLatestGate() {
  let counter = 0;
  let current = 0;
  return {
    next: (): number => (current = ++counter),
    isLatest: (token: number): boolean => token === current,
    close: (): void => {
      current = 0;
    },
  };
}
