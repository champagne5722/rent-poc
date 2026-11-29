import type { PGliteInterface } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import type { StatutoryCaseKind } from '../cases/case-kind';
import type { MandateRequestKind, StoredStatus } from '../mandate-requests/status';
import { establishDirect } from './established-test-kit';
import { asRole } from './test-harness';
import { newUlid } from './ulid';
import type { WithTx } from './with-tx';

// 測試用：申請、租賃單位、案件的種子資料（PGlite）。MIL-210 後半資料段一寫在 practice-visibility.test.ts，MIL-239 抽出共用。
// 直接用 app_owner 寫，繞過函式，只給 schema 與函式測試用。

export const HOUR = 3_600_000;
export const hashOf = (n: string) => createHash('sha256').update(n).digest('hex');

export interface RequestKitEnv {
  db: PGliteInterface;
  withTx: WithTx;
  ownerOrg: string;
  practiceOrg: string;
  ownerParty: string;
  practiceParty: string;
  entityId: string;
}

export interface SeededUnit {
  unitId: string;
  propertyId: string;
  anchorId: string;
}

export interface SeedRequestOptions {
  kind?: MandateRequestKind;
  hoursSinceAccepted?: number;
  contractSent?: boolean;
  /** 送出者的 party。預設是 env.ownerParty。傳 null 是舊的申請（沒有記錄）。 */
  submittedBy?: string | null;
  /** 屋主同意告知的版本（MIL-212）。預設 1。傳 null 是還沒同意告知，業者讀不到委託人。 */
  principalNoticeVersion?: number | null;
  ownerOrg?: string;
}

