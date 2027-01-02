import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASE_MEMBER_RELATIONS, type CaseMemberRelation } from '../cases';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';

// 守門：靠在職身分才有的案件成員列，當事人離開組織後不算數（migration 0610）。
//
// 兩件事會讓這條規則出現缺口，這裡各擋一種：
// 1. 新寫的資料庫函式或讀取政策自己查 org.case_members 問「這個人是不是成員」，沒有經過 org.case_member_live。
//    → 下面從系統目錄列出所有這樣的函式與政策，逐一要求：內容有 case_member_live、經 org.case_relations_of_current_party，
//      或登記在 REVIEWED 並寫明為什麼不需要。
// 2. 新增一種案件種類或成員關係，沒有決定它是「本人就是當事人」還是「因為在職才被記上」。
//    → 下面的對照表列出每一種組合，少一種就失敗。
// 應用程式那一邊（直接查成員表問「我是什麼關係」）由 src/lib/case-store/member-relations.guard.test.ts 擋。

let testDb: TestDb;
let db: PGliteInterface;
beforeAll(async () => {
  testDb = await createTestDb();
  db = await testDb.raw();
});
afterAll(async () => {
  await db.close();
  await testDb.close();
});

/** 讀過、確認不需要另外加條件的函式與政策。鍵是「schema.名稱」或「政策名稱 ON 表」。 */
const REVIEWED: Record<string, string> = {
  'org.case_member_live': '規則本身：只收成員列的編號，自己讀要判斷的那一列',
  'org.case_member_staff_org': '規則本身：只查「轉租案件的屋主是不是舊包租案件記的出租人」，只給 org.case_member_live 用，app_rw 不能呼叫',
  // 起點：自己呼叫 org.case_member_live
  'self_read ON org.case_members': '起點：呼叫 org.case_member_live',
  'peer_read ON org.case_members': '起點：經 org.case_relations_of_current_party，自己的列另外呼叫 org.case_member_live',
  'org.case_relations_of_current_party': '起點：呼叫 org.case_member_live',
  'org.lock_case_relations_of_current_party': '起點：呼叫 org.case_member_live，並握住靠到的成員資格',
  'registry.listing_viewer_is_owner': '換成刊登者的組織脈絡才查成員，自己呼叫 org.case_member_live',
  // 以目前身分（app.party_id）查成員列，走 self_read，已經套用規則
  'org.party_has_tenant_membership': '暫時設 app.party_id 後查成員列，走 self_read',
  'org.owner_sublease_notice': '成員檢查在換組織脈絡之前，走 self_read；只認 owner 關係（本人就是當事人）',
  // 在案件所在組織的脈絡內執行，前面已經過 authorize()：成員身分的請求先在 party 脈絡經 org.lock_case_relations_of_current_party，才切到這個脈絡
  'org.act_for_current_handler': '只決定稽核記在哪一個經手方，呼叫前已經過 authorize()；不回任何資料',
  'registry.on_behalf_employments': '只在成員身分的交易切到主辦組織之後呼叫，切換之前已經過成員資格檢查與 authorize()；只回任職狀態，沒有姓名與證號',
  // 寫入時的守門：檢查的是被寫入的那一列指到的人，不是用來放行讀取。成員身分的寫入先經 withCaseMemberTx
  'org.contracts_mandator_notice_guard': '寫入守門，只認 mandator（本人就是當事人）',
  'org.case_members_clear_mandator_notice': '成員異動後清通知選擇，不放行讀取',
  'org.inspection_confirmations_before_insert': '寫入守門：確認人必須是承租人或共同承租人。成員身分的寫入先經 withCaseMemberTx，那裡已套用規則',
  'org.inspection_records_before_update': '寫入守門：每一位承租人與共同承租人都確認了，點交才算確認完成',
  'org.inspection_supplements_before_insert': '寫入守門：承租人那一方的補充。成員身分的寫入先經 withCaseMemberTx',
  'org.repair_records_before_insert': '寫入守門：報修人必須是承租人或共同承租人。成員身分的寫入先經 withCaseMemberTx',
  'org.sublease_consent_deliveries_before_insert': '寫入守門：收件人是承租人或共同承租人',
  'org.sublease_consent_delivery_valid': '連結有效性：收件人仍是承租人或共同承租人（轉租案件，本人就是當事人）',
  // 不是在問「呼叫者是不是成員」
  'registry.caller_relation': '查呼叫者自己組織的受託人，已經要求是組織成員（JOIN control.org_memberships）',
  'registry.notify_repair_to_owner': '找通知對象（代管案件的出租人），已經要求是組織成員',
  'registry.case_lessor_sign_in': '問出租人有沒有人能登入，不是問呼叫者；只回三種狀態，不放行讀取。只用在代管租賃與有來源申請的包租（cancel-authority.ts），出租人都是當事人本人，離開組織不影響',
  'org.before_start_cancellation_tenants': '找必須同意起租前解除的每一位承租人與共同承租人，不是問呼叫者，不放行讀取。只用在自管租賃（org.before_start_cancellation_blocker 擋下其他種類），承租人都是當事人本人，離開組織不影響',
  'registry.refresh_case_lessee_parties': '把承租人鏡像到 registry，不放行讀取',
  'org.assign_broker': '寫入經紀人席位，不放行讀取',
  'org.case_record_contacts': '前一手紀錄比對用的聯絡資料清單，只給伺服器',
  // 顯示姓名（migration 0611）：都以呼叫者的身分執行，看得到哪幾列由讀取政策決定；問的是某一列顯示成什麼姓名，不放行案件的讀取
  'org.case_member_contract_name': '讀的人是不是合約的一方：自己呼叫 org.case_member_live，離開組織的人不再算',
  'org.case_member_name': '只決定姓名：主辦組織走自己的規則，本人是帳號名稱，看別人一律交給 org.case_member_contract_name',
  'org.case_member_trail': '沿更正紀錄找同一個人先前的成員列，不判斷誰看得到',
  'org.sublease_notice_recipient_valid': '轉租通知的收件人還是不是屋主：自己呼叫 org.case_member_live',
  'org.case_party_name': '只挑是哪一列，姓名由 org.case_member_name 回答；不是成員的人只有主辦組織自己與本人看得到帳號名稱',
  'org.org_party_name': '收款帳戶持有人的姓名：只看目前組織自己的成員列，姓名由 org.case_member_name 回答',
  'registry.case_member_basis_rows': '待核對清單：列出查不到依據的成員列，只給定義者函式與平台營運者，不放行讀取',
};

