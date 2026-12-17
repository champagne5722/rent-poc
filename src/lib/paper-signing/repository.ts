import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { confirmationLinkPath, generateConfirmationCode, hashConfirmationCode } from './code';
import type { ConfirmationSnapshot } from './snapshot';

// 紙本簽署的資料層，業者端（MIL-248 資料段，migration 0050_signing）。組織脈絡內呼叫。
// 規則：
// - 兩張表只增不改，守門在資料庫的觸發器（org.paper_signings_before_insert、org.paper_confirmations_before_insert 與 before_update）。
//   這裡只組 SQL，不重複判斷。觸發器的拒絕會以資料庫錯誤丟出，呼叫端（MIL-249 的 route）轉成 409 或 400。
// - 連結碼只在 issueConfirmationLink 的回傳值出現一次，資料庫只存 SHA-256。
// - 平台不寄信。呼叫端把 path 交給業者，業者在系統外交給對方。
// - 發出與作廢的人取自交易脈絡（app.party_id），沒有參數可以指定。

export interface PaperSigningInput {
  /** 本列的 ID。必須是上傳前先產生的 ULID：掃描檔的物件鍵（paperScanKey）含這個值。 */
  id: string;
  signTaskId: string;
  /** 業者說的簽署日，YYYY-MM-DD（台北日期），不得晚於今天。 */
  signedOn: string;
  /** 三項聲明必須全部為真，資料庫也有 CHECK。 */
  declarations: { scanComplete: true; counterpartyInformed: true; authorized: true };
  declarationVersion: string;
  /** 主辦方自己的當事人席位。代管租賃是 null（兩位當事人都是對方）。 */
  hostRole: 'party_a' | 'party_b' | null;
  scan: { key: string; sha256: string; byteSize: number };
}

/** 記一筆紙本簽署登記。上傳者取自交易脈絡。 */
export async function recordPaperSigning(tx: OrgTx, input: PaperSigningInput): Promise<void> {
  await tx.query(
    `INSERT INTO org.paper_signings
       (id, org_id, sign_task_id, signed_on, declared_scan_complete, declared_counterparty_informed, declared_authorized,
        declaration_version, host_role, scan_key, scan_sha256, scan_byte_size, uploaded_by)
     VALUES ($1, current_setting('app.org_id', true), $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, current_setting('app.party_id', true))`,
    [
      input.id,
      input.signTaskId,
      input.signedOn,
      input.declarations.scanComplete,
      input.declarations.counterpartyInformed,
      input.declarations.authorized,
      input.declarationVersion,
      input.hostRole,
      input.scan.key,
      input.scan.sha256,
      input.scan.byteSize,
    ],
  );
}

export interface PaperSigningRow {
  id: string;
  signTaskId: string;
  signedOn: string;
  hostRole: 'party_a' | 'party_b' | null;
  scanKey: string;
  scanSha256: string;
  scanByteSize: number;
  /** 業者上傳時的三項聲明的版本（MIL-249）。 */
  declarationVersion: string;
  /** 上傳的時間，資料庫的 now()。 */
  uploadedAt: Date;
}

