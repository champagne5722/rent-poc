import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listIdentityOptions } from '../auth/account-service';
import { createLocalFileStore } from '../file-store/local-file-store';
import { getOwnershipGate } from '../ownership/repository';
import { createLivePracticeRegistry, txRunner } from '../practice-registry/live-adapter';
import { withTx } from '../pg/database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import {
  DEMO_CERTIFICATE,
  DEMO_CO_HOLDERS,
  DEMO_CO_PROPERTY,
  DEMO_INQUIRY,
  DEMO_LISTED,
  DEMO_MANAGER_TAX_ID,
  DEMO_MASTER_LESSOR_TAX_ID,
  DEMO_ORG_NAME,
  DEMO_PROPERTY,
  DEMO_SEED_DEFAULT_EMAIL,
  DEMO_SEED_EMAIL_ENV,
  DEMO_SEED_ROLES,
  readDemoSeedEmails,
  runDemoSeed,
} from './seed';

// 示範資料種子（MIL-91）：連跑兩次，第二次不新增任何資料。資料庫是 PGlite（app_rw，RLS 生效）。

const NOW = new Date('2026-11-10T10:00:00Z');
const COUNTED_TABLES = [
  'control.parties',
  'control.users',
  'control.orgs',
  'control.org_memberships',
  'control.sessions',
  'control.org_invitations',
  'registry.credential_checks',
  'registry.practice_licenses',
  'registry.practitioners',
  'registry.practitioner_employments',
  'registry.review_items',
  'audit.events',
];

let kit: RouteDb;
let storeRoot: string;
let store: ReturnType<typeof createLocalFileStore>;
beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-seed-'));
  store = createLocalFileStore(storeRoot);
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

async function counts(): Promise<Record<string, number>> {
  return kit.asOwner(async (db) => {
    const out: Record<string, number> = {};
    for (const table of COUNTED_TABLES) {
      // 稽核表歸 audit_owner，app_owner 沒有讀取權限
      await db.exec(table.startsWith('audit.') ? 'SET ROLE audit_owner' : 'SET ROLE app_owner');
      const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      out[table] = rows[0].n;
    }
    return out;
  }).then(async (out) => {
    // 物件、所有權節點、謄本送件與通知都掛 RLS，要用屋主組織的脈絡才讀得到。第一位屋主的數字不加前綴，第二位屋主加 owner2: 前綴
    Object.assign(out, await orgCounts(DEMO_ORG_NAME.owner, ''), await orgCounts(DEMO_ORG_NAME.owner2, 'owner2:'));
    return out;
  });
}

async function orgCounts(orgName: string, prefix: string): Promise<Record<string, number>> {
  const org = await withTx({ kind: 'control' }, (tx) => tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [orgName]));
  const out: Record<string, number> = {};
  for (const table of ['org.properties', 'org.ownership_nodes', 'org.ownership_submissions', 'org.notifications', 'org.listings', 'org.listing_inquiries']) {
    out[`${prefix}${table}`] =
      org.rows.length === 0
        ? 0
        : await withTx({ kind: 'org', orgId: org.rows[0].id, partyId: TEST_PARTY_ID }, async (tx) =>
            (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
          );
  }
  return out;
}

describe('readDemoSeedEmails', () => {
  it('沒設環境變數時用 example.com 的預設值', () => {
    const emails = readDemoSeedEmails({});
    for (const role of DEMO_SEED_ROLES) {
      expect(emails[role]).toBe(DEMO_SEED_DEFAULT_EMAIL[role]);
      expect(emails[role].endsWith('@example.com')).toBe(true);
    }
  });

  it('環境變數的值轉成小寫並去空白', () => {
    expect(readDemoSeedEmails({ [DEMO_SEED_EMAIL_ENV.owner]: '  Owner@Example.org ' }).owner).toBe('owner@example.org');
  });

  it('值不合格或重複時丟錯', () => {
    expect(() => readDemoSeedEmails({ [DEMO_SEED_EMAIL_ENV.owner]: 'not-an-email' })).toThrow(DEMO_SEED_EMAIL_ENV.owner);
    expect(() =>
      readDemoSeedEmails({ [DEMO_SEED_EMAIL_ENV.owner]: 'same@example.org', [DEMO_SEED_EMAIL_ENV.tenant]: 'same@example.org' }),
    ).toThrow('各不相同');
  });
});

