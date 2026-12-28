import { expect } from 'vitest';
import { runScanTimers, type ScanTimersResult } from '../jobs/scan-timers';
import { timerRegistry } from '../jobs/timers';
import { taiwanDate } from '../cases';
import { withTx } from '../pg/database';
import { TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg, type ActiveMandate, type GrantedProperty } from './entry-test-kit';
import { ATTACH_CONTRACT_SQL } from './link-sql';
import { createCaseFromProperty } from './property-entry';
import { insertCaseMember } from './repository';

// 換手測試的資料（#1594）。委託真正生效，租賃案件走正式的建立函式，換手走正式的入口（終止的 route、每日排程）。只給測試用。
// 屋主是 kit.orgB 的管理員 OWNER，業者是 kit.orgA。

export const OWNER = newUlid();
export const OWNER_USER = newUlid();
export const TENANT = newUlid();

/** 台灣日期的今天加幾天。 */
export const day = (offset: number): string => taiwanDate(new Date(Date.now() + offset * 86_400_000));
/** 台灣日期當天 00:00。 */
export const midnight = (date: string): Date => new Date(`${date}T00:00:00+08:00`);

export interface ManagedLease {
  granted: GrantedProperty;
  mandate: ActiveMandate;
  leaseCaseId: string;
  contractId: string;
}

/** 預設不帶是誰：帶受託人本人的話，換手之後還讀得到自己那一列席位，看不出業者讀不讀得到案件（#1594 盲審）。 */
export const inOrg = <T>(orgId: string, sql: string, params: unknown[] = [], partyId?: string) =>
  withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<T>(sql, params)).rows);

/**
 * 用資料表擁有者的身分讀一個組織的資料，不經過 withTx。
 * withTx 的每個交易開始時會補完到期的換手（#1594），所以要觀察「還沒有任何新版程式的交易碰過」的狀態時，只能這樣讀。
 */
export const rawRows = <T>(kit: RouteDb, orgId: string, sql: string, params: unknown[] = []): Promise<T[]> =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return (await db.query<T>(sql, params)).rows;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

/** 換手上線的那一刻：migration 0575 記下這時已經無效的委託（registry.handover_baseline）。測試用同一段 SQL。 */
export async function goLive(kit: RouteDb): Promise<void> {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const sql = fs.readFileSync(path.join(process.cwd(), 'db/migrations/0575_one_line_for_handover.sql'), 'utf8');
  await kit.asOwner((db) => db.exec(sql.split('-- baseline:start')[1].split('-- baseline:end')[0]));
}

