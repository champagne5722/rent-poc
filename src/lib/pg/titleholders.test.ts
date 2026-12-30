import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isAuditAction } from '../audit/actions';
import { verifyChain } from '../audit/verify';
import { PLATFORM_ORG_ID } from '../auth/config';
import { holderMaskedAcceptable } from '../ownership/roster';
import {
  createTitleholder,
  DEFAULT_LEGAL,
  DEFAULT_NATURAL,
  getTitleholder,
  listTitleholders,
  seedTranscriptTitleholder,
  updateTitleholder,
  type OwnerQuery,
} from '../titleholders/test-kit';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, PAST_MEMBERSHIP_CHECK, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// GitHub #463：所有權人的四張只增表、遮罩姓名檢查與定義者函式（migration 0120_titleholders_and_org_form）。
// 一律以 app_rw 從外部觀察；看 registry 的列或直接寫資料時才用 asRole 換成 app_owner。
// 真實 PostgreSQL 才測得到的部分（並發修改）在 titleholders.pg.test.ts。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;

const orgA = newUlid();
const orgB = newUlid();
const adminA = { party: newUlid(), user: newUlid() };
const staffA = { party: newUlid(), user: newUlid() };
const viewerA = { party: newUlid(), user: newUlid() };
const adminB = { party: newUlid(), user: newUlid() };
const outsider = { party: newUlid(), user: newUlid() };
const operator = { party: newUlid(), user: newUlid() };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);
const ownerRows = (sql: string, params: unknown[] = []) => owner(async () => (await db.query<Row>(sql, params)).rows);
const ownerQuery: OwnerQuery = { query: (sql, params) => owner(() => db.query(sql, params)) };

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await owner(async () => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲方'), ($2, '乙方')`, [orgA, orgB]);
    const people: ReadonlyArray<[{ party: string; user: string }, string, [string, string] | null]> = [
      [adminA, '甲方管理員', [orgA, 'admin']],
      [staffA, '甲方業務', [orgA, 'staff']],
      [viewerA, '甲方唯讀', [orgA, 'viewer']],
      [adminB, '乙方管理員', [orgB, 'admin']],
      [outsider, '外人', null],
      [operator, '營運者', [PLATFORM_ORG_ID, 'admin']],
    ];
    for (const [p, name, membership] of people) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [p.party, `${p.party.toLowerCase()}@example.com`, name]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [p.user, p.party]);
      if (membership) await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)`, [newUlid(), membership[0], p.user, membership[1]]);
    }
  });
});

const as = <T>(orgId: string, partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId }, fn);
/** 不是這個組織的成員，而且走過了 withTx 的確認：測資料庫函式自己也會擋。 */
const asNonMember = <T>(orgId: string, partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId, ...PAST_MEMBERSHIP_CHECK }, fn);
const asAdminA = <T>(fn: (tx: OrgTx) => Promise<T>) => as(orgA, adminA.party, fn);
const asAdminB = <T>(fn: (tx: OrgTx) => Promise<T>) => as(orgB, adminB.party, fn);
const asOperatorIn = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>, userId = operator.user) =>
  withTx({ kind: 'operator', operatorId: userId, orgId, ticketId: 'desk:test' }, (tx) => fn(tx as OrgTx));
const events = (orgId: string, partyId: string) =>
  as(orgId, partyId, async (tx) => (await tx.query<Row>(`SELECT seq, actor_type, actor_id, action, object_type, object_id, payload FROM audit.events WHERE action LIKE 'titleholder.%' ORDER BY seq`)).rows);

// ---------------------------------------------------------------------------
describe('表與觸發器', () => {
  const FIRST_COLUMN: Record<string, string> = { titleholders: 'id', titleholder_versions: 'name', titleholder_claims: 'org_id', titleholder_merges: 'into_id' };
  const TABLES = Object.keys(FIRST_COLUMN);

  it('四張表在 registry，app_rw 沒有任何直接權限', async () => {
    for (const table of TABLES) {
      const { rows } = await db.query<Row>(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'registry' AND c.relname = $1`, [table]);
      expect(rows.length, table).toBe(1);
      for (const sql of [`SELECT * FROM registry.${table}`, `DELETE FROM registry.${table}`, `UPDATE registry.${table} SET ${FIRST_COLUMN[table]} = ${FIRST_COLUMN[table]}`, `TRUNCATE registry.${table}`]) {
        await expect(asAdminA((tx) => tx.query(sql)), `${table}: ${sql}`).rejects.toThrow(/permission denied/);
      }
    }
  });

  it('更新、刪除、清空都被觸發器擋下', async () => {
    const id = await asAdminA(async (tx) => (await createTitleholder(tx)).id);
    const statements = [
      `UPDATE registry.titleholders SET source = source`,
      `DELETE FROM registry.titleholders`,
      `TRUNCATE registry.titleholders, registry.titleholder_versions, registry.titleholder_claims, registry.titleholder_merges, registry.titleholder_relations, registry.holdings, registry.holding_endings`, // 有外鍵參照時，必須同一個語句清空
      `UPDATE registry.titleholder_versions SET name = name`,
      `DELETE FROM registry.titleholder_versions`,
      `TRUNCATE registry.titleholder_versions`,
      `UPDATE registry.titleholder_claims SET org_id = org_id`,
      `DELETE FROM registry.titleholder_claims`,
      `TRUNCATE registry.titleholder_claims`,
    ];
    for (const sql of statements) {
      await expect(owner(() => db.query(sql)), sql).rejects.toThrow(/只增不改/);
    }
    // 併入表先寫一筆，再試三種寫法
    const other = await asAdminA(async (tx) => (await createTitleholder(tx, { kind: 'natural_person', name: '李○安' })).id);
    await owner(() => db.query(`INSERT INTO registry.titleholder_merges (from_id, into_id) VALUES ($1, $2)`, [id, other]));
    for (const sql of [`UPDATE registry.titleholder_merges SET into_id = into_id`, `DELETE FROM registry.titleholder_merges`, `TRUNCATE registry.titleholder_merges`]) {
      await expect(owner(() => db.query(sql)), sql).rejects.toThrow(/只增不改/);
    }
  });

  it('每位所有權人至多一筆認領與一筆併入（唯一索引）', async () => {
    const [a, b, c] = await asAdminA(async (tx) => [(await createTitleholder(tx)).id, (await createTitleholder(tx, { kind: 'natural_person', name: '李○安' })).id, (await createTitleholder(tx, { kind: 'natural_person', name: '林○玉' })).id]);
    await expect(owner(() => db.query(`INSERT INTO registry.titleholder_claims (titleholder_id, org_id) VALUES ($1, $2)`, [a, orgB]))).rejects.toThrow(/duplicate key|unique/i);
    await owner(() => db.query(`INSERT INTO registry.titleholder_merges (from_id, into_id) VALUES ($1, $2)`, [a, b]));
    await expect(owner(() => db.query(`INSERT INTO registry.titleholder_merges (from_id, into_id) VALUES ($1, $2)`, [a, c]))).rejects.toThrow(/duplicate key|unique/i);
  });

  it('併入不得自己併入自己，也不得形成環', async () => {
    const [a, b, c] = await asAdminA(async (tx) => [(await createTitleholder(tx)).id, (await createTitleholder(tx, { kind: 'natural_person', name: '李○安' })).id, (await createTitleholder(tx, { kind: 'natural_person', name: '林○玉' })).id]);
    await expect(owner(() => db.query(`INSERT INTO registry.titleholder_merges (from_id, into_id) VALUES ($1, $1)`, [a]))).rejects.toThrow(/不得形成環|titleholder_merges_not_self/);
    await owner(() => db.query(`INSERT INTO registry.titleholder_merges (from_id, into_id) VALUES ($1, $2), ($2, $3)`, [a, b, c]));
    await expect(owner(() => db.query(`INSERT INTO registry.titleholder_merges (from_id, into_id) VALUES ($1, $2)`, [c, a]))).rejects.toThrow(/不得形成環/);
  });

  it('直接 SQL 也繞不過：沒有第一版、組織來源沒有認領、版本號跳號都失敗', async () => {
    await expect(owner(() => db.query(`INSERT INTO registry.titleholders (id, source) VALUES ($1, 'transcript')`, [newUlid()]))).rejects.toThrow(/必須有第一版/);
    await expect(
      owner(() =>
        db.query(
          `WITH core AS (INSERT INTO registry.titleholders (id, source) VALUES ($1, 'organization') RETURNING id)
           INSERT INTO registry.titleholder_versions (titleholder_id, version_no, kind, name) SELECT id, 1, 'natural_person', '王○明' FROM core`,
          [newUlid()],
        ),
      ),
    ).rejects.toThrow(/必須同時有認領/);
    const id = await seedTranscriptTitleholder(ownerQuery);
    await expect(owner(() => db.query(`INSERT INTO registry.titleholder_versions (titleholder_id, version_no, kind, name) VALUES ($1, 3, 'natural_person', '王○明')`, [id]))).rejects.toThrow(/連續/);
    await expect(owner(() => db.query(`INSERT INTO registry.titleholder_versions (titleholder_id, version_no, kind, name) VALUES ($1, 1, 'natural_person', '王○明')`, [id]))).rejects.toThrow(/連續|duplicate key/);
  });

  it('表的 CHECK 擋下不合規的值（直接寫入也一樣）', async () => {
    const id = await seedTranscriptTitleholder(ownerQuery);
    const bad: ReadonlyArray<[string, unknown[]]> = [
      ['natural_person', ['A123456789', null, null]],
      ['natural_person', ['王○明', '12345678', null]],
      ['legal_entity', ['甲公司', '1234567', null]],
      ['legal_entity', ['甲公司', null, 'A123456789']],
      ['person', ['王○明', null, null]],
    ];
    for (const [kind, [name, tax, rep]] of bad) {
      await expect(owner(() => db.query(`INSERT INTO registry.titleholder_versions (titleholder_id, version_no, kind, name, tax_id, representative_masked) VALUES ($1, 2, $2, $3, $4, $5)`, [id, kind, name, tax, rep])), `${kind} ${name} ${tax} ${rep}`).rejects.toThrow(/titleholder_versions_values_valid/);
    }
  });
});