describe('runDemoSeed', () => {
  it('第一次建立全部資料，第二次執行不新增任何資料', async () => {
    const emails = readDemoSeedEmails({});
    const first = await runDemoSeed(emails, { now: NOW, store });
    expect(first.every((s) => s.result === 'created')).toBe(true);
    const afterFirst = await counts();

    const second = await runDemoSeed(emails, { now: new Date(NOW.getTime() + 60_000), store });
    expect(second.every((s) => s.result === 'exists')).toBe(true);
    expect(await counts()).toEqual(afterFirst);
  });

  it('建出八個帳號，各自有對應的身分', async () => {
    const emails = readDemoSeedEmails({});
    const kindsOf = async (email: string) =>
      withTx({ kind: 'control' }, async (tx) => {
        const { rows } = await tx.query<{ user_id: string; party_id: string }>(
          'SELECT u.id AS user_id, p.id AS party_id FROM control.parties p JOIN control.users u ON u.party_id = p.id WHERE p.email = $1',
          [email],
        );
        expect(rows).toHaveLength(1);
        const options = await listIdentityOptions(tx, { userId: rows[0].user_id, partyId: rows[0].party_id });
        return options.map((o) => o.kind);
      });

    expect(await kindsOf(emails.owner)).toEqual(['owner']);
    expect(await kindsOf(emails.owner2)).toEqual(['owner']);
    expect(await kindsOf(emails.manager)).toEqual(['practice']);
    expect(await kindsOf(emails.masterLessor)).toEqual(['practice']);
    // 兩位專任管理人員用邀請加入業者組織，各有一個執業主體組織的身分
    expect(await kindsOf(emails.managerAgent)).toEqual(['practice']);
    expect(await kindsOf(emails.masterLessorAgent)).toEqual(['practice']);
    // 承租人身分要有案件才成立
    expect(await kindsOf(emails.tenant)).toEqual([]);
    expect(await kindsOf(emails.operator)).toEqual(['operator']);
  });

  it('只有營運者帳號有平台組織的成員資格', async () => {
    const { rows } = await withTx({ kind: 'control' }, (tx) =>
      tx.query<{ email: string }>(
        `SELECT p.email FROM control.org_memberships m
           JOIN control.orgs o ON o.id = m.org_id AND o.kind = 'platform'
           JOIN control.users u ON u.id = m.user_id
           JOIN control.parties p ON p.id = u.party_id`,
      ),
    );
    expect(rows.map((r) => r.email)).toEqual([DEMO_SEED_DEFAULT_EMAIL.operator]);
  });

  it('示範物件走正式流程通過核對：一個已驗證的節點、一份送件、一則通知，重跑不增加', async () => {
    const state = await counts();
    // 第一位屋主有示範物件、共有物件與兩個刊登用的物件，各一個節點、一份送件、一則通知（示範詢問不寫通知）
    expect(state['org.ownership_nodes']).toBe(4);
    expect(state['org.ownership_submissions']).toBe(4);
    expect(state['org.notifications']).toBe(4);
    const org = await withTx({ kind: 'control' }, (tx) => tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [DEMO_ORG_NAME.owner]));
    const gate = await withTx({ kind: 'org', orgId: org.rows[0].id, partyId: TEST_PARTY_ID }, async (tx) => {
      const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE name = $1', [DEMO_PROPERTY.name]);
      return getOwnershipGate(tx, rows[0].rental_unit_id);
    });
    expect(gate.nodeStatus).toBe('verified');
  });

  it('共有物件：所有權部兩列，兩位屋主各有一個已驗證的節點，第二位屋主讀到自己那一列', async () => {
    const state = await counts();
    expect(state['org.properties']).toBe(4);
    // 第二位屋主沒有自己的單獨物件，只有共有物件
    expect(state['owner2:org.properties']).toBe(1);
    expect(state['owner2:org.ownership_nodes']).toBe(1);
    expect(state['owner2:org.ownership_submissions']).toBe(1);
    expect(state['owner2:org.notifications']).toBe(1);

    const read = async (orgName: string) => {
      const org = await withTx({ kind: 'control' }, (tx) => tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [orgName]));
      return withTx({ kind: 'org', orgId: org.rows[0].id, partyId: TEST_PARTY_ID }, async (tx) => {
        const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE name = $1', [DEMO_CO_PROPERTY.name]);
        expect(rows).toHaveLength(1);
        const gate = await getOwnershipGate(tx, rows[0].rental_unit_id);
        const roster = (await tx.query<{ row_no: number; holder_masked: string; share_num: number; share_den: number; is_mine: boolean; ownership_type: string }>(
          'SELECT row_no, holder_masked, share_num, share_den, is_mine, ownership_type FROM registry.get_ownership_roster($1) ORDER BY row_no',
          [rows[0].rental_unit_id],
        )).rows;
        return { gate, roster };
      });
    };

    const first = await read(DEMO_ORG_NAME.owner);
    const second = await read(DEMO_ORG_NAME.owner2);
    expect(first.gate.nodeStatus).toBe('verified');
    expect(second.gate.nodeStatus).toBe('verified');
    expect(first.gate.node?.id).not.toBe(second.gate.node?.id);
    for (const { roster } of [first, second]) {
      expect(roster.map((r) => [r.row_no, r.holder_masked, r.share_num, r.share_den, r.ownership_type])).toEqual([
        [1, DEMO_CO_HOLDERS[0], 1, 2, 'common'],
        [2, DEMO_CO_HOLDERS[1], 1, 2, 'common'],
      ]);
    }
    expect(first.roster.map((r) => r.is_mine)).toEqual([true, false]);
    expect(second.roster.map((r) => r.is_mine)).toEqual([false, true]);
  });

  it('屋主組織有示範物件、共有物件與兩個刊登用的物件，不留 session，示範業者的統編不是真實統編', async () => {
    const state = await counts();
    expect(state['org.properties']).toBe(4);
    expect(state['control.sessions']).toBe(0);
    // 台灣統編的檢查碼：各位數乘 1,2,1,2,1,2,4,1，十位數相加後必須被 10 整除（第 7 位是 7 時另有規則）
    const valid = (id: string) => {
      const weights = [1, 2, 1, 2, 1, 2, 4, 1];
      const sum = [...id].reduce((acc, ch, i) => {
        const p = Number(ch) * weights[i];
        return acc + Math.floor(p / 10) + (p % 10);
      }, 0);
      return sum % 10 === 0 || (id[6] === '7' && (sum + 1) % 10 === 0);
    };
    expect(valid(DEMO_MANAGER_TAX_ID)).toBe(false);
  });
});

