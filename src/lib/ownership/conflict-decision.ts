// 矛盾個案的三種決定落地（MIL-225 資料段三，spec MIL-220 規則 4）。純函式，沒有 I/O。
//
// 規則以資料庫為準：registry.analyze_ownership_conflict（migration 0075_ownership_conflicts）在鎖內讀最新的資料判斷。
// 這個函式是它的鏡像，輸入是已經讀好的事實。兩邊跑同一份案例表（conflict-decision-cases.ts）。
// 對照測試在 conflict-decision.test.ts 與 src/lib/pg/ownership-conflict-decision.test.ts。
//
// 輸入：個案開啟的原因（open_reason），加上決定當下的事實（既有的所有權部與每一列的對應狀態、營運者填的草稿、別的組織已驗證的節點數）。
// 輸出：
//   ok       決定可以做。branch 是資料動作的種類，lapseRows 是舊所有權部哪幾列的節點失效，lapseWithoutRow 是在舊所有權部沒有對應而失效的節點數，
//            carry 是舊的列帶到新所有權部的哪一列，applicantRow 是申請人取得的列（加入已有的所有權部時才有）。
//   blocked  決定不能做，什麼都不寫。code 是 409 的錯誤碼。
//
// 決定時重算的原因：開個案之後，既有的所有權部可能已被別人換掉，先前一方的節點可能已失效。個案開啟當時的原因只代表「當時為什麼停住」，
// 重算出來的情況與當時不同時回 conflict_needs_reopen，不照舊的情況做。
import { compareFractions, type NormalizedRoster } from './roster';
import { planOwnershipChange, sameRosterContent, type ExistingRosterFacts, type OwnershipChangePlan } from './outcome';

/** 個案開啟的六種原因（classify_ownership_outcome 開個案的六個出口）。舊個案是 null。 */
export const OPEN_REASONS = [
  'no_roster',
  'survivor_unclear',
  'survivor_without_roster',
  'draft_not_newer',
  'change_ambiguous',
  'row_contested',
] as const;
export type OpenReason = (typeof OPEN_REASONS)[number];

export type ConflictDecisionKind = 'later_prevails' | 'later_rejected' | 'coexist';

/** 決定不能做時的 409 錯誤碼。ownership_change_unconfirmed 另外由「沒帶確認」產生，不在這裡。 */
export const CONFLICT_BLOCK_CODES = ['draft_older_than_roster', 'coexist_roster_mismatch', 'conflict_needs_reopen'] as const;
export type ConflictBlockCode = (typeof CONFLICT_BLOCK_CODES)[number];

export type ConflictBranch =
  /** 後來的不成立。草稿不套用。 */
  | 'reject'
  /** 沒有可比對的所有權部（舊個案、沒帶、先前一方沒有）。後來的成立：先前唯一的節點失效。 */
  | 'legacy'
  /** 兩人主張同一列。那一列有活的對應的節點失效，申請人取得那一列。 */
  | 'same_row'
  /** 草稿比既有的新而且內容不同。草稿成為新的所有權部，找不到對應的節點失效。 */
  | 'change'
  /** 加入為共有人，內容相同。申請人取得草稿裡他那一列的對應。 */
  | 'coexist_link'
  /** 加入為共有人，沒有可比對的所有權部。只寫並存標記（舊行為）。 */
  | 'coexist_legacy';

export interface ConflictDecisionFacts {
  openReason: OpenReason | null;
  /** 別的組織持有的已驗證的鍵（同一個鍵）有幾列。 */
  otherVerified: number;
  /** 這些列的存續錨點有幾個不同的。 */
  survivorCount: number;
  survivorEstablished: boolean;
  /** 存續錨點上列印日期最新的一份所有權部，列的 link 與 link_is_claimant 是決定當下的狀態。沒有時是 null。 */
  existing: ExistingRosterFacts | null;
  /** 個案的草稿（已正規化）。沒有時是 null。 */
  draft: NormalizedRoster | null;
  /** 別的組織已驗證的節點中，在既有所有權部沒有任何對應的有幾個。 */
  unlinkedVerified: number;
}

export type ConflictPlan =
  | {
      kind: 'ok';
      branch: ConflictBranch;
      lapseRows: readonly number[];
      lapseWithoutRow: number;
      carry: ReadonlyArray<{ oldRow: number; newRow: number }>;
      applicantRow: number | null;
    }
  | { kind: 'blocked'; code: ConflictBlockCode };

const blocked = (code: ConflictBlockCode): ConflictPlan => ({ kind: 'blocked', code });
const ok = (
  branch: ConflictBranch,
  extra: Partial<{ lapseRows: readonly number[]; lapseWithoutRow: number; carry: OwnershipChangePlan['carry']; applicantRow: number | null }> = {},
): ConflictPlan => ({ kind: 'ok', branch, lapseRows: [], lapseWithoutRow: 0, carry: [], applicantRow: null, ...extra });

const LEGACY_REASONS: ReadonlyArray<OpenReason | null> = [null, 'no_roster', 'survivor_unclear', 'survivor_without_roster'];