// ---------------------------------------------------------------------------
describe('建立與修改（組織來源）', () => {
  it('管理員建立：回 created，同交易寫核心、第一版與認領，認領的組織是 app.org_id', async () => {
    const created = await asAdminA((tx) => createTitleholder(tx, DEFAULT_LEGAL));
    expect(created).toMatchObject({ outcome: 'created', detail: null });
    const [core] = await ownerRows(`SELECT id, source FROM registry.titleholders WHERE id = $1`, [created.id]);
    expect(core.source).toBe('organization');
    const versions = await ownerRows(`SELECT version_no, kind, name, tax_id, representative_masked, modified_by FROM registry.titleholder_versions WHERE titleholder_id = $1`, [created.id]);
    expect(versions).toEqual([{ version_no: 1, kind: 'legal_entity', name: '甲乙建設股份有限公司', tax_id: '12345678', representative_masked: '陳○華', modified_by: adminA.party }]);
    const claims = await ownerRows(`SELECT org_id, claimed_by FROM registry.titleholder_claims WHERE titleholder_id = $1`, [created.id]);
    expect(claims).toEqual([{ org_id: orgA, claimed_by: adminA.party }]);
    expect(await asAdminA((tx) => listTitleholders(tx))).toEqual([
      { titleholder_id: created.id, resolved_id: created.id, source: 'organization', kind: 'legal_entity', name: '甲乙建設股份有限公司', tax_id: '12345678', representative_masked: '陳○華', version_no: 1 },
    ]);
  });

  it('時間是呼叫端注入的 now，組織自己或外人記在同一個交易（#855 丙段）', async () => {
    // 資料庫只收前後 5 分鐘內的時間（#856），所以取一分鐘前
    const at = new Date(Date.now() - 60_000);
    const own = await asAdminA((tx) => createTitleholder(tx, DEFAULT_NATURAL, newUlid(), at));
    const external = await asAdminA((tx) => createTitleholder(tx, { ...DEFAULT_LEGAL, relation: 'external' }, newUlid(), at));
    const rows = await ownerRows(
      `SELECT t.id, t.created_at = $3::timestamptz AS core_at, c.claimed_at = $3::timestamptz AS claim_at, r.relation, r.org_id
         FROM registry.titleholders t JOIN registry.titleholder_claims c ON c.titleholder_id = t.id
         JOIN registry.titleholder_relations r ON r.titleholder_id = t.id
        WHERE t.id IN ($1, $2) ORDER BY r.relation DESC`,
      [own.id, external.id, at.toISOString()],
    );
    expect(rows).toEqual([
      { id: own.id, core_at: true, claim_at: true, relation: 'own', org_id: orgA },
      { id: external.id, core_at: true, claim_at: true, relation: 'external', org_id: orgA },
    ]);
  });

  it('時間與資料庫時間差超過 5 分鐘：被擋下（22023），不寫任何列。網站不能靠它寫過去或未來的認領時間（#856）', async () => {
    for (const at of [new Date(Date.now() - 3_600_000), new Date(Date.now() + 3_600_000)]) {
      await expect(asAdminA((tx) => createTitleholder(tx, DEFAULT_NATURAL, newUlid(), at))).rejects.toMatchObject({ code: '22023' });
    }
    expect(await ownerRows(`SELECT id FROM registry.titleholders`)).toEqual([]);
  });

  it('組織自己或外人以外的值：回 invalid，不寫任何列', async () => {
    const created = await asAdminA((tx) => createTitleholder(tx, { ...DEFAULT_NATURAL, relation: 'friend' as 'own' }));
    expect(created).toMatchObject({ outcome: 'invalid', detail: 'relation_invalid' });
    expect(await asAdminA((tx) => listTitleholders(tx))).toEqual([]);
  });

  it('三種種類都能建立：自然人、法人（統一編號得為空）、其他', async () => {
    await asAdminA(async (tx) => {
      expect((await createTitleholder(tx, DEFAULT_NATURAL)).outcome).toBe('created');
      expect((await createTitleholder(tx, { kind: 'legal_entity', name: '舊列公司' })).outcome).toBe('created');
      expect((await createTitleholder(tx, { kind: 'other', name: '某某祭祀公業', representativeMasked: '張○雄' })).outcome).toBe('created');
    });
    const rows = await asAdminA((tx) => listTitleholders(tx));
    expect(rows.map((r) => r.kind)).toEqual(['natural_person', 'legal_entity', 'other']);
    expect(rows[1].tax_id).toBeNull();
  });

  it('編號已被使用：回 id_taken，不寫任何列', async () => {
    const first = await asAdminA((tx) => createTitleholder(tx));
    const again = await asAdminA((tx) => createTitleholder(tx, { kind: 'natural_person', name: '李○安' }, first.id));
    expect(again).toMatchObject({ outcome: 'id_taken', detail: null });
    expect(await asAdminA((tx) => listTitleholders(tx))).toHaveLength(1);
  });

  it('只有管理員能建立與修改：業務、唯讀、別組織的成員、沒有成員身分的人與營運者被拒（42501），不寫任何列', async () => {
    const id = await asAdminA(async (tx) => (await createTitleholder(tx)).id);
    const callers: ReadonlyArray<[string, <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>]> = [
      ['業務', (fn) => as(orgA, staffA.party, fn)],
      ['唯讀', (fn) => as(orgA, viewerA.party, fn)],
      ['別組織的管理員冒用甲方脈絡', (fn) => asNonMember(orgA, adminB.party, fn)],
      ['沒有成員身分', (fn) => asNonMember(orgA, outsider.party, fn)],
      ['營運者', (fn) => asOperatorIn(orgA, fn)],
    ];
    for (const [label, run] of callers) {
      await expect(run((tx) => createTitleholder(tx)), `${label} 建立`).rejects.toMatchObject({ code: '42501' });
      await expect(run((tx) => updateTitleholder(tx, id, { kind: 'natural_person', name: '改○名' })), `${label} 修改`).rejects.toMatchObject({ code: '42501' });
    }
    expect(await ownerRows(`SELECT 1 FROM registry.titleholders`)).toHaveLength(1);
    expect(await ownerRows(`SELECT 1 FROM registry.titleholder_versions`)).toHaveLength(1);
  });

  it('修改新增一筆版本，目前值是最新版本；值相同回 unchanged 不新增', async () => {
    const id = await asAdminA(async (tx) => (await createTitleholder(tx, { kind: 'natural_person', name: '王○明' })).id);
    expect(await asAdminA((tx) => updateTitleholder(tx, id, { kind: 'natural_person', name: '王○民' }))).toMatchObject({ outcome: 'updated' });
    expect(await asAdminA((tx) => updateTitleholder(tx, id, { kind: 'natural_person', name: '王○民' }))).toMatchObject({ outcome: 'unchanged' });
    expect(await asAdminA((tx) => updateTitleholder(tx, id, { kind: 'legal_entity', name: '王民企業有限公司', taxId: '87654321' }))).toMatchObject({ outcome: 'updated' });
    const versions = await ownerRows(`SELECT version_no, kind, name, modified_by FROM registry.titleholder_versions WHERE titleholder_id = $1 ORDER BY version_no`, [id]);
    expect(versions.map((v) => [v.version_no, v.kind, v.name])).toEqual([
      [1, 'natural_person', '王○明'],
      [2, 'natural_person', '王○民'],
      [3, 'legal_entity', '王民企業有限公司'],
    ]);
    expect(versions.every((v) => v.modified_by === adminA.party)).toBe(true);
    expect(await asAdminA((tx) => getTitleholder(tx, id))).toMatchObject({ name: '王民企業有限公司', tax_id: '87654321', version_no: 3 });
  });

  it('修改不合規的值：回 invalid 與原因碼，不新增版本', async () => {
    const id = await asAdminA(async (tx) => (await createTitleholder(tx)).id);
    const res = await asAdminA((tx) => updateTitleholder(tx, id, { kind: 'natural_person', name: 'A123456789' }));
    expect(res).toMatchObject({ outcome: 'invalid', detail: 'name_invalid' });
    expect(await ownerRows(`SELECT 1 FROM registry.titleholder_versions WHERE titleholder_id = $1`, [id])).toHaveLength(1);
  });

  it('別的組織的、沒有人認領的與不存在的編號，修改的結果逐位元相同（not_found）', async () => {
    const mine = await asAdminA(async (tx) => (await createTitleholder(tx)).id);
    const unclaimed = await seedTranscriptTitleholder(ownerQuery);
    const input = { kind: 'natural_person', name: '改○名' } as const;
    const results = [
      await asAdminB((tx) => updateTitleholder(tx, mine, input)),
      await asAdminB((tx) => updateTitleholder(tx, unclaimed, input)),
      await asAdminB((tx) => updateTitleholder(tx, newUlid(), input)),
    ];
    expect(results).toEqual([
      { outcome: 'not_found', detail: null },
      { outcome: 'not_found', detail: null },
      { outcome: 'not_found', detail: null },
    ]);
    expect(await asAdminA((tx) => getTitleholder(tx, mine))).toMatchObject({ name: '王○明', version_no: 1 });
  });

  it('謄本來源：使用者的入口不能新增版本（source_locked），也呼叫不到新增版本的內部函式', async () => {
    const id = await seedTranscriptTitleholder(ownerQuery, { kind: 'natural_person', name: '謄○本' }, { orgId: orgA });
    expect(await asAdminA((tx) => updateTitleholder(tx, id, { kind: 'natural_person', name: '改○名' }))).toMatchObject({ outcome: 'source_locked' });
    await expect(
      asAdminA((tx) => tx.query(`SELECT registry.append_titleholder_version($1, 'transcript', 'natural_person', '偽○造', NULL, NULL, NULL)`, [id])),
    ).rejects.toThrow(/permission denied/);
    expect(await ownerRows(`SELECT 1 FROM registry.titleholder_versions WHERE titleholder_id = $1`, [id])).toHaveLength(1);
  });

  it('核對函式專用的新增版本入口：謄本來源寫新版本，來源不符與不存在時丟出例外', async () => {
    const id = await seedTranscriptTitleholder(ownerQuery, { kind: 'natural_person', name: '謄○本' }, { orgId: orgA });
    const [{ n }] = await ownerRows(`SELECT registry.append_titleholder_version($1, 'transcript', 'natural_person', '謄○本二', NULL, NULL, NULL) AS n`, [id]);
    expect(n).toBe(2);
    expect(await asAdminA((tx) => getTitleholder(tx, id))).toMatchObject({ name: '謄○本二', version_no: 2, source: 'transcript' });
    const orgSource = await asAdminA(async (tx) => (await createTitleholder(tx)).id);
    await expect(ownerRows(`SELECT registry.append_titleholder_version($1, 'transcript', 'natural_person', '偽○造', NULL, NULL, NULL)`, [orgSource])).rejects.toThrow(/來源與預期不符/);
    await expect(ownerRows(`SELECT registry.append_titleholder_version($1, 'transcript', 'natural_person', '偽○造', NULL, NULL, NULL)`, [newUlid()])).rejects.toThrow(/不存在/);
  });

  it('已併入另一位的所有權人不能再修改（merged）', async () => {
    const [a, b] = await asAdminA(async (tx) => [(await createTitleholder(tx)).id, (await createTitleholder(tx, { kind: 'natural_person', name: '李○安' })).id]);
    await owner(() => db.query(`INSERT INTO registry.titleholder_merges (from_id, into_id) VALUES ($1, $2)`, [a, b]));
    expect(await asAdminA((tx) => updateTitleholder(tx, a, { kind: 'natural_person', name: '改○名' }))).toMatchObject({ outcome: 'merged' });
  });
});