describe('前台的示範刊登與詢問（#767）', () => {
  it('兩筆示範刊登在前台搜得到，示範物件本身沒有刊登，第一筆刊登有一則示範詢問', async () => {
    const published = await withTx({ kind: 'control' }, async (tx) =>
      (await tx.query<{ title: string; district: string; approx_lat: number | null }>('SELECT title, district, approx_lat FROM control.published_listings ORDER BY title')).rows,
    );
    expect(published.map((r) => r.title).sort()).toEqual(DEMO_LISTED.map((l) => l.listing.title).sort());
    expect(published.map((r) => r.district).sort()).toEqual(['中山區', '信義區']);
    expect(published.every((r) => r.approx_lat !== null)).toBe(true);

    const org = await withTx({ kind: 'control' }, (tx) => tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [DEMO_ORG_NAME.owner]));
    const rows = await withTx({ kind: 'org', orgId: org.rows[0].id, partyId: TEST_PARTY_ID }, async (tx) => ({
      unlistedProperty: (
        await tx.query('SELECT 1 FROM org.listings l JOIN org.properties p ON p.id = l.property_id WHERE p.name = $1', [DEMO_PROPERTY.name])
      ).rows.length,
      inquiries: (
        await tx.query<{ name: string; email: string; title: string; status: string }>(
          'SELECT i.name, i.email, l.title, i.status FROM org.listing_inquiries i JOIN org.listings l ON l.id = i.listing_id',
        )
      ).rows,
    }));
    expect(rows.unlistedProperty).toBe(0);
    expect(rows.inquiries).toEqual([
      { name: DEMO_INQUIRY.name, email: DEMO_SEED_DEFAULT_EMAIL.tenant, title: DEMO_LISTED[0].listing.title, status: 'new' },
    ]);
  });
});

