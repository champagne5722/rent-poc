// 動產的位置、持有關係與跨組織讀取（#510、#511、#514、#515、#521，migration 0318 到 0323）。
// 動產主表、類別、種類與照片登記在 properties.ts。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import { seedMovable } from './properties';
import type { OrgTableCase, RegistryFunctionCase, RlsRegistration } from './types';

/** 一件動產與一筆單獨所有。持有關係只能引用組織認領的所有權人，所以先讓目前的 party 當管理員、建所有權人與聲明。 */
async function seedHolding(tx: OrgTx, orgId: string): Promise<string> {
  const movableId = await seedMovable(tx, orgId);
  const [partyId, userId, titleholderId, id] = [newUlid(), newUlid(), newUlid(), newUlid()];
  await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '滲透測試管理員')`, [partyId, `${partyId.toLowerCase()}@example.com`]);
  await tx.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
  await tx.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, userId]);
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [partyId]);
  await tx.query(`SELECT * FROM registry.create_titleholder($1, 'natural_person', '王○明', NULL, NULL, 'own', NULL)`, [titleholderId]);
  await tx.query(`SELECT * FROM registry.record_third_party_declaration($1, 'titleholder', $2, 'consent_obtained', NULL)`, [newUlid(), titleholderId]);
  await tx.query(
    `INSERT INTO org.movable_holdings (id, org_id, movable_id, titleholder_id, mode, share_num, share_den, started_on) VALUES ($1, $2, $3, $4, 'sole', 1, 1, '2026-01-01')`,
    [id, orgId, movableId, titleholderId],
  );
  return id;
}

const orgTables: Record<string, OrgTableCase> = {
  'org.movable_holdings': { appendOnly: true, seed: seedHolding },
  'org.movable_holding_endings': {
    appendOnly: true,
    async seed(tx, orgId) {
      const holdingId = await seedHolding(tx, orgId);
      const id = newUlid();
      await tx.query(`INSERT INTO org.movable_holding_endings (id, org_id, holding_id, ended_on) VALUES ($1, $2, $3, '2026-02-01')`, [id, orgId, holdingId]);
      return id;
    },
  },
};

const NO_PII = '不含證號、email、統編、核對紀錄 ID 與任職';

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.share_ok': {
    probe: null,
    reason: '純函式，只看傳入的兩個整數，不讀任何表（#511）',
    disclosure: { kind: 'none', reason: '只回布林' },
  },
  'registry.holding_set_problem': {
    probe: null,
    reason: '純函式，只看傳入的持有關係集合，不讀任何表（#511）',
    disclosure: { kind: 'none', reason: '只回原因碼' },
  },
  'registry.caller_may_place_in': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.caller_may_place_in($1) AS ok', [unitId]),
    reason: '呼叫者組織能不能在這個租賃單位往下建。別的組織的單位、不存在的單位與閘沒開都是 false（#510）',
    disclosure: { kind: 'none', reason: '只回布林' },
  },
  'registry.movable_holder_problem': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.movable_holder_problem($1) AS problem', [unitId]),
    reason: '呼叫者組織能不能引用這位所有權人。別的組織認領的、沒有人認領的與不存在的都是 not_found（#511）。行為測試在 movables/lifecycle-suite.ts',
    disclosure: { kind: 'none', reason: '只回原因碼，不回所有權人的資料' },
  },
  'registry.default_movable_holders': {
    probe: null,
    reason: '只讀呼叫者組織自己的認領，沒有接收別人能猜的 ID（#511）',
    disclosure: { kind: 'none', reason: `只回自己組織認領的所有權人編號。${NO_PII}`, call: (tx) => tx.query('SELECT * FROM registry.default_movable_holders()') },
  },
  'registry.movable_holding_summary': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.movable_holding_summary(ARRAY[$1])', [unitId]),
    reason: '只回呼叫者組織自己的動產與自己認領的所有權人。別的組織的與不存在的動產都是零列（#511）。行為測試在 movables/lifecycle-suite.ts',
    disclosure: { kind: 'none', reason: `回自己的動產的持有人名稱（自然人是遮罩姓名）與應有部分。${NO_PII}` },
  },
  'registry.owned_property_assets': {
    probe: null,
    reason: '只讀呼叫者組織自己的節點與營運資料，沒有接收別人能猜的 ID（#514）。行為測試在 movables/inventory-suite.ts',
    disclosure: {
      kind: 'none',
      reason: `回自己持有的物件、租賃單位，與所有權部裡自己那一列的遮罩姓名與應有部分，不回其他共有人。${NO_PII}`,
      call: (tx) => tx.query('SELECT * FROM registry.owned_property_assets()'),
    },
  },
  'registry.on_behalf_movables': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.on_behalf_movables($1)', [unitId]),
    reason: '受託的管理方以自己的代管租賃案件唯讀屋主的動產（#515）。案件不是自己的、不存在或判定不成立都是零列。跨組織滲透測試在 movables/cross-org-suite.ts',
    disclosure: { kind: 'none', reason: `回屋主放在委託租賃單位的動產，不回屋主組織的編號、持有關係、所有權人與照片。${NO_PII}` },
  },
  'registry.hosted_movable_repairs': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.hosted_movable_repairs($1)', [unitId]),
    reason: '屋主讀管理方資料區裡連到自己動產的修繕（#521）。動產不是自己的、不存在或判定不成立都是零列。跨組織滲透測試在 movables/cross-org-suite.ts',
    disclosure: { kind: 'none', reason: `只回報修日期、位置、內容、狀態與完成日期，不回報修人、處理者、費用與案件編號。${NO_PII}` },
  },
  'registry.hosted_movable_inspections': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.hosted_movable_inspections($1)', [unitId]),
    reason: '屋主讀管理方資料區裡連到自己動產的已確認點交（#521）。動產不是自己的、不存在或判定不成立都是零列。跨組織滲透測試在 movables/cross-org-suite.ts',
    disclosure: { kind: 'none', reason: `只回種類、日期、狀態與這件動產那一列的狀況、備註，不回度數、其他列、承租人與案件編號。${NO_PII}` },
  },
};

export const movablesRls: RlsRegistration = { orgTables, registryFunctions };
