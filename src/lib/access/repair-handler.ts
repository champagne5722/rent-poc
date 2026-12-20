// 代管租賃案件的修繕由誰處理（#1080，ADR-0100 的 2026-12-12 修訂，ADR-0023 決議 7，民法第 429 條第 1 項）。
// 租賃物的修繕除契約另有訂定外由出租人（屋主）負擔，所以業者只在「能合法代操作」時處理，其餘一律是屋主。
// 純函式，沒有 I/O。業者的 `repair.manage`（decideAccess）與屋主的處理資格、報修通知的對象共用同一個 checkOnBehalf，
// 範圍與代操作條件只寫在那一處，三個地方不會分歧。

import { checkOnBehalf } from './decide-access';
import type { OnBehalfFacts } from './facts';

export type RepairHandler = 'host' | 'owner';

/**
 * 代管租賃案件的修繕處理者。
 * 業者：委託有效（案件 active、單位在清單上）、範圍含修繕、業別已驗證且有可簽章的專任管理人員，四個條件都成立。
 * 屋主：其餘情形，包含範圍不含修繕、委託無效（到期、終止、未生效，事實是 null）、範圍含修繕但業者不符代操作條件。
 */
export function repairHandlerOf(onBehalf: OnBehalfFacts | null): RepairHandler {
  return checkOnBehalf(onBehalf, 'repair') === null ? 'host' : 'owner';
}