interface Found {
  key: string;
  body: string;
}

async function membershipReaders(): Promise<Found[]> {
  const fns = await db.query<{ key: string; body: string }>(
    `SELECT n.nspname || '.' || p.proname AS key, p.prosrc AS body
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('org', 'registry', 'control', 'audit', 'vault') AND p.prosrc ~ 'case_members' AND p.prosrc ~ 'party'`,
  );
  const policies = await db.query<{ key: string; body: string }>(
    `SELECT policyname || ' ON ' || schemaname || '.' || tablename AS key, coalesce(qual, '') || ' ' || coalesce(with_check, '') AS body
       FROM pg_policies
      WHERE coalesce(qual, '') || coalesce(with_check, '') ~ 'case_members'
         OR (schemaname = 'org' AND tablename = 'case_members' AND coalesce(qual, '') ~ 'party_id|case_relations')`,
  );
  return [...fns.rows, ...policies.rows];
}

describe('查案件成員資格的函式與政策', () => {
  it('每一個都經過 org.case_member_live，或登記了不需要的理由', async () => {
    const found = await membershipReaders();
    expect(found.length).toBeGreaterThan(10);
    const unreviewed = found.filter((f) => !Object.hasOwn(REVIEWED, f.key)).map((f) => f.key).sort();
    // 修法：讓它經 org.case_relations_of_current_party 或呼叫 org.case_member_live；確定不需要時在 REVIEWED 登記並寫理由
    expect(unreviewed).toEqual([]);
  });

  it('登記的每一筆都還存在（函式刪掉或改名時一起刪登記）', async () => {
    const keys = new Set((await membershipReaders()).map((f) => f.key));
    expect(Object.keys(REVIEWED).filter((k) => !keys.has(k)).sort()).toEqual([]);
  });

  it('登記為「起點」的每一個真的呼叫 org.case_member_live', async () => {
    const byKey = new Map((await membershipReaders()).map((f) => [f.key, f.body]));
    const starts = Object.keys(REVIEWED).filter((k) => REVIEWED[k].startsWith('起點') || k === 'registry.listing_viewer_is_owner');
    expect(starts).toHaveLength(5);
    for (const key of starts) {
      expect(byKey.get(key), key).toMatch(/case_member_live/);
    }
  });

  it('成員讀取政策（member_read 等）都經 org.case_relations_of_current_party 或 org.case_relations_of_sign_task', async () => {
    const { rows } = await db.query<{ key: string; qual: string }>(
      `SELECT policyname || ' ON ' || schemaname || '.' || tablename AS key, qual FROM pg_policies
        WHERE schemaname = 'org' AND policyname ~ '(member|mandator|owner|peer)_read'`,
    );
    expect(rows.length).toBeGreaterThan(20);
    const direct = rows.filter((r) => !/case_relations_of_(current_party|sign_task)|sign_tasks|case_member_live/.test(r.qual)).map((r) => r.key);
    expect(direct).toEqual([]);
  });
});