/** 依簽署任務找紙本簽署登記。找不到回 null。 */
export async function getPaperSigningByTask(tx: OrgTx, signTaskId: string): Promise<PaperSigningRow | null> {
  const { rows } = await tx.query<{
    id: string;
    sign_task_id: string;
    signed_on: string;
    host_role: 'party_a' | 'party_b' | null;
    scan_key: string;
    scan_sha256: string;
    scan_byte_size: string | number;
    declaration_version: string;
    created_at: Date | string;
  }>(
    `SELECT id, sign_task_id, signed_on::text AS signed_on, host_role, scan_key, scan_sha256, scan_byte_size,
            declaration_version, created_at
       FROM org.paper_signings WHERE org_id = current_setting('app.org_id', true) AND sign_task_id = $1`,
    [signTaskId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    signTaskId: r.sign_task_id,
    signedOn: r.signed_on,
    hostRole: r.host_role,
    scanKey: r.scan_key,
    scanSha256: r.scan_sha256,
    scanByteSize: Number(r.scan_byte_size),
    declarationVersion: r.declaration_version,
    uploadedAt: new Date(r.created_at),
  };
}

export interface CounterpartSeat {
  signerId: string;
  role: 'party_a' | 'party_b';
  name: string;
}

/**
 * 需要確認的對方席位：這個任務的簽署人中，角色是當事人（party_a 或 party_b）而且不是主辦方自己的席位。
 * 專任管理人員與經紀人不確認。資料庫判斷「全部確認」用同一個條件（org.answer_paper_confirmation）。
 */
export async function listCounterpartSeats(tx: OrgTx, paperSigningId: string): Promise<CounterpartSeat[]> {
  const { rows } = await tx.query<{ id: string; role: 'party_a' | 'party_b'; name: string }>(
    `SELECT s.id, s.role, s.name
       FROM org.paper_signings ps
       JOIN org.signers s ON s.org_id = ps.org_id AND s.sign_task_id = ps.sign_task_id
      WHERE ps.id = $1 AND s.role IN ('party_a', 'party_b') AND s.role IS DISTINCT FROM ps.host_role
      ORDER BY s.position`,
    [paperSigningId],
  );
  return rows.map((r) => ({ signerId: r.id, role: r.role, name: r.name }));
}

export interface IssuedLink {
  confirmationId: string;
  /** 連結碼的明碼。只在這次回傳出現，資料庫只存雜湊。 */
  code: string;
  /** 站內路徑 /confirm/<碼>。 */
  path: string;
  expiresAt: Date;
}

/**
 * 替一個對方席位發出確認連結。期限（7 天）由資料庫決定。
 * 這個席位已有未作廢的連結時，資料庫的部分唯一索引會拒絕，要換新的連結請用 reissueConfirmationLink。
 */
export async function issueConfirmationLink(
  tx: OrgTx,
  input: { paperSigningId: string; signerId: string; snapshot: ConfirmationSnapshot },
): Promise<IssuedLink> {
  const code = generateConfirmationCode();
  const confirmationId = newUlid();
  const { rows } = await tx.query<{ expires_at: Date | string }>(
    `INSERT INTO org.paper_confirmations (id, org_id, paper_signing_id, signer_id, code_hash, issued_by, snapshot)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, current_setting('app.party_id', true), $5::jsonb)
     RETURNING expires_at`,
    [confirmationId, input.paperSigningId, input.signerId, hashConfirmationCode(code), JSON.stringify(input.snapshot)],
  );
  return { confirmationId, code, path: confirmationLinkPath(code), expiresAt: new Date(rows[0].expires_at) };
}

/** 作廢一個連結。已作廢或已有結果的連結不能作廢，回 false。 */
export async function revokeConfirmationLink(tx: OrgTx, confirmationId: string): Promise<boolean> {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE org.paper_confirmations
        SET revoked_at = now(), revoked_by = current_setting('app.party_id', true)
      WHERE id = $1 AND revoked_at IS NULL AND outcome IS NULL
      RETURNING id`,
    [confirmationId],
  );
  return rows.length > 0;
}

export class ConfirmationAlreadyAnsweredError extends Error {
  constructor() {
    super('這個席位的對方已經確認或否認，不能重發連結');
    this.name = 'ConfirmationAlreadyAnsweredError';
  }
}

export interface ReissuedLink extends IssuedLink {
  /** 被作廢的舊連結編號。這個席位原本沒有未作廢的連結時是 null。稽核事件記它。 */
  replacedConfirmationId: string | null;
}

/**
 * 作廢這個席位目前的連結（如果有），再發一個新的。舊碼立刻無效。
 * 這個席位已確認或否認時丟 ConfirmationAlreadyAnsweredError：結果寫入後不能改，也不能重發。
 */
export async function reissueConfirmationLink(
  tx: OrgTx,
  input: { paperSigningId: string; signerId: string; snapshot: ConfirmationSnapshot },
): Promise<ReissuedLink> {
  const { rows } = await tx.query<{ id: string; outcome: string | null }>(
    `SELECT id, outcome FROM org.paper_confirmations
      WHERE paper_signing_id = $1 AND signer_id = $2 AND revoked_at IS NULL
      FOR UPDATE`,
    [input.paperSigningId, input.signerId],
  );
  const live = rows[0];
  if (live) {
    if (live.outcome !== null) throw new ConfirmationAlreadyAnsweredError();
    // 同時有人回答時，作廢的條件（還沒有結果）不成立，回 false。這時也不能重發
    if (!(await revokeConfirmationLink(tx, live.id))) throw new ConfirmationAlreadyAnsweredError();
  }
  return { ...(await issueConfirmationLink(tx, input)), replacedConfirmationId: live?.id ?? null };
}

export type SeatStatus = 'no_link' | 'pending' | 'expired' | 'confirmed' | 'declined';

export interface SeatConfirmation {
  signerId: string;
  role: 'party_a' | 'party_b';
  name: string;
  status: SeatStatus;
  confirmationId: string | null;
  expiresAt: Date | null;
  outcomeAt: Date | null;
  noticeVersion: string | null;
  statementVersion: string | null;
}

/**
 * 業者端看每位對方席位的確認狀態。只看目前未作廢的連結：
 * 沒有連結是 no_link，已過期未回答是 expired，已回答是 confirmed 或 declined。
 * 逾期不視為確認，所以 expired 與 pending 一樣不代表任何結果。
 */
export async function listSeatConfirmations(tx: OrgTx, paperSigningId: string): Promise<SeatConfirmation[]> {
  const { rows } = await tx.query<{
    signer_id: string;
    role: 'party_a' | 'party_b';
    name: string;
    id: string | null;
    expires_at: Date | string | null;
    outcome: 'confirmed' | 'declined' | null;
    outcome_at: Date | string | null;
    notice_version: string | null;
    statement_version: string | null;
    expired: boolean | null;
  }>(
    `SELECT s.id AS signer_id, s.role, s.name, c.id, c.expires_at, c.outcome, c.outcome_at, c.notice_version, c.statement_version,
            (c.expires_at <= now()) AS expired
       FROM org.paper_signings ps
       JOIN org.signers s ON s.org_id = ps.org_id AND s.sign_task_id = ps.sign_task_id
       LEFT JOIN org.paper_confirmations c
              ON c.org_id = ps.org_id AND c.paper_signing_id = ps.id AND c.signer_id = s.id AND c.revoked_at IS NULL
      WHERE ps.id = $1 AND s.role IN ('party_a', 'party_b') AND s.role IS DISTINCT FROM ps.host_role
      ORDER BY s.position`,
    [paperSigningId],
  );
  return rows.map((r) => ({
    signerId: r.signer_id,
    role: r.role,
    name: r.name,
    status: r.id === null ? 'no_link' : (r.outcome ?? (r.expired ? 'expired' : 'pending')),
    confirmationId: r.id,
    expiresAt: r.expires_at === null ? null : new Date(r.expires_at),
    outcomeAt: r.outcome_at === null ? null : new Date(r.outcome_at),
    noticeVersion: r.notice_version,
    statementVersion: r.statement_version,
  }));
}
