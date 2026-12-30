import { AsyncLocalStorage } from 'node:async_hooks';
// 別名：useXxx 的名字會被 react-hooks/rules-of-hooks 當成 Hook
import { useTxDriver as installTxDriver, withTx } from './test-tx';
import { pgliteDriver } from './drivers';
import { asRole, asSeed, createTestDb, markCaseSourcedOn, TEST_PARTY_ID, TEST_USER_ID, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import type { RequestContext } from '../request-context';

export { TEST_PARTY_ID, TEST_USER_ID } from './test-harness';

// route 層測試的共用工具（MIL-81 定下，之後各實體的 route 測試照用）。
//
// 用法（vi.mock 會被提升到檔案頂端，所以要用動態 import 取得 stub）：
//   vi.mock('@/lib/current-request-context', async () => ({
//     requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
//   }));
//   const kit = await setupRouteDb();   // beforeAll
//   await kit.reset();                  // beforeEach：換一個新的 app_rw 資料庫，重建 orgA、orgB
//   actAs(kit.orgA);                    // 之後 route 看到的請求脈絡是 orgA 的管理員
//
// 連線身分一律是 app_rw（test-harness 的 fresh()），RLS 才會生效。

const state: { current: RequestContext | Error | null; member: boolean } = { current: null, member: true };
const asCaller = new AsyncLocalStorage<RequestContext>();

/**
 * 取代 requestContext()。沒有 actAs 時丟錯，避免測試意外用到上一個測試的身分。
 * 組織身分：正式的 requestContext() 只有在這個帳號真的是成員時才回得出組織身分，所以這裡先把帳號與成員資格補上，
 * 否則動資料的交易會拒絕（withTx 會在同一個交易再確認一次，議題 #1789）。要測「查過身分之後才被移除」時用 asCallerOf 或 actAsContext(rc, { member: false })。
 */
export async function stubRequestContext(): Promise<RequestContext> {
  const caller = asCaller.getStore();
  if (caller) return caller;
  const { current, member } = state;
  if (current === null) throw new Error('測試沒有呼叫 actAs() 或 actAsError()');
  if (current instanceof Error) throw current;
  if (current.kind === 'org' && member) await ensureMember(current);
  return current;
}

/** 這個呼叫（含它裡面的所有 await）的身分。同時發好幾個請求、各有各的身分時用。不補成員資格。 */
export function asCallerOf<T>(rc: RequestContext, run: () => Promise<T>): Promise<T> {
  return asCaller.run(rc, run);
}

/** 補上這個組織身分的當事人、帳號與成員資格，角色照這個身分寫的（正式的 requestContext() 回的角色就是資料庫記的）。組織不存在時不補。 */
export async function ensureMember(rc: { orgId: string; userId?: string; partyId: string; role?: 'admin' | 'staff' | 'viewer' }): Promise<void> {
  await withTx({ kind: 'control' }, async (tx) => {
    await tx.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [rc.partyId, `${rc.partyId.toLowerCase()}@example.com`, '測試成員']);
    // 測試常用同一個 TEST_USER_ID 扮演不同的當事人：編號已經是別人的時，替這位另給一個
    await tx.query(
      `INSERT INTO control.users (id, party_id) SELECT CASE WHEN EXISTS (SELECT 1 FROM control.users WHERE id = $1) THEN $3 ELSE $1 END, $2 ON CONFLICT DO NOTHING`,
      [rc.userId ?? newUlid(), rc.partyId, newUlid()],
    );
    await tx.query(
      `INSERT INTO control.org_memberships (id, org_id, user_id, role)
       SELECT $1, o.id, u.id, $4 FROM control.orgs o, control.users u WHERE o.id = $2 AND u.party_id = $3
       ON CONFLICT DO NOTHING`,
      [newUlid(), rc.orgId, rc.partyId, rc.role ?? 'admin'],
    );
    if (rc.role) {
      await tx.query(`UPDATE control.org_memberships m SET role = $3 FROM control.users u WHERE u.id = m.user_id AND m.org_id = $1 AND u.party_id = $2 AND m.role <> $3`, [rc.orgId, rc.partyId, rc.role]);
    }
  });
}