type Variant = 'lease_self_managed' | 'lease_managed' | 'master_lease' | 'sublease' | 'management' | 'letting_mandate';
const VARIANTS: Record<Variant, { caseKind: string; businessType: string | null }> = {
  lease_self_managed: { caseKind: 'lease', businessType: 'self_managed' },
  lease_managed: { caseKind: 'lease', businessType: 'managed' },
  master_lease: { caseKind: 'master_lease', businessType: null },
  sublease: { caseKind: 'sublease', businessType: null },
  management: { caseKind: 'management', businessType: null },
  letting_mandate: { caseKind: 'letting_mandate', businessType: null },
};

/**
 * 沒有席位欄的成員列：哪些關係是因為在職才被記上（'staff'，靠案件所在的組織），哪些是本人就是當事人（'self'），
 * 哪些查不到依據、一律不算數（'none'）。包租案件的出租人看案件有沒有來源申請，下面另外測。
 */
type Basis = 'staff' | 'self' | 'none';
const SEATS: Pick<Record<CaseMemberRelation, Basis>, 'practitioner' | 'broker'> = { practitioner: 'none', broker: 'none' };
const EXPECTED: Record<Variant, Record<CaseMemberRelation, Basis>> = {
  lease_self_managed: { lessor: 'staff', lessee: 'self', co_lessee: 'self', mandator: 'self', mandatary: 'staff', owner: 'self', ...SEATS },
  lease_managed: { lessor: 'self', lessee: 'self', co_lessee: 'self', mandator: 'self', mandatary: 'staff', owner: 'self', ...SEATS },
  // 沒有來源申請的包租案件。來自申請的在下面的測試
  master_lease: { lessor: 'staff', lessee: 'staff', co_lessee: 'self', mandator: 'self', mandatary: 'staff', owner: 'self', ...SEATS },
  sublease: { lessor: 'staff', lessee: 'self', co_lessee: 'self', mandator: 'self', mandatary: 'staff', owner: 'self', ...SEATS },
  management: { lessor: 'self', lessee: 'self', co_lessee: 'self', mandator: 'self', mandatary: 'staff', owner: 'self', ...SEATS },
  letting_mandate: { lessor: 'self', lessee: 'self', co_lessee: 'self', mandator: 'self', mandatary: 'staff', owner: 'self', ...SEATS },
};
const STAFF_ORG = 'SELECT org.case_member_staff_org($1, $2, $3, $4, $5) AS o';