export function createRequestKit(getEnv: () => RequestKitEnv) {
  const owner = <T>(fn: () => Promise<T>) => asRole(getEnv().db, 'app_owner', fn);
  let managerSeq = 0;
  let buildingSeq = 0;

  /** 建兩個組織、兩個 party 與業者的執業主體。呼叫端在每個測試的開頭呼叫。 */
  async function seedBase(extraPracticeOrgs: readonly string[] = []): Promise<void> {
    const env = getEnv();
    await owner(async () => {
      await env.db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '王先生', 'owner'), ($2, '甲業者', 'practice')`, [env.ownerOrg, env.practiceOrg]);
      for (const [i, orgId] of extraPracticeOrgs.entries()) {
        await env.db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, $2, 'practice')`, [orgId, `其他業者${i}`]);
      }
      for (const [partyId, label, name] of [
        [env.ownerParty, 'owner', '王大明'],
        [env.practiceParty, 'practice', '甲業者員工'],
      ] as const) {
        await env.db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${label}-kit@example.com`, name]);
      }
      await env.db.query(
        `INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`,
        [env.entityId, env.practiceOrg],
      );
    });
  }

  async function seedManager(): Promise<string> {
    const env = getEnv();
    managerSeq += 1;
    const party = newUlid();
    const practitioner = newUlid();
    const employment = newUlid();
    const serial = String(400000 + managerSeq);
    const key = `rental_housing_manager:112:內授營:${serial}`;
    await owner(async () => {
      await env.db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `kit-mgr-${managerSeq}-${party.toLowerCase()}@example.com`, `管理人員${managerSeq}`]);
      await env.db.query(
        `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
         VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
        [practitioner, party, serial, key],
      );
      await env.db.query(
        `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
         VALUES ($1, $2, $3, 'rental_housing_manager', $4, 'verified', '2026-01-01')`,
        [employment, practitioner, key, env.entityId],
      );
    });
    return employment;
  }

  /**
   * 屋主登錄一個租賃單位。established：讓物件成立（補建號、填成立時間、建已核對的節點）。
   * ownerHolds：在 registry.verified_ownership_keys 寫一列，代表屋主的節點是活的（真實流程由核對判定函式寫入）。
   */
  async function seedUnit(options: { established: boolean; ownerHolds: boolean } = { established: true, ownerHolds: true }, orgId?: string, partyId?: string): Promise<SeededUnit> {
    const env = getEnv();
    const ownerOrg = orgId ?? env.ownerOrg;
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await env.withTx({ kind: 'org', orgId: ownerOrg, partyId: partyId ?? env.ownerParty }, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
      await tx.query(
        `INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, note, default_rent) VALUES ($1, $2, $3, '屋主的自訂名稱', '台北市大安區某路 1 號', '屋主的備註', 30000)`,
        [propertyId, ownerOrg, unitId],
      );
      buildingSeq += 1;
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '02', '0021', String(20000 + buildingSeq), newUlid()]);
    });
    if (options.established) await establishDirect(env.db, ownerOrg, anchorId);
    if (options.established && options.ownerHolds) await writeVerifiedKey(ownerOrg, anchorId, 20000 + buildingSeq);
    return { unitId, propertyId, anchorId };
  }

  async function writeVerifiedKey(ownerOrg: string, anchorId: string, building: number): Promise<void> {
    const env = getEnv();
    await owner(async () => {
      await env.db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
      try {
        const { rows } = await env.db.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND status = 'verified'`, [anchorId]);
        await env.db.query(
          `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
           VALUES ($1, $2, $3, 'A', '02', '0021', $4, '')`,
          [rows[0].id, ownerOrg, anchorId, String(building)],
        );
      } finally {
        await env.db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
  }

  /** 屋主賣掉房子：已驗證的鍵消失，申請對這個單位立刻無效。 */
  async function removeOwnerKey(anchorId: string): Promise<void> {
    const env = getEnv();
    await owner(async () => {
      await env.db.query('DELETE FROM registry.verified_ownership_keys WHERE anchor_id = $1', [anchorId]);
    });
  }

  /** 讓物件變成「還沒成立」（只給案例表的降級情境用）。 */
  async function unestablish(anchorId: string): Promise<void> {
    const env = getEnv();
    await owner(async () => {
      await env.db.query('ALTER TABLE registry.anchors DISABLE TRIGGER anchors_established_guard');
      try {
        await env.db.query('UPDATE registry.anchors SET established_at = NULL WHERE id = $1', [anchorId]);
      } finally {
        await env.db.query('ALTER TABLE registry.anchors ENABLE TRIGGER anchors_established_guard');
      }
    });
  }

  /** 直接寫一份指定狀態的申請（走 app_owner），含指定的租賃單位。接受過的狀態往前推 hoursSinceAccepted 小時。 */
  async function seedRequest(status: StoredStatus, unitIds: readonly string[], options: SeedRequestOptions = {}): Promise<string> {
    const env = getEnv();
    const id = newUlid();
    const accepted = ['accepted', 'ended', 'completed'].includes(status);
    const manager = accepted ? await seedManager() : null;
    const now = Date.now();
    const created = new Date(now - 3000 * HOUR);
    const submittedAt = status === 'pending_owner' ? null : new Date(now - 1000 * HOUR);
    const acceptedAt = accepted ? new Date(now - (options.hoursSinceAccepted ?? 1) * HOUR) : null;
    const submitter = options.submittedBy === undefined ? env.ownerParty : options.submittedBy;
    await owner(async () => {
      await env.db.query(
        `INSERT INTO registry.mandate_requests
           (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at,
            owner_org_id, claimed_at, submitted_at, withdrawn_at, accepted_at, manager_employment_id, contract_sent_at, closed_at, closed_by,
            submitted_by_party_id, principal_notice_version, principal_notice_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
        [
          id, options.kind ?? 'management', env.practiceOrg, env.entityId, env.practiceParty, hashOf(id), status, created, new Date(created.getTime() + 168 * HOUR),
          options.ownerOrg ?? env.ownerOrg, created, submittedAt,
          status === 'withdrawn' ? submittedAt : null,
          acceptedAt, manager,
          options.contractSent ? new Date(now - 10 * HOUR) : null,
          status === 'ended' || status === 'declined' ? new Date(now - HOUR) : null,
          status === 'ended' ? 'owner' : status === 'declined' ? 'practice' : null,
          submittedAt === null ? null : submitter,
          // 送出者已同意告知（MIL-212）：讀委託人要有告知版本。沒有送出者的舊申請沒有版本
          submittedAt === null || submitter === null ? null : (options.principalNoticeVersion === undefined ? 1 : options.principalNoticeVersion),
          submittedAt === null || submitter === null || options.principalNoticeVersion === null ? null : submittedAt,
        ],
      );
      for (const u of unitIds) await env.db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, u]);
    });
    return id;
  }

  /** 直接改申請的狀態（走 app_owner）。 */
  async function setRequestStatus(requestId: string, status: StoredStatus): Promise<void> {
    const env = getEnv();
    await owner(async () => {
      await env.db.query('UPDATE registry.mandate_requests SET status = $2 WHERE id = $1', [requestId, status]);
    });
  }

  /** 屋主結束申請（直接寫狀態，同時填結束時間與一方）。 */
  async function endRequest(requestId: string): Promise<void> {
    const env = getEnv();
    await owner(async () => {
      await env.db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [requestId]);
    });
  }

  /** 在業者的組織建一個案件（走 app_owner，觸發器照常生效）。state 先以 draft 寫入，再直接改成指定的狀態。 */
  async function seedCase(
    requestId: string | null,
    unitId: string,
    options: { caseKind?: StatutoryCaseKind; state?: string; orgId?: string } = {},
  ): Promise<string> {
    const env = getEnv();
    const caseKind = options.caseKind ?? 'management';
    const orgId = options.orgId ?? env.practiceOrg;
    const id = newUlid();
    await owner(async () => {
      await env.db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      try {
        await env.db.query(
          `INSERT INTO org.cases (id, org_id, kind, state, case_kind, business_type, title, rental_unit_id, source_request_id)
           VALUES ($1, $2, $3, 'draft', $4, $5, '測試案件', $6, $7)`,
          [id, orgId, caseKind === 'management' ? 'management' : 'lease', caseKind, caseKind === 'lease' ? 'managed' : null, unitId, requestId],
        );
        // 委託管理案件涵蓋的租賃單位由目前合約的清單決定（MIL-212）：給案件一份草稿合約，清單有這個單位
        if (caseKind === 'management' && requestId !== null) {
          const contractId = newUlid();
          await env.db.query(
            `INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields, case_id)
             VALUES ($1, $2, NULL, 'management', 'draft', '{}'::jsonb, '[]'::jsonb, $3)`,
            [contractId, orgId, id],
          );
          await env.db.query(
            `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
             VALUES ($1, $2, $3, 0, $4, '物件', '地址', '[]'::jsonb, $5)`,
            [newUlid(), orgId, contractId, newUlid(), unitId],
          );
          await env.db.query('UPDATE org.cases SET current_contract_id = $2 WHERE id = $1', [id, contractId]);
        }
        if (options.state && options.state !== 'draft') await env.db.query('UPDATE org.cases SET state = $2 WHERE id = $1', [id, options.state]);
      } finally {
        await env.db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    return id;
  }

  /** 直接改案件的狀態（走 app_owner）。 */
  async function setCaseState(orgId: string, caseId: string, state: string): Promise<void> {
    const env = getEnv();
    await owner(async () => {
      await env.db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      try {
        await env.db.query('UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, state]);
      } finally {
        await env.db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
  }

  /** 給案件一份合約並讓它指向合約。status 預設 completed（全員簽完）。 */
  async function attachContract(orgId: string, caseId: string, status = 'completed'): Promise<string> {
    const env = getEnv();
    const contractId = newUlid();
    await owner(async () => {
      await env.db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      try {
        // 新合約沿用案件原本合約的清單（MIL-212）：案件涵蓋的租賃單位由目前合約的清單決定，換合約不能讓案件什麼都不涵蓋
        const previous = await env.db.query<{ current_contract_id: string | null }>('SELECT current_contract_id FROM org.cases WHERE id = $1', [caseId]);
        await env.db.query(
          `INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields, case_id)
           VALUES ($1, $2, NULL, 'management', 'draft', '{}'::jsonb, '[]'::jsonb, $3)`,
          [contractId, orgId, caseId],
        );
        const oldId = previous.rows[0]?.current_contract_id ?? null;
        // 案件原本沒有合約：清單放案件記的那個租賃單位。申請含多個單位的測試，其他單位用 seedCase 或自己寫清單
        const own = await env.db.query<{ rental_unit_id: string | null; case_kind: string; source_request_id: string | null }>(
          'SELECT rental_unit_id, case_kind, source_request_id FROM org.cases WHERE id = $1',
          [caseId],
        );
        if (!oldId && own.rows[0]?.case_kind === 'management' && own.rows[0].source_request_id && own.rows[0].rental_unit_id) {
          await env.db.query(
            `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
             VALUES (registry.new_ulid(), $1, $2, 0, registry.new_ulid(), '物件', '地址', '[]'::jsonb, $3)`,
            [orgId, contractId, own.rows[0].rental_unit_id],
          );
        }
        if (oldId) {
          await env.db.query(
            `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
             SELECT registry.new_ulid(), org_id, $2, position, property_id, property_name, property_address, scopes, rental_unit_id
               FROM org.contract_mandate_items WHERE org_id = $3 AND contract_id = $1`,
            [oldId, contractId, orgId],
          );
        }
        await env.db.query('UPDATE org.cases SET current_contract_id = $2 WHERE id = $1', [caseId, contractId]);
        if (status !== 'draft') await env.db.query('UPDATE org.contracts SET status = $2 WHERE id = $1', [contractId, status]);
      } finally {
        await env.db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    return contractId;
  }

  return { owner, seedBase, seedManager, seedUnit, removeOwnerKey, unestablish, seedRequest, setRequestStatus, endRequest, seedCase, setCaseState, attachContract };
}