// ---------------------------------------------------------------------------
describe('自然人只存遮罩姓名', () => {
  const NAMES: ReadonlyArray<string> = [
    '王○明',
    'A123456789', // 身分證字號
    'a223456789',
    '王大明 B198765432',
    '電話0912345678', // 6 碼以上連續數字
    '123456',
    '12345', // 5 碼，可收
    '', // 空
    '   ', // 空白
    '王\u0001明', // 控制字元
    '王\n明',
    '長'.repeat(40), // 剛好 40 字
    '長'.repeat(41),
    ' 王○明 ', // 前後空白：函式先去空白
    'A323456789', // 開頭 3：不是身分證樣式
  ];

  it('名稱含證號樣式的自然人被擋下；規則與所有權部的 holder_masked_acceptable 與 TypeScript 檢查逐項相同', async () => {
    for (const name of NAMES) {
      const [{ ok }] = await ownerRows(`SELECT registry.holder_masked_acceptable($1) AS ok`, [name]);
      const outcome = (await asAdminA((tx) => createTitleholder(tx, { kind: 'natural_person', name }))).outcome;
      expect(outcome === 'created', `資料庫：${JSON.stringify(name)}`).toBe(ok);
      expect(ok, `TypeScript：${JSON.stringify(name)}`).toBe(holderMaskedAcceptable(name));
    }
    // 被擋下的原因碼是 name_invalid，而且沒有寫任何列
    const res = await asAdminA((tx) => createTitleholder(tx, { kind: 'natural_person', name: 'A123456789' }));
    expect(res).toMatchObject({ outcome: 'invalid', detail: 'name_invalid' });
    expect(await ownerRows(`SELECT 1 FROM registry.titleholders WHERE id = $1`, [res.id])).toHaveLength(0);
  });

  it('所有權部的遮罩姓名檢查函式：證號樣式與長度上限', async () => {
    const defs = await ownerRows(`SELECT pg_get_functiondef('registry.holder_masked_acceptable(text)'::regprocedure) AS def`);
    expect(defs[0].def).toContain(`[A-Za-z][12][0-9]{8}|[0-9]{6,}`);
    expect(defs[0].def).toContain('char_length(btrim(p_value)) <= 40');
  });

  it('自然人不得有統一編號與代表人；法人的統一編號必須是 8 碼數字', async () => {
    const cases: ReadonlyArray<[Parameters<typeof createTitleholder>[1], string]> = [
      [{ kind: 'natural_person', name: '王○明', taxId: '12345678' }, 'tax_id_not_allowed'],
      [{ kind: 'natural_person', name: '王○明', representativeMasked: '陳○華' }, 'representative_not_allowed'],
      [{ kind: 'legal_entity', name: '甲公司', taxId: '1234567' }, 'tax_id_invalid'],
      [{ kind: 'legal_entity', name: '甲公司', taxId: '123456789' }, 'tax_id_invalid'],
      [{ kind: 'legal_entity', name: '甲公司', taxId: '1234567A' }, 'tax_id_invalid'],
      [{ kind: 'legal_entity', name: '甲公司', representativeMasked: 'A123456789' }, 'representative_invalid'],
      [{ kind: 'legal_entity', name: '' }, 'name_invalid'],
      [{ kind: 'legal_entity', name: '甲'.repeat(101) }, 'name_invalid'],
      [{ kind: 'other', name: '某團體\u0007' }, 'name_invalid'],
      [{ kind: 'trust' as never, name: '某信託' }, 'kind_invalid'],
    ];
    for (const [input, problem] of cases) {
      const res = await asAdminA((tx) => createTitleholder(tx, input));
      expect(res, JSON.stringify(input)).toMatchObject({ outcome: 'invalid', detail: problem });
    }
    expect(await asAdminA((tx) => listTitleholders(tx))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe('讀取與跨組織隔離', () => {
  it('跨組織讀取組織來源的所有權人：別的組織讀不到（兩個組織與平台營運者）', async () => {
    const mine = await asAdminA(async (tx) => (await createTitleholder(tx, DEFAULT_LEGAL)).id);
    const theirs = await asAdminB(async (tx) => (await createTitleholder(tx, { kind: 'natural_person', name: '乙○方' })).id);
    // 乙方：讀不到甲方的，清單只有自己的
    expect(await asAdminB((tx) => getTitleholder(tx, mine))).toBeNull();
    expect((await asAdminB((tx) => listTitleholders(tx))).map((r) => r.titleholder_id)).toEqual([theirs]);
    // 甲方：讀不到乙方的
    expect(await asAdminA((tx) => getTitleholder(tx, theirs))).toBeNull();
    expect((await asAdminA((tx) => listTitleholders(tx))).map((r) => r.titleholder_id)).toEqual([mine]);
    // 讀不到與不存在的結果逐位元相同
    const hidden = await asAdminB((tx) => tx.query('SELECT * FROM registry.get_titleholder($1)', [mine]));
    const missing = await asAdminB((tx) => tx.query('SELECT * FROM registry.get_titleholder($1)', [newUlid()]));
    expect(JSON.stringify(hidden.rows)).toBe(JSON.stringify(missing.rows));
    // 組織成員的各種角色讀得到自己組織的
    for (const p of [adminA, staffA, viewerA]) {
      expect(await as(orgA, p.party, (tx) => getTitleholder(tx, mine)), p.party).toMatchObject({ titleholder_id: mine, name: '甲乙建設股份有限公司' });
    }
    // 平台營運者讀得到：進甲方的脈絡讀清單，進乙方的脈絡也能依編號讀甲方的
    expect((await asOperatorIn(orgA, (tx) => listTitleholders(tx))).map((r) => r.titleholder_id)).toEqual([mine]);
    expect(await asOperatorIn(orgB, (tx) => getTitleholder(tx, mine))).toMatchObject({ titleholder_id: mine });
    expect(await asOperatorIn(PLATFORM_ORG_ID, (tx) => getTitleholder(tx, theirs))).toMatchObject({ titleholder_id: theirs });
    expect(await asOperatorIn(orgB, (tx) => getTitleholder(tx, newUlid()))).toBeNull();
  });

  it('沒有認領的所有權人（謄本來源）：組織成員讀不到，平台營運者讀得到', async () => {
    const id = await seedTranscriptTitleholder(ownerQuery, { kind: 'natural_person', name: '謄○本' });
    expect(await asAdminA((tx) => getTitleholder(tx, id))).toBeNull();
    expect(await asAdminA((tx) => listTitleholders(tx))).toEqual([]);
    expect(await asOperatorIn(orgA, (tx) => getTitleholder(tx, id))).toMatchObject({ titleholder_id: id, source: 'transcript' });
  });

  it('沒有成員身分的人、不是平台成員的營運者脈絡被拒（42501）', async () => {
    const mine = await asAdminA(async (tx) => (await createTitleholder(tx)).id);
    await expect(asNonMember(orgA, outsider.party, (tx) => listTitleholders(tx))).rejects.toMatchObject({ code: '42501' });
    await expect(asNonMember(orgA, outsider.party, (tx) => getTitleholder(tx, mine))).rejects.toMatchObject({ code: '42501' });
    // 甲方管理員的使用者編號冒充營運者：不是平台組織的成員
    await expect(asOperatorIn(orgA, (tx) => getTitleholder(tx, mine), adminA.user)).rejects.toMatchObject({ code: '42501' });
    await expect(asOperatorIn(orgA, (tx) => listTitleholders(tx), adminA.user)).rejects.toMatchObject({ code: '42501' });
  });

  it('讀取時先跟著併入走：回併入鏈終點目前的值，resolved_id 是終點', async () => {
    const [a, b, c] = await asAdminA(async (tx) => [
      (await createTitleholder(tx, { kind: 'natural_person', name: '甲○一' })).id,
      (await createTitleholder(tx, { kind: 'natural_person', name: '乙○二' })).id,
      (await createTitleholder(tx, { kind: 'natural_person', name: '丙○三' })).id,
    ]);
    await owner(() => db.query(`INSERT INTO registry.titleholder_merges (from_id, into_id) VALUES ($1, $2), ($2, $3)`, [a, b, c]));
    await asAdminA((tx) => updateTitleholder(tx, c, { kind: 'natural_person', name: '丙○四' }));
    expect(await asAdminA((tx) => getTitleholder(tx, a))).toMatchObject({ titleholder_id: a, resolved_id: c, name: '丙○四', version_no: 2 });
    expect(await asAdminA((tx) => getTitleholder(tx, b))).toMatchObject({ titleholder_id: b, resolved_id: c, name: '丙○四' });
    const list = await asAdminA((tx) => listTitleholders(tx));
    expect(list.map((r) => [r.titleholder_id === a ? 'a' : r.titleholder_id === b ? 'b' : 'c', r.resolved_id === c, r.name])).toEqual([
      ['a', true, '丙○四'],
      ['b', true, '丙○四'],
      ['c', true, '丙○四'],
    ]);
  });
});

// ---------------------------------------------------------------------------
describe('稽核事件', () => {
  it('建立與修改各寫一筆，寫在動作所屬組織的鏈，payload 只放編號與欄位名稱，不含姓名', async () => {
    const created = await asAdminA((tx) => createTitleholder(tx, DEFAULT_LEGAL));
    await asAdminA((tx) => updateTitleholder(tx, created.id, { ...DEFAULT_LEGAL, name: '甲乙建設有限公司', representativeMasked: '林○香' }));
    await asAdminB((tx) => createTitleholder(tx, DEFAULT_NATURAL));

    const a = await events(orgA, adminA.party);
    expect(a.map((e) => e.action)).toEqual(['titleholder.create', 'titleholder.update']);
    expect(a.every((e) => e.actor_type === 'party' && e.actor_id === adminA.party && e.object_type === 'titleholder' && e.object_id === created.id)).toBe(true);
    expect(a[0].payload).toEqual({ titleholder_id: created.id, fields: ['kind', 'name', 'tax_id', 'representative_masked'], relation: 'own' });
    expect(a[1].payload).toEqual({ titleholder_id: created.id, fields: ['name', 'representative_masked'] });
    // 乙方的鏈只有自己的事件
    const b = await events(orgB, adminB.party);
    expect(b.map((e) => e.action)).toEqual(['titleholder.create']);
    // payload 不含姓名、統一編號與代表人
    const text = JSON.stringify([...a, ...b].map((e) => e.payload));
    for (const secret of ['甲乙建設', '12345678', '陳○華', '林○香', '王○明']) expect(text).not.toContain(secret);
  });

  it('動作已登記，稽核鏈驗證通過；被拒、值不合規與沒有變更時不寫事件', async () => {
    expect(isAuditAction('titleholder.create')).toBe(true);
    expect(isAuditAction('titleholder.update')).toBe(true);
    const created = await asAdminA((tx) => createTitleholder(tx));
    await asAdminA((tx) => updateTitleholder(tx, created.id, { kind: 'natural_person', name: '王○明' })); // unchanged
    await asAdminA((tx) => createTitleholder(tx, { kind: 'natural_person', name: 'A123456789' })); // invalid
    await asAdminB((tx) => updateTitleholder(tx, created.id, { kind: 'natural_person', name: '改○名' })); // not_found
    await expect(as(orgA, staffA.party, (tx) => createTitleholder(tx))).rejects.toMatchObject({ code: '42501' });
    expect((await events(orgA, adminA.party)).map((e) => e.action)).toEqual(['titleholder.create']);
    expect((await events(orgB, adminB.party)).length).toBe(0);
    const report = await asAdminA((tx) => verifyChain(tx));
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