type RowFields = { registration_seq: string | null; holder_masked: string; share_num: number; share_den: number };
const sameRow = (a: RowFields, b: RowFields): boolean =>
  a.holder_masked === b.holder_masked &&
  a.registration_seq === b.registration_seq &&
  compareFractions({ num: BigInt(a.share_num), den: BigInt(a.share_den) }, { num: BigInt(b.share_num), den: BigInt(b.share_den) }) === 0;

const holderKey = (r: { holder_masked: string; registration_seq: string | null }): string => JSON.stringify([r.holder_masked, r.registration_seq]);

/**
 * 後來的成立、草稿比較新而且內容不同時，誰失效、誰帶過去。
 * 先用規則 3 的計畫（planOwnershipChange）。它無法分辨時，改用嚴格的計畫：
 *   舊所有權部有活的對應的節點，在新所有權部剛好對到一列、那一列也只對到它、而且不是申請人那一列，才帶過去，其他的失效。
 *   在舊所有權部沒有任何對應的節點（unlinkedVerified，例如舊的並存決定）找不到列，一律失效。
 * 營運者在後來的成立的預覽看到失效的數量，再按第二道確認。
 */
export function planConflictChange(existing: ExistingRosterFacts, incoming: NormalizedRoster, unlinkedVerified: number): OwnershipChangePlan & { lapseWithoutRow: number } {
  const plain = planOwnershipChange(existing, incoming, unlinkedVerified);
  if (plain) return { ...plain, lapseWithoutRow: 0 };

  const oldByKey = new Map<string, number[]>();
  existing.rows.forEach((r, i) => oldByKey.set(holderKey(r), [...(oldByKey.get(holderKey(r)) ?? []), i]));
  const newMatches = incoming.rows.map((r) => oldByKey.get(holderKey(r)) ?? []);
  const oldMatches: number[][] = existing.rows.map(() => []);
  newMatches.forEach((olds, i) => olds.forEach((j) => oldMatches[j].push(i)));

  const carry: Array<{ oldRow: number; newRow: number }> = [];
  const lapse: number[] = [];
  existing.rows.forEach((r, j) => {
    // 申請人自己組織的對應不算（申請人的組織不是「先前的一方」）
    if (r.link !== 'live' || r.link_is_claimant) return;
    const to = oldMatches[j].length === 1 ? oldMatches[j][0] : undefined;
    if (to !== undefined && newMatches[to].length === 1 && !incoming.rows[to].is_applicant) carry.push({ oldRow: j + 1, newRow: to + 1 });
    else lapse.push(j + 1);
  });
  return { carry, lapse, lapseWithoutRow: unlinkedVerified };
}

/**
 * 營運者的決定會做什麼。判斷順序與資料庫函式逐步相同。
 * 沒有帶第二道確認（後來的成立要 confirm_ownership_change）不在這裡判斷，由呼叫端先看這個結果再決定。
 */
export function planConflictDecision(facts: ConflictDecisionFacts, decision: ConflictDecisionKind): ConflictPlan {
  if (decision === 'later_rejected') return ok('reject');

  if (LEGACY_REASONS.includes(facts.openReason)) {
    if (decision === 'later_prevails') return facts.otherVerified > 1 ? blocked('conflict_needs_reopen') : ok('legacy', { lapseWithoutRow: facts.otherVerified });
    return facts.otherVerified < 1 ? blocked('conflict_needs_reopen') : ok('coexist_legacy');
  }

  const { existing, draft } = facts;
  if (facts.survivorCount !== 1 || !facts.survivorEstablished || !existing || !draft || facts.otherVerified < 1) return blocked('conflict_needs_reopen');

  const same = sameRosterContent(existing, draft);
  const family: OpenReason = same ? 'row_contested' : existing.printed_on >= draft.printed_on ? 'draft_not_newer' : 'change_ambiguous';
  if (family !== facts.openReason) return blocked('conflict_needs_reopen');

  if (family === 'draft_not_newer') return blocked('draft_older_than_roster');

  if (family === 'change_ambiguous') {
    if (decision === 'coexist') return blocked('coexist_roster_mismatch');
    const plan = planConflictChange(existing, draft, facts.unlinkedVerified);
    return ok('change', { lapseRows: plan.lapse, lapseWithoutRow: plan.lapseWithoutRow, carry: plan.carry });
  }

  // 內容相同：申請人那一列在既有的所有權部是哪一列
  const failCode: ConflictBlockCode = decision === 'coexist' ? 'coexist_roster_mismatch' : 'conflict_needs_reopen';
  const applicant = draft.rows.find((r) => r.is_applicant);
  if (!applicant) return blocked(failCode);
  const matches = existing.rows.map((r, i) => (sameRow(r, applicant) ? i + 1 : 0)).filter((n) => n > 0);
  if (matches.length !== 1 || matches[0] !== applicant.row_no) return blocked(failCode);
  if (existing.rows.some((r) => r.link === 'live' && r.link_is_claimant)) return blocked(failCode);
  const rowNo = matches[0];
  const live = existing.rows[rowNo - 1].link === 'live';
  if (decision === 'coexist') return live ? blocked('coexist_roster_mismatch') : ok('coexist_link', { applicantRow: rowNo });
  return ok('same_row', { lapseRows: live ? [rowNo] : [], applicantRow: rowNo });
}