describe('舊版種子建的示範刊登沒有位置（#820）', () => {
  it('重跑後補上位置，不新增刊登；使用者改過標題的刊登不動', async () => {
    const org = await withTx({ kind: 'control' }, (tx) => tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [DEMO_ORG_NAME.owner]));
    const inOwnerOrg = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
      withTx({ kind: 'org', orgId: org.rows[0].id, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T>(sql, params)).rows);
    const read = () => inOwnerOrg<{ title: string; marked: boolean }>('SELECT title, marked_lat IS NOT NULL AS marked FROM org.listings ORDER BY id');
    const titles = DEMO_LISTED.map((l) => l.listing.title);
    await inOwnerOrg('UPDATE org.listings SET marked_lat = NULL, marked_lng = NULL');
    await runDemoSeed(readDemoSeedEmails({}), { now: NOW, store });
    expect(await read()).toEqual(titles.map((title) => ({ title, marked: true })));

    await inOwnerOrg('UPDATE org.listings SET marked_lat = NULL, marked_lng = NULL');
    await inOwnerOrg("UPDATE org.listings SET title = '使用者改的標題' WHERE title = $1", [titles[1]]);
    await runDemoSeed(readDemoSeedEmails({}), { now: NOW, store });
    expect(await read()).toEqual([{ title: titles[0], marked: true }, { title: '使用者改的標題', marked: false }]);
  });
});

describe('部署時替示範刊登補上位置（migration 0278）', () => {
  it('補的位置和種子相同，使用者改過標題的不動', async () => {
    await kit.reset();
    await runDemoSeed(readDemoSeedEmails({}), { now: NOW, store });
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, '0278_demo_listing_locations.sql'), 'utf8');
    const org = await withTx({ kind: 'control' }, (tx) => tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [DEMO_ORG_NAME.owner]));
    const inOwnerOrg = (statement: string) => withTx({ kind: 'org', orgId: org.rows[0].id, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ title: string; marked_lat: number | null }>(statement)).rows);
    const read = () => inOwnerOrg('SELECT title, marked_lat, marked_lng FROM org.listings ORDER BY title');
    const seeded = await read();

    await inOwnerOrg('UPDATE org.listings SET marked_lat = NULL, marked_lng = NULL');
    await kit.asOwner((db) => db.exec(sql));
    expect(await read()).toEqual(seeded);

    await inOwnerOrg("UPDATE org.listings SET marked_lat = NULL, marked_lng = NULL, title = '使用者改的標題' WHERE district = '中山區'");
    await kit.asOwner((db) => db.exec(sql));
    expect((await read()).find((r) => r.title === '使用者改的標題')?.marked_lat).toBeNull();
  });
});