describe('org.case_member_staff_org：每一種案件與關係都有定論', () => {
  it('對照表涵蓋資料庫允許的每一種案件種類與每一種關係', async () => {
    const { rows } = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c WHERE c.conrelid = 'org.cases'::regclass AND c.conname = 'cases_state_by_case_kind'`,
    );
    const kinds = [...new Set([...rows[0].def.matchAll(/'(lease|master_lease|sublease|management|letting_mandate|[a-z_]+)'::text/g)].map((m) => m[1]))].filter((k) =>
      /lease|mandate|management/.test(k),
    );
    expect(kinds.sort()).toEqual([...new Set(Object.values(VARIANTS).map((v) => v.caseKind))].sort());
    for (const variant of Object.keys(EXPECTED) as Array<keyof typeof EXPECTED>) {
      expect(Object.keys(EXPECTED[variant]).sort(), variant).toEqual([...CASE_MEMBER_RELATIONS].sort());
    }
  });

  it('沒有席位欄的列：結果和對照表一致', async () => {
    const org = newUlid();
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '守門測試')`, [org]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [org]);
      for (const variant of Object.keys(EXPECTED) as Array<keyof typeof EXPECTED>) {
        const caseId = newUlid();
        const { caseKind, businessType } = VARIANTS[variant];
        await db.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, $3, 'draft', $4)`, [caseId, org, caseKind, businessType]);
        for (const relation of CASE_MEMBER_RELATIONS) {
          const { rows } = await db.query<{ o: string | null }>(STAFF_ORG, [org, caseId, relation, null, newUlid()]);
          expect(rows[0].o, `${variant} ${relation}`).toBe({ staff: org, self: null, none: '' }[EXPECTED[variant][relation]]);
        }
      }
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
  });

  it('包租案件的出租人：案件來自申請時是本人，沒有來源申請時照員工關係（靠案件所在的組織）', async () => {
    const org = newUlid();
    const [sourced, unsourced] = [newUlid(), newUlid()];
    // 來源申請建立後不得修改，測試用超級使用者身分、暫時不執行觸發器寫入
    await asRole(db, 'postgres', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '包租')`, [org]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [org]);
      for (const id of [sourced, unsourced]) await db.query(`INSERT INTO org.cases (id, org_id, case_kind, state) VALUES ($1, $2, 'master_lease', 'draft')`, [id, org]);
      await db.exec('SET session_replication_role = replica');
      await db.query(`UPDATE org.cases SET source_request_id = '01HZZZZZZZZZZZZZZZZZZZZZZZ' WHERE id = $1`, [sourced]);
      await db.exec('SET session_replication_role = origin');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await asRole(db, 'app_owner', async () => {
      const ask = async (caseId: string) => (await db.query<{ o: string | null }>(STAFF_ORG, [org, caseId, 'lessor', null, null])).rows[0].o;
      expect(await ask(sourced)).toBeNull();
      expect(await ask(unsourced)).toBe(org);
    });
  });

  it('有席位的列：看寫入當下記住的、派這個席位的組織；分不出來時一律不算數。改歸屬與時間都不影響', async () => {
    const [caseOrg, brokerOrg, claimant, own, outside] = [newUlid(), newUlid(), newUlid(), newUlid(), newUlid()];
    const caseId = newUlid();
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '案件所在'), ($2, '經紀業者'), ($3, '認領方')`, [caseOrg, brokerOrg, claimant]);
      await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '代管公司', 'company', $2), ($3, '87654321', '經紀公司', 'company', $4)`, [own, caseOrg, outside, brokerOrg]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [caseOrg]);
      await db.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'draft', 'managed')`, [caseId, caseOrg]);
      const seat = async (relation: string, entityId: string): Promise<string> => {
        const [id, party] = [newUlid(), newUlid()];
        await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '簽章人員')`, [party, `${party.toLowerCase()}@example.com`]);
        await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, caseOrg, caseId, party, relation, `seat.${id}`, entityId, newUlid()]);
        return id;
      };
      const ask = async (relation: string, memberId: string | null) => (await db.query<{ o: string | null }>(STAFF_ORG, [caseOrg, caseId, relation, memberId, newUlid()])).rows[0].o;
      const ownSeat = await seat('practitioner', own);
      const brokerSeat = await seat('broker', outside);
      // 派的組織（案件所在的組織）和執業主體所屬的組織不同：分不出依據
      const mismatched = await seat('practitioner', outside);
      const check = async () => {
        expect(await ask('practitioner', ownSeat)).toBe(caseOrg);
        expect(await ask('broker', brokerSeat)).toBe(brokerOrg);
        expect(await ask('practitioner', mismatched)).toBe('');
      };
      await check();
      await db.query('UPDATE registry.practice_entities SET org_id = $2 WHERE id = $1', [outside, claimant]);
      await check();
      // 查不到這個席位、沒有席位欄的簽章關係、案件不存在
      expect(await ask('practitioner', newUlid())).toBe('');
      expect(await ask('broker', null)).toBe('');
      expect((await db.query<{ o: string }>(STAFF_ORG, [caseOrg, newUlid(), 'lessor', null, null])).rows[0].o).toBe('');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
  });

  it('指派前的確認只認自己組織的執業主體：別人的、不存在的、混在一起的都是否，沒有組織脈絡時也是否', async () => {
    const [mine, other, own, theirs] = [newUlid(), newUlid(), newUlid(), newUlid()];
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '自己'), ($2, '別人')`, [mine, other]);
      await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '22223333', '自己的', 'company', $2), ($3, '44445555', '別人的', 'company', $4)`, [own, mine, theirs, other]);
    });
    await asRole(db, 'app_rw', async () => {
      const ask = async (ids: string[]) => (await db.query<{ own: boolean }>('SELECT registry.hold_own_practice_entities($1::text[]) AS own', [ids])).rows[0].own;
      expect(await ask([own])).toBe(false);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [mine]);
      expect([await ask([own]), await ask([own, own]), await ask([theirs]), await ask([newUlid()]), await ask([own, theirs])]).toEqual([true, true, false, false, false]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
  });

  it('每一個席位都有紀錄，而且網站的連線讀不到也改不了', async () => {
    const { rows } = await asRole(db, 'app_owner', () => db.query<{ n: string }>(`SELECT count(*) AS n FROM registry.case_seat_basis`));
    // 前一個測試的三個席位都寫進來了（含分不出依據的那一個）
    expect(Number(rows[0].n)).toBe(3);
    for (const sql of ['SELECT 1 FROM registry.case_seat_basis', 'DELETE FROM registry.case_seat_basis', `UPDATE registry.case_seat_basis SET assigned_by_org_id = NULL`]) {
      await expect(asRole(db, 'app_rw', () => db.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });
});
