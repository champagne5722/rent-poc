import { sha256Hex } from '../file-store/file-store';
import { withTx } from '../pg/database';
import { TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { ControlTx, OrgTx } from '../pg/with-tx';
import { paperScanKey } from './scan-key';
import { issueConfirmationLink, recordPaperSigning, type IssuedLink } from './repository';
import type { ConfirmationSnapshot } from './snapshot';

// 紙本簽署測試共用的資料準備（MIL-248）。連線身分是 app_rw，RLS 與觸發器照常生效。

export const SNAPSHOT: ConfirmationSnapshot = {
  document_name: '住宅租賃契約書',
  practice_name: '測試業者',
  party_a_title: '出租人',
  party_a_name: '林屋主',
  party_b_title: '承租人',
  party_b_name: '王小明',
  property_address: '台北市大安區測試路 1 號',
  seat_title: '承租人',
};

export const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, fn);
export const inControl = <T>(fn: (tx: ControlTx) => Promise<T>) => withTx({ kind: 'control' }, fn);

export type SeatRole = 'party_a' | 'party_b' | 'practitioner';

export interface PaperTask {
  orgId: string;
  contractId: string;
  taskId: string;
  taskRef: string;
  signingId: string;
  scanKey: string;
  /** 簽署人編號，鍵是角色。同一個角色有多位時是第一位。 */
  signerIds: Record<SeatRole, string | undefined>;
  signers: Array<{ id: string; role: SeatRole }>;
}

/**
 * 在組織內建一個紙本任務、簽署人與紙本簽署登記。
 * hostRole 是主辦方自己的席位。seats 依序是簽署人的角色。
 */
export async function newPaperTask(
  kit: RouteDb,
  options: { orgId?: string; hostRole: 'party_a' | 'party_b' | null; seats?: SeatRole[]; signedOn?: string; scan?: Uint8Array } = { hostRole: 'party_a' },
): Promise<PaperTask> {
  const orgId = options.orgId ?? kit.orgA;
  const seats = options.seats ?? ['party_b', 'practitioner', 'party_a'];
  const contractId = newUlid();
  const taskId = newUlid();
  const taskRef = newUlid();
  const signingId = newUlid();
  const scanKey = paperScanKey(orgId, signingId);
  const signers = seats.map((role) => ({ id: newUlid(), role }));
  await inOrg(orgId, async (tx) => {
    await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
    await tx.query(
      `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id)
       VALUES ($1, $2, 'paper', $3, 'contract', $4)`,
      [taskId, orgId, taskRef, contractId],
    );
    for (const [position, signer] of signers.entries()) {
      await tx.query(
        `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [signer.id, orgId, taskId, position, signer.role, `簽署人${position}`, `s${position}@example.com`],
      );
    }
    await recordPaperSigning(tx, {
      id: signingId,
      signTaskId: taskId,
      signedOn: options.signedOn ?? '2026-11-01',
      declarations: { scanComplete: true, counterpartyInformed: true, authorized: true },
      declarationVersion: 'paper-declaration-v1',
      hostRole: options.hostRole,
      scan: options.scan
        ? { key: scanKey, sha256: sha256Hex(options.scan), byteSize: options.scan.length }
        : { key: scanKey, sha256: 'a'.repeat(64), byteSize: 10 },
    });
  });
  const signerIds = {} as PaperTask['signerIds'];
  for (const signer of signers) signerIds[signer.role] ??= signer.id;
  return { orgId, contractId, taskId, taskRef, signingId, scanKey, signerIds, signers };
}

/** 替一個席位發出確認連結，回傳明碼。 */
export function issue(task: PaperTask, role: SeatRole, snapshot: ConfirmationSnapshot = SNAPSHOT): Promise<IssuedLink> {
  const signerId = task.signerIds[role];
  if (!signerId) throw new Error(`沒有 ${role} 席位`);
  return inOrg(task.orgId, (tx) => issueConfirmationLink(tx, { paperSigningId: task.signingId, signerId, snapshot }));
}

/**
 * 時間往前推。確認連結的觸發器不准改期限，測試暫時停用它。只有 app_owner 能做這件事，app_rw 沒有這個權限。
 */
export async function ageConfirmation(kit: RouteDb, orgId: string, confirmationId: string, days: number): Promise<void> {
  await kit.asOwner(async (db) => {
    // 表有 FORCE RLS，擁有者也要有組織脈絡才改得到列
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    await db.query('ALTER TABLE org.paper_confirmations DISABLE TRIGGER paper_confirmations_before_update');
    await db.query(
      `UPDATE org.paper_confirmations
          SET created_at = created_at - ($2 || ' days')::interval, expires_at = expires_at - ($2 || ' days')::interval
        WHERE id = $1`,
      [confirmationId, String(days)],
    );
    await db.query('ALTER TABLE org.paper_confirmations ENABLE TRIGGER paper_confirmations_before_update');
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}