describe('業別與專任管理人員已核對（MIL-256）', () => {
  const ownerRows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    kit.asOwner(async (db) => (await db.query<T>(sql, params)).rows);

  // 副本在測試內取得會在該測試結束後關閉，所以資料庫重置與種子放在 beforeAll
  beforeAll(async () => {
    await kit.reset();
    await runDemoSeed(readDemoSeedEmails({}), { now: NOW, store });
  });

  it('代管業者與包租業者的業別都已驗證，各有一筆核對紀錄', async () => {
    const licenses = await ownerRows<{ tax_id: string; kind: string; state: string; permit_no: string | null; checks: number }>(
      `SELECT e.tax_id, l.kind, l.state, l.permit_no,
              (SELECT count(*)::int FROM registry.credential_checks c WHERE c.subject_id = l.id AND c.result = 'match') AS checks
         FROM registry.practice_licenses l JOIN registry.practice_entities e ON e.id = l.entity_id ORDER BY e.tax_id`,
    );
    expect(licenses).toEqual([
      expect.objectContaining({ tax_id: DEMO_MANAGER_TAX_ID, kind: 'management', state: 'verified', checks: 1 }),
      expect.objectContaining({ tax_id: DEMO_MASTER_LESSOR_TAX_ID, kind: 'master_lease', state: 'verified', checks: 1 }),
    ]);
    expect(licenses.every((l) => l.permit_no !== null)).toBe(true);
  });

  it('兩家業者各有一位專任管理人員：證書與任職都已驗證，證號不同，任職各在自己的業者', async () => {
    const rows = await ownerRows<{ tax_id: string; email: string; cert_state: string; emp_state: string; certificate_key: string; valid_until: string }>(
      `SELECT e.tax_id, p.email, c.state AS cert_state, m.state AS emp_state, c.certificate_key, c.valid_until::text AS valid_until
         FROM registry.practitioner_employments m
         JOIN registry.practitioners c ON c.id = m.practitioner_id
         JOIN registry.practice_entities e ON e.id = m.entity_id
         JOIN control.parties p ON p.id = c.party_id ORDER BY e.tax_id`,
    );
    const defaults = DEMO_SEED_DEFAULT_EMAIL;
    expect(rows).toEqual([
      { tax_id: DEMO_MANAGER_TAX_ID, email: defaults.managerAgent, cert_state: 'verified', emp_state: 'verified', certificate_key: `rental_housing_manager:${DEMO_CERTIFICATE.certYear}:${DEMO_CERTIFICATE.certWord}:${DEMO_CERTIFICATE.serial.managerAgent}`, valid_until: DEMO_CERTIFICATE.validUntil },
      { tax_id: DEMO_MASTER_LESSOR_TAX_ID, email: defaults.masterLessorAgent, cert_state: 'verified', emp_state: 'verified', certificate_key: `rental_housing_manager:${DEMO_CERTIFICATE.certYear}:${DEMO_CERTIFICATE.certWord}:${DEMO_CERTIFICATE.serial.masterLessorAgent}`, valid_until: DEMO_CERTIFICATE.validUntil },
    ]);
    expect(new Set(rows.map((r) => r.certificate_key)).size).toBe(2);
  });

  it('審核台沒有留下待核對的項目，也沒有因為不符而寄信或要補件', async () => {
    const open = await ownerRows<{ type: string }>(`SELECT type FROM registry.review_items WHERE status = 'open' AND type IN ('license', 'certificate', 'employment', 'consent')`);
    expect(open).toEqual([]);
    const results = await ownerRows<{ result: string }>('SELECT DISTINCT result FROM registry.credential_checks');
    expect(results).toEqual([{ result: 'match' }]);
  });

  it('兩位管理人員是各自業者的業務人員，不是管理員', async () => {
    const rows = await ownerRows<{ tax_id: string; email: string; role: string }>(
      `SELECT e.tax_id, p.email, m.role FROM control.org_memberships m
         JOIN registry.practice_entities e ON e.org_id = m.org_id
         JOIN control.users u ON u.id = m.user_id JOIN control.parties p ON p.id = u.party_id
        WHERE p.email IN ($1, $2) ORDER BY e.tax_id`,
      [DEMO_SEED_DEFAULT_EMAIL.managerAgent, DEMO_SEED_DEFAULT_EMAIL.masterLessorAgent],
    );
    expect(rows).toEqual([
      { tax_id: DEMO_MANAGER_TAX_ID, email: DEMO_SEED_DEFAULT_EMAIL.managerAgent, role: 'staff' },
      { tax_id: DEMO_MASTER_LESSOR_TAX_ID, email: DEMO_SEED_DEFAULT_EMAIL.masterLessorAgent, role: 'staff' },
    ]);
  });

  it('種子不建申請，也沒有案件對應到申請', async () => {
    const requests = await ownerRows<{ n: number }>('SELECT count(*)::int AS n FROM registry.mandate_requests');
    const links = await ownerRows<{ n: number }>('SELECT count(*)::int AS n FROM registry.request_cases');
    expect([requests[0].n, links[0].n]).toEqual([0, 0]);
  });

  it('真實的執業登錄 adapter 查得到：業者的業別已驗證，專任管理人員是可選的人員，不需要 PRACTICE_REGISTRY=seed', async () => {
    const cases = [
      { adminEmail: DEMO_SEED_DEFAULT_EMAIL.manager, agentEmail: DEMO_SEED_DEFAULT_EMAIL.managerAgent, kind: 'management' as const },
      { adminEmail: DEMO_SEED_DEFAULT_EMAIL.masterLessor, agentEmail: DEMO_SEED_DEFAULT_EMAIL.masterLessorAgent, kind: 'master_lease' as const },
    ];
    for (const c of cases) {
      const admin = await withTx({ kind: 'control' }, async (tx) =>
        (await tx.query<{ org_id: string; party_id: string }>(
          `SELECT m.org_id, p.id AS party_id FROM control.parties p JOIN control.users u ON u.party_id = p.id
             JOIN control.org_memberships m ON m.user_id = u.id WHERE p.email = $1`,
          [c.adminEmail],
        )).rows[0],
      );
      const found = await withTx({ kind: 'org', orgId: admin.org_id, partyId: admin.party_id }, async (tx) => {
        const registry = createLivePracticeRegistry({ run: txRunner(tx), now: () => NOW });
        const [entity] = await registry.listEntities({ licenseKind: c.kind });
        const people = await registry.listPractitioners(entity.id, { certificateKinds: ['rental_housing_manager'], fullTime: true, licenseKind: c.kind });
        return { entity, people };
      });
      expect(found.entity.licenseKinds).toContain(c.kind);
      expect(found.people).toHaveLength(1);
      expect(found.people[0]).toMatchObject({ certificateKind: 'rental_housing_manager', fullTime: true, entityId: found.entity.id });
    }
  });

  it('可以用環境變數換管理人員的 email', () => {
    const emails = readDemoSeedEmails({ [DEMO_SEED_EMAIL_ENV.managerAgent]: 'Agent-A@Example.org', [DEMO_SEED_EMAIL_ENV.masterLessorAgent]: 'agent-b@example.org' });
    expect(emails.managerAgent).toBe('agent-a@example.org');
    expect(emails.masterLessorAgent).toBe('agent-b@example.org');
  });
});

