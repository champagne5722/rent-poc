import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './test-harness';

// 守門：讀執業主體（registry.practice_entities）的每一支資料庫函式都要想過「統編已被別的組織登錄的認領方會得到什麼」。
//
// 統編已被別的組織登錄時，註冊改送認領，這個組織沒有執業主體列。函式的結果如果因為「有沒有這一列」而不同，
// 註冊的人就能推知統編有沒有被登錄（ADR-0012 決議 8）。新增或改寫這類函式時在這裡登記，寫明認領方得到什麼。
//   parity    認領方與一般登錄者的結果相同，由 src/lib/practice-entities/claim-parity.test.ts 實際比對
//   verified  要有已驗證的業別或任職才走得到，兩者在平台核對之前都走不到
//   by_id     依執業主體、申請或案件的編號查，和呼叫者自己的組織有沒有執業主體列無關
//   platform  只有平台營運者能用，或只由其他定義者函式呼叫
type Kind = 'parity' | 'verified' | 'by_id' | 'platform';

const REVIEWED: Record<string, [Kind, string]> = {
  'registry.my_registration': ['parity', '認領方的結果由認領項目組成，逐個業別看結論'],
  'registry.submit_license': ['parity', '認領方的送件記在認領項目，回傳形狀與錯誤相同'],
  'registry.create_employment': ['parity', '認領方的任職先只記登錄組織'],
  'registry.submit_practitioner': ['parity', '任職與專任判定用登錄組織查；執業主體只用來排除自己這一家'],
  'registry.declared_entity_type': ['parity', '沒有執業主體列時取認領時填的種類'],
  'registry.declared_entity_name': ['parity', '沒有執業主體列時取認領時填的名稱'],
  'registry.org_has_practice_entity': ['parity', '認領中的組織也算有'],
  'vault.register_credential_evidence': ['parity', '認領方的證據檔掛在認領項目，數量上限的算法相同'],
  'registry.org_has_manager_capability_of': ['verified', '只看已驗證的業別'],
  'registry.org_manager_kinds_of': ['verified', '只看已驗證的業別'],
  'registry.create_proxy_request': ['verified', '同一個查詢同時要求執業主體與對應業別已驗證，兩者走同一個分支'],
  'registry.signing_view': ['by_id', '依執業主體或任職的編號查；名單只列現在的登錄方登錄的人員'],
  'registry.list_practice_entities': [
    'verified',
    '一般登錄者還沒驗證時會列出自己這一家，認領方沒有。只由案件的執業人員指派使用（practitioner-assignment/service.ts），業者要業別已驗證才能建立案件（cases/creation.ts 的 practice_entity_not_verified），所以兩者都到不了。新增呼叫端時必須重新判斷',
  ],
  'registry.caller_relation': ['by_id', '指定的執業主體與呼叫者的關係'],
  'registry.lookup_practice_entities': ['by_id', '依編號查，沒有關係與不存在回同一個結果'],
  'registry.party_signer_candidates': ['by_id', '同上'],
  'registry.signing_facts': ['by_id', '同上'],
  'registry.accept_mandate_request': ['by_id', '申請指到的是已存在的執業主體'],
  'registry.create_mandate_request': ['by_id', '屋主送出申請，對象是已驗證的業者'],
  'registry.mandate_request_link_view': ['by_id', '依申請上的執業主體'],
  'registry.mandate_requests_for_owner': ['by_id', '屋主讀自己的申請'],
  'registry.pending_request_for_node': ['by_id', '屋主讀物件上待處理的申請'],
  'registry.proxy_contact_link_view': ['by_id', '依代辦申請上的執業主體'],
  'registry.proxy_link_view': ['by_id', '依代辦申請上的執業主體'],
  'org.assign_broker': ['by_id', '依已驗證的任職'],
  'registry.hold_own_practice_entities': ['by_id', '依執業主體的編號確認是不是自己的；不屬於自己的和不存在的都回 false'],
  'registry.claim_practice_entity': ['platform', '註冊時登錄或認領。呼叫端不得把兩者的差別寫進回應（orgs/onboarding.ts）'],
  'registry.fill_employment_org': ['platform', '觸發器'],
  'registry.record_case_seat_basis': ['platform', '觸發器，寫案件的簽章席位時記依據，沒有回傳'],
  'registry.record_license_check': ['platform', '營運者'],
  'registry.resolve_entity_claim': ['platform', '營運者'],
  'registry.review_item_detail': ['platform', '營運者'],
  'registry.review_queue': ['platform', '營運者'],
};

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

describe('讀執業主體的資料庫函式', () => {
  it('每一支都登記了認領方會得到什麼', async () => {
    // 不分寫法：函式本文只要提到這張表就要登記
    const { rows } = await db.query<{ key: string }>(
      `SELECT DISTINCT n.nspname || '.' || p.proname AS key
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('org', 'registry', 'control', 'audit', 'vault') AND p.prosrc ~ '\\mpractice_entities\\M' ORDER BY 1`,
    );
    expect(rows.map((r) => r.key).sort()).toEqual(Object.keys(REVIEWED).sort());
  });

  it('自家的任職用登錄組織（org_id）查，不經過執業主體', async () => {
    const { rows } = await db.query<{ key: string }>(
      `SELECT n.nspname || '.' || p.proname AS key FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname || '.' || p.proname = ANY ($1) AND p.prosrc !~ 'm\\.org_id = v_org'`,
      [['registry.my_practitioner', 'registry.org_employments', 'registry.submit_practitioner', 'registry.submit_consent', 'registry.end_employment', 'registry.on_behalf_employments', 'vault.register_credential_evidence']],
    );
    expect(rows).toEqual([]);
  });
});
