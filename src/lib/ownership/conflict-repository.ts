import type { OrgTx } from '../pg/with-tx';
import type { ConflictBlockCode } from './conflict-decision';
import type { OutcomePreviewResult } from './outcome';
import type { RosterInput } from './roster';
import type {
  OwnershipConflictBasis,
  OwnershipConflictContact,
  OwnershipConflictContactChannel,
  OwnershipConflictContactTarget,
  OwnershipConflictDecision,
  OwnershipConflictDecisionPreview,
  OwnershipConflictOpenReason,
  OwnershipConflictRosterView,
  OwnershipConflictSide,
  OwnershipConflictView,
} from '../types';

// 兩方都通過核對時的衝突個案：資料庫函式的薄包裝（MIL-208，migration 0075_ownership_conflicts）。
// 全部是平台營運者的函式：precheck、detail、contact 在平台組織的 operator 脈絡呼叫，
// decide 在後來的一方的 operator 脈絡呼叫。權限與回傳的說明在 migration 0075_ownership_conflicts 的函式註解。
// 稽核事件與通知由資料庫函式在同一個交易寫，這裡不再寫。

/**
 * 衝突偵測。回 held 代表項目已有衝突個案（或剛建立），這次判定到此為止，不得進入登錄方的組織。
 * 平台脈絡。輸入不合格丟 22023。
 * 兩項都相符而且有所有權部（MIL-223）時，建立個案後把它存成草稿（不套用）。
 */
export async function precheckConflict(
  tx: OrgTx,
  itemId: string,
  check: { keyMatch: boolean; holderMatch: boolean; holderMasked: string; reason: string; roster?: RosterInput },
  decisionId: string,
): Promise<'held' | 'clear'> {
  const { rows } = await tx.query<{ r: 'held' | 'clear' }>('SELECT registry.precheck_ownership_conflict($1, $2, $3, $4, $5, $6, $7::jsonb) AS r', [
    itemId,
    check.keyMatch,
    check.holderMatch,
    check.holderMasked,
    check.reason,
    decisionId,
    check.roster ? JSON.stringify(check.roster) : null,
  ]);
  return rows[0].r;
}

/**
 * 預覽按下通過會得到的結果（MIL-225）。平台脈絡，唯讀：不進登錄方的組織，不寫任何表。
 * 回 null 代表項目不存在，回 resolved 代表項目已經結案。輸入不合格丟 22023。
 */
export async function previewOutcome(
  tx: OrgTx,
  itemId: string,
  check: { keyMatch: boolean; holderMatch: boolean; holderMasked: string; roster?: RosterInput },
): Promise<OutcomePreviewResult | { outcome: 'resolved' } | null> {
  const { rows } = await tx.query<{ r: OutcomePreviewResult | { outcome: 'resolved' } | null }>(
    'SELECT registry.preview_ownership_outcome($1, $2, $3, $4, $5::jsonb) AS r',
    [itemId, check.keyMatch, check.holderMatch, check.holderMasked, check.roster ? JSON.stringify(check.roster) : null],
  );
  return rows[0].r;
}

interface RawSide {
  org_id: string;
  org_name: string | null;
  node_id: string;
  submission_id: string | null;
  holder_masked: string | null;
  verified_at?: string | null;
}

interface RawContact {
  id: string;
  target: OwnershipConflictContactTarget;
  channel: OwnershipConflictContactChannel;
  outcome: string;
  contacted_at: string;
  recorded_by: string;
  recorded_at: string;
}

