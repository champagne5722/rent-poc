import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PARTIES } from '../demo-seed/mock-data/parties';
import { DEMO_TRANSCRIPT_BYTES } from '../demo-seed/mock-data/seed/properties';
import { RENEWAL_DEMO_EMAIL, RENEWAL_DEMO_TENANT_EMAIL } from '../demo-seed/mock-data/seed/renewal-demo';
import { sha256Hex } from '../file-store';
import { createPropertyAt } from '../ownership/test-kit';
import { withTx } from './database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from './route-test-kit';
import { newUlid } from './ulid';

// #1286 的一次性資料調整（migration 0461）：示範站既有的示範送件是遮罩姓名，契約上印不出來。
// 0461 只改示範種子建立的送件：送件人的帳號在種子的 example.com 清單裡（或代辦帳號的申請由種子帳號建立），
// 主張的姓名是舊種子的遮罩姓名，而且謄本檔是種子那一份（sha256 相同）。示範站的登入頁列出種子帳號，
// 使用者多半用這些帳號自己建資料，所以只看送件人分不出種子資料，謄本檔才分得出。做法是以擁有者身分新增一份同內容、完整假姓名的送件，並設為節點目前的送件。
// 測試先蓋出舊版樣貌的資料，再重跑 0461（建立測試資料庫時已跑過一次，空資料庫是無動作）。

const MIGRATION = readFileSync(path.join(process.cwd(), 'db/migrations/0461_demo_owner_full_names.sql'), 'utf8');

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OUTSIDER = newUlid();
const SEED_SHA = sha256Hex(DEMO_TRANSCRIPT_BYTES);
const USER_SHA = 'b'.repeat(64);

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    // 示範屋主：種子帳號 lin@example.com
    await db.query(`UPDATE control.parties SET email = 'lin@example.com' WHERE id = $1`, [TEST_PARTY_ID]);
    // 使用者自己在示範站建立的帳號
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'someone@gmail.test', '某人')`, [OUTSIDER]);
  });
});

const unitOf = (orgId: string, partyId: string, propertyId: string) =>
  withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId])).rows[0].rental_unit_id);
const namesOf = (orgId: string, partyId: string, unitId: string) =>
  withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<{ owner_name: string }>('SELECT owner_name FROM registry.unit_owner_names($1)', [unitId])).rows.map((r) => r.owner_name));
const submissionCount = (orgId: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM org.ownership_submissions')).rows[0].n);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
const runMigration = () => kit.asOwner((db) => db.exec(MIGRATION));

describe('0461：示範送件的遮罩姓名換成完整的假姓名', () => {
  it('示範屋主的契約姓名變成完整姓名；使用者自己的遮罩姓名資料、已完成的契約不變；重跑沒有動作', async () => {
    const demoProperty = await createPropertyAt(kit, 'verified', { orgId: kit.orgA, partyId: TEST_PARTY_ID, claimedOwner: '林○萱', transcriptSha256: SEED_SHA });
    const outsiderProperty = await createPropertyAt(kit, 'verified', { orgId: kit.orgB, partyId: OUTSIDER, claimedOwner: '林○萱', transcriptSha256: SEED_SHA });
    const demoUnit = await unitOf(kit.orgA, TEST_PARTY_ID, demoProperty);
    const outsiderUnit = await unitOf(kit.orgB, OUTSIDER, outsiderProperty);
    expect(await namesOf(kit.orgA, TEST_PARTY_ID, demoUnit)).toEqual(['林○萱']);

    // 已完成的契約：印的是當時的姓名，0461 不碰
    const contractId = newUlid();
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields) VALUES ($1, $2, 'lease', '{"landlordName":"林○萱"}'::jsonb, '[]'::jsonb)`, [contractId, kit.orgA]);
      await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
    });

    await runMigration();
    expect(await namesOf(kit.orgA, TEST_PARTY_ID, demoUnit)).toEqual(['林雅萱']);
    expect(await namesOf(kit.orgB, OUTSIDER, outsiderUnit)).toEqual(['林○萱']);
    const [contract] = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ status: string; fields: { landlordName: string } }>('SELECT status, fields FROM org.contracts WHERE id = $1', [contractId])).rows,
    );
    expect(contract).toMatchObject({ status: 'completed', fields: { landlordName: '林○萱' } });

    // 送件只增不改：舊的送件留著，多一份新的
    const before = await submissionCount(kit.orgA);
    await runMigration();
    expect(await submissionCount(kit.orgA)).toBe(before);
    expect(await namesOf(kit.orgA, TEST_PARTY_ID, demoUnit)).toEqual(['林雅萱']);
  });

  it('使用者用種子帳號自己送的件：主張同一個遮罩姓名，但謄本檔不是種子那一份，不改', async () => {
    const userProperty = await createPropertyAt(kit, 'verified', { orgId: kit.orgA, partyId: TEST_PARTY_ID, claimedOwner: '林○萱', transcriptSha256: USER_SHA });
    const userUnit = await unitOf(kit.orgA, TEST_PARTY_ID, userProperty);
    const before = await submissionCount(kit.orgA);

    await runMigration();
    expect(await namesOf(kit.orgA, TEST_PARTY_ID, userUnit)).toEqual(['林○萱']);
    expect(await submissionCount(kit.orgA)).toBe(before);
  });

  it('命中條件用的雜湊是種子謄本檔的 sha256', () => {
    expect(MIGRATION).toContain(`'${SEED_SHA}'`);
  });

  it('種子帳號清單涵蓋示範種子程式裡的每一個 example.com 帳號（漏一個，那個帳號的送件就不會被改）', () => {
    const dir = path.join(process.cwd(), 'src/lib/demo-seed');
    const sources = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const emails = new Set(sources.flatMap((f) => [...readFileSync(path.join(dir, f), 'utf8').matchAll(/['`]([A-Za-z0-9.-]+@example\.com)['`]/g)].map((m) => m[1].toLowerCase())));
    expect(emails.size).toBeGreaterThan(50);
    // 0461 之後才加的種子帳號：送件時主張的已是完整的假姓名（OwnerSpec.ownerName），沒有舊版的遮罩姓名要改，0461 不必涵蓋。
    // 承租人帳號不送件。已存在的 migration 不改（docs/agents/implementing.md），所以列在這裡
    const AFTER_0461 = new Set([RENEWAL_DEMO_EMAIL, RENEWAL_DEMO_TENANT_EMAIL]); // 續約示範（#1475，seed/renewal-demo.ts）
    expect([...emails].filter((email) => !AFTER_0461.has(email) && !MIGRATION.includes(`'${email}'`))).toEqual([]);
  });

  it('對照表涵蓋舊種子的每一個遮罩姓名（parties.ts 的 name 對 fullName）', () => {
    for (const party of PARTIES) {
      if (!('fullName' in party)) continue;
      expect(MIGRATION).toContain(`"${party.name}": "${party.fullName}"`);
    }
    for (const pair of ['"示範申請人": "吳志成"', '"周○生": "周文生"', '"蘇○明": "蘇志明"']) expect(MIGRATION).toContain(pair);
  });
});