/** 屋主、承租人、業者與物件。每個測試一次。 */
export async function seedPeople(kit: RouteDb): Promise<GrantedProperty> {
  await kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '屋主甲'), ($2, 'tenant@example.com', '承租人乙')`,
      [OWNER, TENANT],
    );
    await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [OWNER_USER, OWNER]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), kit.orgB, OWNER_USER]);
  });
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  return grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER });
}

const SCOPES = ['repair', 'handover', 'rent_collection', 'deposit_management'];

/**
 * 一件生效中的代管租賃案件，60 天前建立，合約已簽完，有一位承租人。
 * validUntil 是委託期間的最後一天；給過去的日期就是「已經期滿、排程還沒跑」。
 * createdNow：案件當下才建立。真實 PostgreSQL 的測試資料庫沒有種子的身分，只能這樣建。
 */
export async function seedManagedLease(kit: RouteDb, options: { validUntil?: string; granted?: GrantedProperty; state?: string; createdNow?: boolean } = {}): Promise<ManagedLease> {
  const granted = options.granted ?? (await seedPeople(kit));
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: OWNER, scopes: SCOPES, validUntil: options.createdNow ? null : options.validUntil });
  const created = new Date(options.createdNow ? Date.now() : Date.now() - 60 * 86_400_000);
  const create = () =>
    withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      const id = await createCaseFromProperty(
        tx,
        {
          orgId: kit.orgA,
          hostRole: 'practice',
          // 代管租賃案件裡，這個欄位是建約的業者員工，寫成受託人；出租人由函式從委託管理案件的委託人（OWNER）帶入
          lessorPartyId: TEST_PARTY_ID,
          property: { id: granted.propertyId, name: '地址', address: '地址', rental_unit_id: granted.unitId },
          caseKind: 'lease',
        },
        created,
      );
      await insertCaseMember(tx, id, { partyId: TENANT, relation: 'lessee' }, created);
      return id;
    });
  // 過去的建立時間只有種子的身分能寫（ADR-0115）
  const leaseCaseId = await (options.createdNow ? create() : kit.asSeed(create));
  const contractId = newUlid();
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(
      `INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields, case_id)
       VALUES ($1, $2, $3, 'lease', 'completed', $4::jsonb, '[]'::jsonb, $5)`,
      [
        contractId,
        kit.orgA,
        granted.propertyId,
        JSON.stringify({ startDate: day(-60), endDate: day(305), rent: '20000', deposit: '40000', payDay: '5', partyB: { name: '承租人乙', email: 'tenant@example.com', phone: '0912345678' }, equipmentAnnex: [] }),
        leaseCaseId,
      ],
    );
    await db.query(ATTACH_CONTRACT_SQL, [leaseCaseId, contractId]);
    await db.query(`UPDATE org.cases SET state = $2, term_start = $3::date, term_end = $4::date WHERE id = $1`, [leaseCaseId, options.state ?? 'active', day(-60), day(305)]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  // 委託已經期滿時建不了案件，所以當下建立的案件先建好再改期間
  if (options.createdNow && options.validUntil) await setMandateTerm(kit, mandate.caseId, { start: day(-60), end: options.validUntil });
  return { granted, mandate, leaseCaseId, contractId };
}

/** 屋主再委託同一家業者：新的申請、同一個單位，委託期間由 start 起。委託已簽完、生效中；stage 給 signing 時停在全員簽完的前一刻。 */
export async function seedNextMandate(kit: RouteDb, granted: GrantedProperty, term: { start: string; end: string }, stage: 'active' | 'signing' = 'active'): Promise<ActiveMandate> {
  const next = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER, ownerPropertyId: granted.ownerPropertyId });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted: next, mandatorPartyId: OWNER, scopes: SCOPES, validUntil: term.end, stage });
  await setMandateTerm(kit, mandate.caseId, term);
  return mandate;
}

/** 測試用：直接改委託期間，等於時間往前走。案件的期間離開草稿後凍結，所以暫時關掉守門。 */
export async function setMandateTerm(kit: RouteDb, caseId: string, term: { start: string; end: string }): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.exec('ALTER TABLE org.cases DISABLE TRIGGER cases_term_freeze');
    try {
      await db.query('UPDATE org.cases SET term_start = $2::date, term_end = $3::date WHERE id = $1', [caseId, term.start, term.end]);
    } finally {
      await db.exec('ALTER TABLE org.cases ENABLE TRIGGER cases_term_freeze');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
}

/** 用資料表擁有者的身分在業者組織寫一句。模擬換手上線之前就存在的資料，或還沒有入口能造出來的狀態。 */
export async function ownerSql(kit: RouteDb, sql: string, params: unknown[]): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(sql, params);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
}

/** 案件在退租中，承租人已經確認退租點交，業者還沒送簽點交證明。回點交紀錄的編號。 */
export async function confirmMoveOut(kit: RouteDb, caseId: string): Promise<string> {
  const id = newUlid();
  await ownerSql(kit, `UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]);
  await ownerSql(
    kit,
    `INSERT INTO org.inspection_records (id, org_id, case_id, kind, state, equipment_rows, created_by_party_id, submitted_at, submitted_by_party_id, confirmed_at)
     VALUES ($1, $2, $3, 'move_out', 'confirmed', '[]'::jsonb, $4, now(), $4, now())`,
    [id, kit.orgA, caseId, TEST_PARTY_ID],
  );
  return id;
}

export const seatsOf = (kit: RouteDb, caseId: string): Promise<{ party_id: string; relation: string }[]> =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    const { rows } = await db.query<{ party_id: string; relation: string }>(
      `SELECT party_id, relation FROM org.case_members WHERE case_id = $1 AND upper_inf(valid_period) AND relation IN ('mandatary', 'practitioner') ORDER BY relation`, [caseId]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
    return rows;
  });

/** 正式的每日排程跑一次。 */
export async function runDailyTimers(today = day(0)): Promise<ScanTimersResult> {
  const result = await runScanTimers(timerRegistry, { today, limit: 500 });
  expect(result.failures).toEqual([]);
  return result;
}

export interface Custody {
  handler_org_id: string;
  basis: string;
  basis_id: string;
  started_at: Date;
  ended_at: Date | null;
}

export const custodies = (kit: RouteDb, caseId: string): Promise<Custody[]> =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    const { rows } = await db.query<Custody>('SELECT handler_org_id, basis, basis_id, started_at, ended_at FROM org.case_custodies WHERE case_id = $1 ORDER BY started_at', [caseId]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
    return rows;
  });