interface RawConflict {
  id: string;
  item_id: string;
  status: 'open' | 'decided';
  created_at: string;
  decision: OwnershipConflictDecision | null;
  decision_basis: OwnershipConflictBasis | null;
  decision_reason: string | null;
  affected_case_count: number | null;
  decided_by: string | null;
  decided_at: string | null;
  claimed_key: { city_code: string; town_code: string; section_code: string; building_no: string; sub_no: string };
  later: RawSide;
  earlier: RawSide;
  contacts: RawContact[];
  open_reason: OwnershipConflictOpenReason | null;
  earlier_live_count: number;
  unlinked_live_count: number;
  existing_roster: {
    printed_on: string;
    ownership_type: 'sole' | 'common' | 'joint';
    rows: Array<{
      row_no: number;
      registration_seq: string | null;
      holder_masked: string;
      share_num: number;
      share_den: number;
      share_presumed: boolean;
      link: 'live' | 'lapsed' | null;
    }>;
  } | null;
}

const iso = (value: string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

function toSide(raw: RawSide): OwnershipConflictSide {
  return {
    orgId: raw.org_id,
    orgName: raw.org_name,
    nodeId: raw.node_id,
    submissionId: raw.submission_id,
    holderMasked: raw.holder_masked,
    verifiedAt: iso(raw.verified_at),
    acquiredAt: null,
  };
}

/** 項目的衝突個案。沒有回 null。平台脈絡。 */
export async function getConflict(tx: OrgTx, itemId: string): Promise<OwnershipConflictView | null> {
  const { rows } = await tx.query<{ c: RawConflict | null }>('SELECT registry.ownership_conflict_detail($1) AS c', [itemId]);
  const c = rows[0]?.c;
  if (!c) return null;
  return {
    id: c.id,
    itemId: c.item_id,
    status: c.status,
    createdAt: new Date(c.created_at).toISOString(),
    decision: c.decision,
    decisionBasis: c.decision_basis,
    decisionReason: c.decision_reason,
    affectedCaseCount: c.affected_case_count,
    decidedBy: c.decided_by,
    decidedAt: iso(c.decided_at),
    claimedKey: {
      cityCode: c.claimed_key.city_code,
      townCode: c.claimed_key.town_code,
      sectionCode: c.claimed_key.section_code,
      buildingNo: c.claimed_key.building_no,
      subNo: c.claimed_key.sub_no,
    },
    later: toSide(c.later),
    earlier: toSide(c.earlier),
    contacts: c.contacts.map(
      (k): OwnershipConflictContact => ({
        id: k.id,
        target: k.target,
        channel: k.channel,
        outcome: k.outcome,
        contactedAt: new Date(k.contacted_at).toISOString(),
        recordedBy: k.recorded_by,
        recordedAt: new Date(k.recorded_at).toISOString(),
      }),
    ),
    openReason: c.open_reason ?? null,
    earlierLiveCount: Number(c.earlier_live_count ?? 0),
    unlinkedLiveCount: Number(c.unlinked_live_count ?? 0),
    existingRoster: c.existing_roster ? toRosterView(c.existing_roster) : null,
  };
}

function toRosterView(raw: NonNullable<RawConflict['existing_roster']>): OwnershipConflictRosterView {
  return {
    printedOn: raw.printed_on,
    ownershipType: raw.ownership_type,
    rows: raw.rows.map((r) => ({
      rowNo: r.row_no,
      registrationSeq: r.registration_seq,
      holderMasked: r.holder_masked,
      shareNum: r.share_num,
      shareDen: r.share_den,
      sharePresumed: r.share_presumed,
      link: r.link,
    })),
  };
}

/** 記一筆聯絡。項目沒有個案回 not_found，個案已決定回 decided（#1521）。平台脈絡。時間不合格丟 22023。 */
export async function insertContact(
  tx: OrgTx,
  itemId: string,
  contactId: string,
  form: { target: OwnershipConflictContactTarget; channel: OwnershipConflictContactChannel; outcome: string; contactedAt: Date | null },
): Promise<'recorded' | 'not_found' | 'decided'> {
  const { rows } = await tx.query<{ outcome: 'recorded' | 'not_found' | 'decided' }>('SELECT outcome FROM registry.record_ownership_contact($1, $2, $3, $4, $5, $6)', [
    itemId,
    contactId,
    form.target,
    form.channel,
    form.outcome,
    form.contactedAt,
  ]);
  return rows[0].outcome;
}

export interface ConflictNotice {
  id: string;
  kind: string;
  title: string;
  body: string;
}

/** 失效通知的固定內容。ids 是預先產生的通知編號，資料庫函式依序取用，數量不得少於失效的節點數。 */
export interface ConflictLapsedNotice {
  kind: string;
  title: string;
  body: string;
  ids: string[];
}

/** 決定函式回的結果。後三種是「不能做，什麼都沒寫」，needs_confirmation 是後來的成立沒帶第二道確認。 */
export type DecideConflictOutcome = OwnershipConflictDecision | 'not_found' | 'already_decided' | 'needs_confirmation' | ConflictBlockCode;

export type DecideConflictRow = { outcome: DecideConflictOutcome; affectedCaseCount: number; lapsedCount: number };

/**
 * 決定。後來的一方的 operator 脈絡。通知由呼叫端依決定提供，資料庫只檢查形狀並寫進各自的組織。
 * 不合格的輸入丟 22023，個案或項目狀態不符丟 55000。後來的成立要帶 confirmOwnershipChange: true。
 * 決定不能做時不丟錯，回 outcome 是錯誤碼（draft_older_than_roster、coexist_roster_mismatch、conflict_needs_reopen）或 needs_confirmation，什麼都沒寫。
 */
export async function decideConflict(
  tx: OrgTx,
  itemId: string,
  decision: { decision: OwnershipConflictDecision; reason: string; basis: OwnershipConflictBasis | null },
  decisionId: string,
  notices: { later: ConflictNotice; earlier: ConflictLapsedNotice | null },
  confirmOwnershipChange = false,
): Promise<DecideConflictRow> {
  const { rows } = await tx.query<{ outcome: DecideConflictRow['outcome']; affected_case_count: number; lapsed_count: number }>(
    'SELECT outcome, affected_case_count, lapsed_count FROM registry.decide_ownership_conflict($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)',
    [
      itemId,
      decision.decision,
      decision.reason,
      decision.basis,
      decisionId,
      JSON.stringify(notices.later),
      notices.earlier ? JSON.stringify(notices.earlier) : null,
      confirmOwnershipChange,
    ],
  );
  return { outcome: rows[0].outcome, affectedCaseCount: Number(rows[0].affected_case_count), lapsedCount: Number(rows[0].lapsed_count) };
}

interface RawDecisionPreview {
  decision: OwnershipConflictDecision;
  status: 'open' | 'decided';
  allowed?: boolean;
  block_code?: ConflictBlockCode | null;
  branch?: string | null;
  needs_confirmation?: boolean;
  lapsing_org_count?: number;
  active_case_count?: number;
}

/**
 * 預覽一種決定會做什麼（MIL-225 資料段三）。平台脈絡，唯讀：不進登錄方的組織，不寫任何表與鏈。
 * 項目沒有個案回 null。個案已決定回 status 是 decided。結果只代表現在，決定時資料庫在鎖內重算。
 */
export async function previewDecision(tx: OrgTx, itemId: string, decision: OwnershipConflictDecision): Promise<OwnershipConflictDecisionPreview | null> {
  const { rows } = await tx.query<{ r: RawDecisionPreview | null }>('SELECT registry.preview_ownership_conflict($1, $2) AS r', [itemId, decision]);
  const r = rows[0]?.r;
  if (!r) return null;
  return {
    decision: r.decision,
    status: r.status,
    allowed: r.allowed ?? false,
    blockCode: r.block_code ?? null,
    branch: r.branch ?? null,
    needsConfirmation: r.needs_confirmation ?? false,
    lapsingOrgCount: r.lapsing_org_count ?? 0,
    activeCaseCount: r.active_case_count ?? 0,
  };
}
