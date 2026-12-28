import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './test-harness';

// 守門：依呼叫者的組織查執業主體（registry.practice_entities）的資料庫函式（migration 0612）。
//
// 統編已被別的組織登錄時，註冊改送認領，這個組織沒有執業主體列。函式的結果如果因為「有沒有這一列」而不同，
// 註冊的人就能推知統編有沒有被登錄（ADR-0012 決議 8）。新增這一類函式時必須想清楚認領方會得到什麼，並在這裡登記。
// 登記的寫法：'parity' 開頭的是「認領方與一般登錄者的結果相同」，其中能不帶參數呼叫的由
// src/app/api/practitioner/registration-parity.route.test.ts 實際比對；'n/a' 開頭的是和呼叫者有沒有執業主體列無關。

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

const REVIEWED: Record<string, string> = {
  'registry.my_registration': 'parity：替認領方合成同樣形狀的回應（實際比對）',
  'registry.my_practitioner': 'parity：entity_registered 改看有沒有業別通過過驗證（實際比對）',
  'registry.org_employments': 'parity：沒有執業主體列時是空陣列，剛註冊的登錄者也是（實際比對）',
  'registry.org_entity_ready': 'parity：業別通過過驗證才是 true，認領方與剛註冊的登錄者都是 false',
  'registry.declared_entity_type': 'parity：沒有執業主體列時取認領時填的種類',
  'registry.org_has_practice_entity': 'parity：認領中的組織也算有',
  'registry.org_has_manager_capability_of': 'parity：只看已驗證的業別（實際比對 registry.manager_capability）',
  'registry.org_manager_kinds_of': 'parity：只看已驗證的業別（實際比對 registry.manager_scope）',
  'registry.submit_license': 'parity：認領方的送件記在認領項目，回傳形狀與錯誤相同（0020 的設計）',
  'vault.register_credential_evidence': 'parity：認領方的證據檔掛在認領項目（0020 的設計）',
  'registry.submit_practitioner': 'parity：呼叫端先看 entityRegistered（src/lib/practitioners/applicant.ts），兩者在業別通過驗證前都到不了這裡',
  'registry.create_employment': 'parity：同上',
  'registry.end_employment': 'parity：要有任職才能結束，兩者在業別通過驗證前都沒有任職',
  'registry.submit_consent': 'parity：要有任職才能送同意書，同上',
  'registry.on_behalf_employments': 'parity：呼叫者要是代管租賃案件的成員；建立代管案件要業別已驗證，兩者都還沒有這種案件',
  'registry.caller_relation': 'n/a：問的是指定的執業主體與呼叫者的關係，不是呼叫者自己有沒有執業主體列',
  'registry.list_practice_entities': 'n/a：公開的業者清單，只列已驗證的業別',
  'registry.accept_mandate_request': 'n/a：業者接受屋主的申請；申請指到的是已存在的執業主體',
  'registry.create_mandate_request': 'n/a：屋主送出申請，對象是清單上已驗證的業者',
  'registry.create_proxy_request': 'n/a：要業別已驗證才能代辦，認領方與未驗證的登錄者同樣被擋；回應是否逐位元相同沒有實際比對（PR 的已知缺口）',
  'registry.mandate_request_link_view': 'n/a：屋主端讀申請連結，依申請上的執業主體',
  'registry.mandate_requests_for_owner': 'n/a：屋主端讀自己的申請',
  'registry.pending_request_for_node': 'n/a：屋主端讀物件上待處理的申請',
  'org.case_member_staff_org': 'n/a：依席位上的執業主體編號查所屬組織（migration 0610）',
};

describe('依呼叫者的組織查執業主體的函式', () => {
  it('每一支都登記了認領方會得到什麼', async () => {
    const { rows } = await db.query<{ key: string }>(
      `SELECT DISTINCT n.nspname || '.' || p.proname AS key
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('org', 'registry', 'control', 'audit', 'vault')
          AND p.prosrc ~ 'practice_entities' AND p.prosrc ~ 'org_id\\s*=\\s*(v_org|p_org_id|v_actor|current_setting)'`,
    );
    const found = rows.map((r) => r.key).sort();
    expect(found.length).toBeGreaterThan(10);
    // 修法：讓認領方與一般登錄者的結果相同（看 registry.declared_entity_type 或 registry.org_entity_ready，不看有沒有執業主體列），再登記
    expect(found.filter((k) => !Object.hasOwn(REVIEWED, k))).toEqual([]);
    expect(Object.keys(REVIEWED).filter((k) => !found.includes(k)).sort()).toEqual([]);
  });

  it('不再有函式直接用「呼叫者的組織有沒有商號的執業主體列」當條件', async () => {
    const { rows } = await db.query<{ key: string }>(
      `SELECT n.nspname || '.' || p.proname AS key FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('org', 'registry') AND p.prosrc ~ 'practice_entities e WHERE e\\.org_id = v_org AND e\\.entity_type'`,
    );
    expect(rows.map((r) => r.key)).toEqual([]);
  });
});