let anchorKeySeq = 0;

/**
 * 登錄新物件必須填建號（ADR-0028 決議 9）。route 測試用它補上 anchor.key。
 * 每次回傳不同的建號：同一個組織用同一個鍵登錄第二次，會得到自己既有的那一筆，而不是新物件。
 * 縣市與段是固定的真實資料（臺北市大安區 龍泉 一）。
 */
export function nextAnchorKey(): { city: string; town: string; section: string; buildingNo: string; subNo: string } {
  anchorKeySeq += 1;
  return { city: 'A', town: '02', section: '0021', buildingNo: String(10000 + anchorKeySeq), subNo: '' };
}

export function actAs(orgId: string): void {
  state.member = true;
  state.current = {
    kind: 'org',
    orgId,
    hasPracticeEntity: false,
    userId: TEST_USER_ID,
    partyId: TEST_PARTY_ID,
    role: 'admin',
    requestId: 'test',
  };
}

/** 目前 actAs 的組織 ID。不是組織身分（或沒有 actAs）時回 null。測試的資料準備用它決定物件屬於哪個組織。 */
export function actingOrgId(): string | null {
  const current = state.current;
  return current !== null && !(current instanceof Error) && current.kind === 'org' ? current.orgId : null;
}

/** 登入了但不是組織身分（承租人），route 必須回 403。 */
export function actAsParty(): void {
  state.current = { kind: 'party', userId: newUlid(), partyId: newUlid(), requestId: 'test' };
}

/** 讓 requestContext() 回傳指定的完整脈絡，例如經理人、承租人或營運者。member: false 是不補成員資格（身分查過之後才被移除）。 */
export function actAsContext(rc: RequestContext, options: { member?: boolean } = {}): void {
  state.current = rc;
  state.member = options.member ?? true;
}

/** 讓 requestContext() 丟指定的錯，例如 new Unauthenticated()。 */
export function actAsError(error: Error): void {
  state.current = error;
}

/**
 * 把一位當事人加成組織的成員：沒有帳號就建一個，再加成員資格。直接寫入，回帳號編號。能重複呼叫。
 * 預設的對象是 actAs() 的固定帳號。reset() 只建當事人，不建帳號與成員資格，需要的測試自己呼叫：
 * 靠在職身分才有的案件成員列（自管租賃與轉租的出租人、受託人、包租案件的承租人、簽章席位、沒有來源申請的包租案件的出租人），
 * 當事人要還是那個組織的成員才算數（migration 0610）。要從別的身分用這種成員列讀案件的測試才需要。
 */
