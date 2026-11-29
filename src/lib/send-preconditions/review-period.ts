// 審閱期的送簽前原因（MIL-242）。送簽預覽（GET /api/contracts/[id]/practitioners）與送簽 route 用同一個函式，原因一致。
// 權威的閘門是合約訂閱者的 beforeSend（contract-signing.ts），這裡只是讓原因提早出現在原因清單。

import { reviewGate } from '../review-period';
import type { Contract } from '../types';
import type { SendBlockReason } from './check';

/**
 * @param now 判定時點。呼叫端傳入，測試用假時鐘。
 * @returns 沒有問題回空陣列。包租與不受閘門管的合約回空陣列。
 */
export function reviewPeriodSendReasons(
  contract: Pick<Contract, 'contract_type' | 'review_delivered_on'>,
  now: Date,
): SendBlockReason[] {
  const gate = reviewGate({ contractType: contract.contract_type, deliveredOn: contract.review_delivered_on, now });
  return gate.ok ? [] : [{ code: gate.code, message: gate.message }];
}
