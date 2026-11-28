// 審核台個案畫面的顯示規則（MIL-225 畫面段二）。純函式與固定文字，沒有 I/O。
//
// 這些文字與判斷只給平台營運者的個案畫面用。畫面只用數量說明其他組織，不顯示任何組織的 ID。
import type {
  OwnershipConflictBasis,
  OwnershipConflictContactChannel,
  OwnershipConflictContactTarget,
  OwnershipConflictDecision,
  OwnershipConflictOpenReason,
  OwnershipConflictRosterRowView,
  OwnershipConflictView,
  OwnershipRosterReview,
} from '../types';
import { isUlid, shortUlid } from '../pg/ulid';
import { CONFLICT_OPEN_REASON_MESSAGES, CONFLICT_OPEN_REASON_UNRECORDED } from './messages';

export const CONFLICT_DECISION_LABELS: Record<OwnershipConflictDecision, string> = {
  later_prevails: '後來的成立',
  later_rejected: '後來的不成立',
  coexist: '加入為共有人',
};

/** 每一種決定在選項下面的一句說明。只說明會發生什麼，不提其他組織的名稱。 */
export const CONFLICT_DECISION_HINTS: Record<OwnershipConflictDecision, string> = {
  later_prevails: '申請人的物件成立，先前的一方失效，並收到通知。',
  later_rejected: '申請人的核對標為沒通過，先前的一方不受影響。',
  coexist: '申請人加入為共有人，先前的一方不受影響，也不會收到通知。',
};

export const CONFLICT_BASIS_LABELS: Record<OwnershipConflictBasis, string> = {
  key_mismatch: '建號不符',
  holder_mismatch: '登記名義人不符',
  both_mismatch: '兩者都不符',
};

export const CONTACT_TARGET_LABELS: Record<OwnershipConflictContactTarget, string> = {
  earlier: '先前的一方',
  later: '後來的一方',
};

export const CONTACT_CHANNEL_LABELS: Record<OwnershipConflictContactChannel, string> = {
  phone: '電話',
  email: 'email',
  other: '其他',
};

/** 開個案的原因。舊個案是空值，顯示「未記錄」。 */
export function openReasonText(reason: OwnershipConflictOpenReason | null | undefined): string {
  return reason ? CONFLICT_OPEN_REASON_MESSAGES[reason] : CONFLICT_OPEN_REASON_UNRECORDED;
}

/** 先前一方有幾個有效的登錄，其中幾個在所有權部上沒有對應。 */
export function earlierLiveSummary(view: Pick<OwnershipConflictView, 'earlierLiveCount' | 'unlinkedLiveCount'>): string {
  const head = `先前的一方還有 ${view.earlierLiveCount} 個有效的登錄`;
  return `${head}，其中 ${view.unlinkedLiveCount} 個在所有權部上沒有對應。`;
}

export const ROSTER_LINK_LABELS: Record<'live' | 'lapsed' | 'none', string> = {
  live: '有活的對應',
  lapsed: '對應已失效',
  none: '沒有對應',
};

export function linkLabel(link: OwnershipConflictRosterRowView['link']): string {
  return ROSTER_LINK_LABELS[link ?? 'none'];
}

/** 兩份所有權部逐列比較的結果。differs 的列用文字標出，不只靠顏色。 */
export type RowDiff = 'same' | 'different' | 'missing';

interface ComparableRow {
  holder: string;
  seq: string | null;
  num: number;
  den: number;
}

const sameShare = (a: ComparableRow, b: ComparableRow): boolean => a.num * b.den === b.num * a.den;

const sameRow = (a: ComparableRow, b: ComparableRow): boolean => a.holder === b.holder && a.seq === b.seq && sameShare(a, b);

export interface RosterComparison {
  /** 既有所有權部每一列對草稿同一位置那一列的比較。 */
  existing: RowDiff[];
  /** 草稿每一列對既有同一位置那一列的比較。 */
  draft: RowDiff[];
  /** 兩份所有權部有幾個位置不同（含只有一邊有的位置）。 */
  differingCount: number;
  /** 兩份的類型不同。 */
  typeDiffers: boolean;
}

/**
 * 逐位置比較既有的所有權部與草稿（與資料庫判定「內容相同」同一個做法：位置、遮罩姓名、登記次序與應有部分，不比登記日期等三項）。
 * 分數用交叉相乘比較，不用浮點數。
 */
export function compareRosters(
  existing: { ownershipType: string; rows: ReadonlyArray<Pick<OwnershipConflictRosterRowView, 'holderMasked' | 'registrationSeq' | 'shareNum' | 'shareDen'>> },
  draft: Pick<OwnershipRosterReview, 'ownership_type' | 'rows'>,
): RosterComparison {
  const left: ComparableRow[] = existing.rows.map((r) => ({ holder: r.holderMasked, seq: r.registrationSeq, num: r.shareNum, den: r.shareDen }));
  const right: ComparableRow[] = draft.rows.map((r) => ({ holder: r.holder_masked, seq: r.registration_seq, num: r.share_num, den: r.share_den }));
  const length = Math.max(left.length, right.length);
  const diff = (a: ComparableRow | undefined, b: ComparableRow | undefined): RowDiff => (!a || !b ? 'missing' : sameRow(a, b) ? 'same' : 'different');
  let differingCount = 0;
  for (let i = 0; i < length; i += 1) if (diff(left[i], right[i]) !== 'same') differingCount += 1;
  return {
    existing: left.map((row, i) => diff(row, right[i])),
    draft: right.map((row, i) => diff(row, left[i])),
    differingCount,
    typeDiffers: existing.ownershipType !== draft.ownership_type,
  };
}

/** 標示不同的文字。同一列沒有差異時是空字串。 */
export function rowDiffText(diff: RowDiff, other: '既有' | '草稿'): string {
  if (diff === 'same') return '';
  return diff === 'different' ? `與${other}不同` : `${other}沒有這一列`;
}

/** 兩份所有權部比較後的一句總結。 */
export function comparisonSummary(c: RosterComparison): string {
  if (c.differingCount === 0 && !c.typeDiffers) return '兩份所有權部的內容相同。';
  const parts: string[] = [];
  if (c.differingCount > 0) parts.push(`有 ${c.differingCount} 列不同`);
  if (c.typeDiffers) parts.push('共有的類型不同');
  return `兩份所有權部${parts.join('，')}。`;
}

/** 聯絡紀錄的「記錄的人」。後端回登入身分的名稱或編號。編號顯示末碼，沒有值時顯示破折號。 */
export function recordedByText(value: string | null | undefined): string {
  if (!value || value.trim() === '') return '—';
  return isUlid(value) ? shortUlid(value) : value;
}