export async function joinOrg(kit: Pick<RouteDb, 'asOwner'>, orgId: string, partyId: string = TEST_PARTY_ID, role: 'admin' | 'staff' | 'viewer' = 'staff'): Promise<string> {
  return kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT (party_id) DO NOTHING`, [partyId === TEST_PARTY_ID ? TEST_USER_ID : newUlid(), partyId]);
    const userId = (await db.query<{ id: string }>('SELECT id FROM control.users WHERE party_id = $1', [partyId])).rows[0].id;
    await db.query(
      `INSERT INTO control.org_memberships (id, org_id, user_id, role)
       SELECT $1, $2, $3, $4 WHERE NOT EXISTS (SELECT 1 FROM control.org_memberships WHERE org_id = $2 AND user_id = $3)`,
      [newUlid(), orgId, userId, role],
    );
    return userId;
  });
}

/**
 * 把一位當事人記成案件的簽章席位（執業人員或經紀人），直接寫入：當事人不存在就建一個，回當事人編號。
 * 簽章席位要帶席位欄，而且當事人要是執業主體所屬組織的成員才算數（migration 0610）；只寫關係、不帶席位欄的列查不到依據，一律不算數。
 * `entityOrgId` 是執業主體所屬的組織（經紀人是經紀業者），預設就是案件所在的組織；那個組織還沒有執業主體時建一個。
 */
export async function seedSeat(
  kit: Pick<RouteDb, 'asOwner'>,
  input: { orgId: string; caseId: string; relation: 'practitioner' | 'broker'; partyId?: string; entityOrgId?: string },
): Promise<string> {
  const partyId = input.partyId ?? newUlid();
  const entityOrgId = input.entityOrgId ?? input.orgId;
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`, [partyId, `${input.relation}-${partyId.toLowerCase()}@example.com`, input.relation]);
    const found = await db.query<{ id: string }>('SELECT id FROM registry.practice_entities WHERE org_id = $1', [entityOrgId]);
    const entityId = found.rows[0]?.id ?? newUlid();
    if (found.rows.length === 0) {
      await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, $2, '測試執業主體', 'company', $3)`, [entityId, String(Math.floor(10000000 + Math.random() * 89999999)), entityOrgId]);
    }
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [input.orgId]);
    try {
      await db.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [newUlid(), input.orgId, input.caseId, partyId, input.relation, `test.${input.relation}.${newUlid().slice(-6)}`, entityId, newUlid()],
      );
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  await joinOrg(kit, entityOrgId, partyId);
  return partyId;
}

/** 把案件標成「來自已接受的申請」（說明見 test-harness 的 markCaseSourcedOn）。 */
export async function markCaseSourced(kit: Pick<RouteDb, 'asOwner'>, caseId: string): Promise<void> {
  // asOwner 結束時會把角色換回 app_rw
  await kit.asOwner((db) => markCaseSourcedOn(db, caseId));
}

export interface RouteDb {
  testDb: TestDb;
  orgA: string;
  orgB: string;
  /** 換成全新的 app_rw 資料庫（只有 migration 與種子），重建兩個組織。 */
  reset(): Promise<void>;
  /** 用 app_owner 身分執行，只給測試觀察 registry 這類 app_rw 看不到的表。 */
  asOwner<T>(fn: (db: import('@electric-sql/pglite').PGliteInterface) => Promise<T>): Promise<T>;
  /** 暫時換成種子的身分（demo_seeder）做事。只有它能寫過去與未來的時間（#856，ADR-0115）。 */
  asSeed<T>(fn: () => Promise<T>): Promise<T>;
  /** 用 audit_owner 身分執行，只給測試讀稽核鏈。 */
  asAudit<T>(fn: (db: import('@electric-sql/pglite').PGliteInterface) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function setupRouteDb(): Promise<RouteDb> {
  const testDb = await createTestDb();
  let db: import('@electric-sql/pglite').PGliteInterface | undefined;
  const kit: RouteDb = {
    testDb,
    orgA: newUlid(),
    orgB: newUlid(),
    async reset() {
      await db?.close();
      db = await testDb.fresh();
      installTxDriver(pgliteDriver(db));
      await asRole(db, 'app_owner', () =>
        db!.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織'), ($2, 'B 組織')`, [
          kit.orgA,
          kit.orgB,
        ]),
      );
      // actAs() 的使用者對應的 party。案件成員（MIL-115）的 party_id 有外鍵指向 control.parties，
      // 建約會把建立者加為出租人成員，所以這個 party 必須存在
      await asRole(db, 'app_owner', () =>
        db!.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號')`, [
          TEST_PARTY_ID,
        ]),
      );
      state.current = null;
    },
    asOwner: (fn) => asRole(db!, 'app_owner', () => fn(db!)),
    asSeed: (fn) => asSeed(db!, fn),
    asAudit: (fn) => asRole(db!, 'audit_owner', () => fn(db!)),
    async close() {
      installTxDriver(undefined);
      await db?.close();
      await testDb.close();
    },
  };
  return kit;
}