describe('已跑過舊版種子的資料庫', () => {
  it('物件已存在但沒有核對時，重跑新版種子後示範物件變成已核對，不重複建立物件', async () => {
    await kit.reset();
    const emails = readDemoSeedEmails({});
    // 謄本寫檔失敗：種子建完帳號、組織與物件後在核對這一步中斷，資料庫停在舊版種子的狀態
    const brokenStore = { ...store, write: async () => { throw new Error('寫檔失敗'); } } as typeof store;
    await expect(runDemoSeed(emails, { now: NOW, store: brokenStore })).rejects.toThrow('寫檔失敗');
    const before = await counts();
    expect(before['org.properties']).toBe(1);
    expect(before['org.ownership_nodes']).toBe(0);

    const steps = await runDemoSeed(emails, { now: new Date(NOW.getTime() + 60_000), store });
    expect(steps.find((s) => s.step === '屋主的示範物件')?.result).toBe('exists');
    expect(steps.find((s) => s.step === '示範物件通過文件核對')?.result).toBe('created');
    const after = await counts();
    // 示範物件不重複建立，共有物件是新補的
    expect(after['org.properties']).toBe(4);
    expect(after['org.ownership_nodes']).toBe(4);
  });

  it('示範物件已核對、還沒有第二位屋主與共有物件時，重跑只補新資料，既有物件不動', async () => {
    await kit.reset();
    const emails = readDemoSeedEmails({});
    // 第一位屋主的共有物件步驟寫檔失敗：示範物件已核對，第二位屋主與共有物件都還沒有
    let writes = 0;
    const flakyStore = {
      ...store,
      write: async (...args: Parameters<typeof store.write>) => {
        if (++writes > 1) throw new Error('寫檔失敗');
        return store.write(...args);
      },
    } as typeof store;
    await expect(runDemoSeed(emails, { now: NOW, store: flakyStore })).rejects.toThrow('寫檔失敗');
    const before = await counts();
    expect(before['org.ownership_nodes']).toBe(1);
    expect(before['owner2:org.properties']).toBe(0);

    const steps = await runDemoSeed(emails, { now: new Date(NOW.getTime() + 60_000), store });
    expect(steps.find((s) => s.step === '屋主的示範物件')?.result).toBe('exists');
    expect(steps.find((s) => s.step === '示範物件通過文件核對')?.result).toBe('exists');
    expect(steps.find((s) => s.step === '屋主（第二位）的共有物件通過文件核對')?.result).toBe('created');
    const after = await counts();
    expect(after['org.properties']).toBe(4);
    expect(after['org.ownership_nodes']).toBe(4);
    expect(after['owner2:org.properties']).toBe(1);
    expect(after['owner2:org.ownership_nodes']).toBe(1);
  });

  it('物件都已核對、代管業者的業別已核對、包租業者的業別送件時中斷：重跑只補後面的步驟（MIL-256）', async () => {
    await kit.reset();
    const emails = readDemoSeedEmails({});
    // 寫檔次序：五份謄本（示範物件、共有物件兩份、兩個刊登用的物件），代管業者的業別證明，之後包租業者的業別證明寫檔失敗
    let writes = 0;
    const flakyStore = {
      ...store,
      write: async (...args: Parameters<typeof store.write>) => {
        if (++writes > 6) throw new Error('寫檔失敗');
        return store.write(...args);
      },
    } as typeof store;
    await expect(runDemoSeed(emails, { now: NOW, store: flakyStore })).rejects.toThrow('寫檔失敗');

    const steps = await runDemoSeed(emails, { now: new Date(NOW.getTime() + 60_000), store });
    const resultOf = (step: string) => steps.find((s) => s.step === step)?.result;
    expect(resultOf('屋主（第二位）的共有物件通過文件核對')).toBe('exists');
    expect(resultOf('代管業者的業別通過核對')).toBe('exists');
    expect(resultOf('包租業者的業別通過核對')).toBe('created');
    expect(resultOf('代管業者的專任管理人員通過核對')).toBe('created');
    expect(resultOf('包租業者的專任管理人員通過核對')).toBe('created');

    const again = await runDemoSeed(emails, { now: new Date(NOW.getTime() + 120_000), store });
    expect(again.every((s) => s.result === 'exists')).toBe(true);
  });
});
