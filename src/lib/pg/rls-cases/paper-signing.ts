// 紙本簽署的確認連結（MIL-248，migration 0050_signing）。兩張 org 表只增不改，一張 control 路由表只經觸發器寫入。
// 這兩張表沒有 case_id，也沒有成員讀取政策（只有 org_isolation），所以不登記 caseScopedReads。
// 四個 app_rw 能執行的函式在 org schema（確認頁資料、確認或否認、讀掃描檔），不是 registry 函式，所以不需要揭露登記。
// 誰能呼叫、回什麼、為什麼寫在 migration 0050_signing 的註解與 Linear MIL-248 的留言，行為測試在 src/lib/paper-signing/。
import { createHash } from 'node:crypto';
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { ControlTableException, OrgTableCase, RlsRegistration } from './types';

// 全域的 party 固定一個：兩個組織各寫一列都要成功（陷阱 6），control.parties 不屬於任何組織。
// 編號不得與其他模組的滲透 party 相同（PEN1 到 PEN5 已被占用）：真實 PostgreSQL 的測試共用同一個資料庫
export const PENETRATION_PAPER_PARTY = '0000000000000000000000PEN6';

/** 建一個紙本任務、兩位簽署人與紙本簽署登記。觸發器要求上傳者等於 app.party_id，所以先設 app.party_id。 */
export async function seedPaperSigning(tx: OrgTx, orgId: string): Promise<{ id: string; taskId: string; signerId: string }> {
  await tx.query(
    `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'penetration-paper@example.com', '滲透測試紙本簽署人') ON CONFLICT DO NOTHING`,
    [PENETRATION_PAPER_PARTY],
  );
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [PENETRATION_PAPER_PARTY]);
  const contractId = newUlid();
  await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
  const taskId = newUlid();
  await tx.query(
    `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id)
     VALUES ($1, $2, 'paper', 'penetration-paper-ref', 'contract', $3)`,
    [taskId, orgId, contractId],
  );
  const signerId = newUlid();
  await tx.query(
    `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email)
     VALUES ($1, $2, $3, 0, 'party_b', '滲透測試對方', 'penetration-b@example.com'),
            ($4, $2, $3, 1, 'party_a', '滲透測試主辦方', 'penetration-a@example.com')`,
    [signerId, orgId, taskId, newUlid()],
  );
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.paper_signings
       (id, org_id, sign_task_id, signed_on, declared_scan_complete, declared_counterparty_informed, declared_authorized,
        declaration_version, host_role, scan_key, scan_sha256, scan_byte_size, uploaded_by)
     VALUES ($1, $2, $3, '2026-01-01', true, true, true, 'v1', 'party_a', $4, repeat('a', 64), 1, $5)`,
    [id, orgId, taskId, `org/${orgId}/paper-scans/${id}/scan.pdf`, PENETRATION_PAPER_PARTY],
  );
  return { id, taskId, signerId };
}

const orgTables: Record<string, OrgTableCase> = {
  'org.paper_signings': {
    appendOnly: true,
    seed: (tx, orgId) => seedPaperSigning(tx, orgId).then((seeded) => seeded.id),
  },
  'org.paper_confirmations': {
    appendOnly: true,
    async seed(tx, orgId) {
      const { id: signingId, signerId } = await seedPaperSigning(tx, orgId);
      const id = newUlid();
      // 碼的雜湊在 control.paper_confirmation_routes 全域唯一，所以含組織編號。兩個組織各寫一列都要成功
      await tx.query(
        `INSERT INTO org.paper_confirmations (id, org_id, paper_signing_id, signer_id, code_hash, issued_by, snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          id,
          orgId,
          signingId,
          signerId,
          createHash('sha256').update(`penetration:${orgId}`).digest('hex'),
          PENETRATION_PAPER_PARTY,
          JSON.stringify({
            document_name: '滲透測試文件',
            practice_name: '滲透測試業者',
            party_a_title: '出租人',
            party_a_name: '滲透測試甲',
            party_b_title: '承租人',
            party_b_name: '滲透測試乙',
            property_address: '滲透測試地址',
            seat_title: '承租人',
          }),
        ],
      );
      return id;
    },
  },
};

const controlTables: Record<string, ControlTableException> = {
  'control.paper_confirmation_routes': {
    reason:
      '公開的確認入口沒有組織脈絡，靠它由連結碼的雜湊查出組織與連結列（同 control.sign_task_routes，ADR-0012 決議 5）。' +
      '只存雜湊、組織與連結編號。只由 org.paper_confirmations 的 AFTER INSERT 觸發器（定義者）寫入，app_rw 沒有任何權限，只有四個公開函式讀。' +
      '路由列指到的連結列必須有相同的 code_hash，偽造路由列讀不到任何資料',
    appRw: [],
  },
};

export const paperSigningRls: RlsRegistration = { orgTables, controlTables };
