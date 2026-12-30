import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isAuditAction } from '../audit/actions';
import { verifyChain } from '../audit/verify';
import { PLATFORM_ORG_ID } from '../auth/config';
import { defaultDeclaration, hasDeclaration, recordDeclaration } from '../third-party-declarations/test-kit';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, PAST_MEMBERSHIP_CHECK, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// GitHub #464：第三人資料的聲明紀錄（migration 0120_titleholders_and_org_form）。
// 一律以 app_rw 從外部觀察；看 registry 的列或直接寫資料時才用 asRole 換成 app_owner。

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
const asOperatorIn = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) =>
  withTx({ kind: 'operator', operatorId: operator.user, orgId, ticketId: 'desk:test' }, (tx) => fn(tx as OrgTx));
const events = (orgId: string, partyId: string) =>
  as(orgId, partyId, async (tx) => (await tx.query<Row>(`SELECT seq, actor_type, actor_id, action, object_type, object_id, payload FROM audit.events WHERE action LIKE 'third_party_declaration.%' ORDER BY seq`)).rows);

// ---------------------------------------------------------------------------
describe('表與觸發器', () => {
  it('表在 registry，app_rw 沒有任何直接權限', async () => {
    for (const sql of [
      `SELECT * FROM registry.third_party_declarations`,
      `INSERT INTO registry.third_party_declarations (id, org_id, declared_by, basis, subject_kind, subject_id) VALUES ('${newUlid()}', '${orgA}', '${adminA.party}', 'consent_obtained', 'titleholder', '${newUlid()}')`,
      `DELETE FROM registry.third_party_declarations`,
      `UPDATE registry.third_party_declarations SET basis = basis`,
      `TRUNCATE registry.third_party_declarations`,
    ]) {
      await expect(asAdminA((tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });

  it('更新、刪除、清空都被觸發器擋下（連 app_owner 也一樣）', async () => {
    await asAdminA((tx) => recordDeclaration(tx));
    for (const sql of [
      `UPDATE registry.third_party_declarations SET basis_note = basis_note`,
      `UPDATE registry.third_party_declarations SET org_id = org_id`,
      `DELETE FROM registry.third_party_declarations`,
      `TRUNCATE registry.third_party_declarations`,
    ]) {
      await expect(owner(() => db.query(sql)), sql).rejects.toThrow(/只增不改/);
    }
    expect(await ownerRows(`SELECT 1 FROM registry.third_party_declarations`)).toHaveLength(1);
  });

  it('表的 CHECK 擋下不合規的值（直接寫入也一樣）', async () => {
    const insert = (basis: string, note: string | null, kind = 'titleholder', subjectId = newUlid()) =>
      owner(() =>
        db.query(
          `INSERT INTO registry.third_party_declarations (id, org_id, declared_by, basis, basis_note, subject_kind, subject_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [newUlid(), orgA, adminA.party, basis, note, kind, subjectId],
        ),
      );
    await expect(insert('legal_basis', null), '法定依據沒有說明').rejects.toThrow(/third_party_declarations_note_valid/);
    await expect(insert('legal_basis', '  '), '法定依據的說明是空白').rejects.toThrow(/third_party_declarations_note_valid/);
    await expect(insert('legal_basis', 'x'.repeat(201)), '說明太長').rejects.toThrow(/third_party_declarations_note_valid/);
    await expect(insert('consent_obtained', '多餘的說明'), '同意取得卻有說明').rejects.toThrow(/third_party_declarations_note_valid/);
    await expect(insert('other', null), '依據種類不在列舉內').rejects.toThrow(/violates check constraint/);
    await expect(insert('consent_obtained', null, 'unknown_kind'), '對象種類不在列舉內').rejects.toThrow(/third_party_declarations_subject_kind_valid/);
    await expect(insert('consent_obtained', null, 'titleholder', 'not-a-ulid'), '對象編號不是 ULID').rejects.toThrow(/violates check constraint/);
    await insert('legal_basis', '依法定代理人身分登記');
    await insert('consent_obtained', null);
  });

  it('對象種類是能擴充的列舉：三種現有的值，擴充只改一個函式，表不必改', async () => {
    for (const kind of ['titleholder', 'legal_representation', 'trust_party'] as const) {
      const r = await asAdminA((tx) => recordDeclaration(tx, defaultDeclaration({ subjectKind: kind })));
      expect(r.outcome, kind).toBe('recorded');
    }
    // 模擬 #543 的擴充：以 CREATE OR REPLACE 改列舉函式，表與記錄函式都認得新的值
    await owner(() =>
      db.query(`CREATE OR REPLACE FUNCTION registry.third_party_subject_kind_ok(p_kind text) RETURNS boolean
                LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
                AS $$ SELECT p_kind IS NOT NULL AND p_kind IN ('titleholder', 'legal_representation', 'trust_party', 'signing_request') $$`),
    );
    const extended = await asAdminA((tx) => recordDeclaration(tx, defaultDeclaration({ subjectKind: 'signing_request' as never })));
    expect(extended.outcome).toBe('recorded');
  });
});

// ---------------------------------------------------------------------------
describe('記錄聲明', () => {
  it('管理員記錄：回 recorded，列內是聲明者、組織、依據、對象與台北日期', async () => {
    const input = defaultDeclaration({ subjectKind: 'legal_representation' });
    const r = await asAdminA((tx) => recordDeclaration(tx, input));
    expect(r).toMatchObject({ outcome: 'recorded', detail: null });
    const rows = await ownerRows(`SELECT *, (now() AT TIME ZONE 'Asia/Taipei')::date::text AS today, declared_on::text AS on_text FROM registry.third_party_declarations`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: r.id,
      org_id: orgA,
      declared_by: adminA.party,
      basis: 'consent_obtained',
      basis_note: null,
      subject_kind: 'legal_representation',
      subject_id: input.subjectId,
    });
    expect(rows[0].on_text).toBe(rows[0].today);
  });

  it('業務人員也能記錄；法定依據附說明，說明存在表裡', async () => {
    const input = defaultDeclaration({ basis: 'legal_basis', basisNote: '  依民法第 1086 條，父母為未成年子女的法定代理人  ' });
    const r = await as(orgA, staffA.party, (tx) => recordDeclaration(tx, input));
    expect(r.outcome).toBe('recorded');
    const rows = await ownerRows(`SELECT declared_by, basis, basis_note FROM registry.third_party_declarations`);
    expect(rows).toEqual([{ declared_by: staffA.party, basis: 'legal_basis', basis_note: '依民法第 1086 條，父母為未成年子女的法定代理人' }]);
  });

  it('唯讀成員、別組織的成員冒用、沒有成員身分的人與營運者被拒（42501），不寫任何列', async () => {
    const callers: ReadonlyArray<[string, <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>]> = [
      ['唯讀', (fn) => as(orgA, viewerA.party, fn)],
      ['別組織的管理員冒用甲方脈絡', (fn) => asNonMember(orgA, adminB.party, fn)],
      ['沒有成員身分', (fn) => asNonMember(orgA, outsider.party, fn)],
      ['營運者', (fn) => asOperatorIn(orgA, fn)],
    ];
    for (const [label, run] of callers) {
      await expect(run((tx) => recordDeclaration(tx)), label).rejects.toMatchObject({ code: '42501' });
    }
    expect(await ownerRows(`SELECT 1 FROM registry.third_party_declarations`)).toHaveLength(0);
  });

  it('選法定依據但沒有說明（含只有空白）被拒絕，不寫列；同意取得附說明也被拒絕', async () => {
    const cases: ReadonlyArray<[Partial<Parameters<typeof defaultDeclaration>[0]>, string]> = [
      [{ basis: 'legal_basis', basisNote: null }, 'note_required'],
      [{ basis: 'legal_basis', basisNote: '   ' }, 'note_required'],
      [{ basis: 'consent_obtained', basisNote: '多餘的說明' }, 'note_not_allowed'],
      [{ basis: 'legal_basis', basisNote: 'x'.repeat(201) }, 'note_invalid'],
      [{ basis: 'legal_basis', basisNote: '含控制字元\u0007' }, 'note_invalid'],
      [{ basis: 'other' as never }, 'basis_invalid'],
      [{ subjectKind: 'unknown' as never }, 'subject_kind_invalid'],
      [{ subjectId: 'not-a-ulid' }, 'subject_id_invalid'],
    ];
    for (const [overrides, code] of cases) {
      const r = await asAdminA((tx) => recordDeclaration(tx, defaultDeclaration(overrides)));
      expect(r, code).toMatchObject({ outcome: 'invalid', detail: code });
    }
    expect(await ownerRows(`SELECT 1 FROM registry.third_party_declarations`)).toHaveLength(0);
  });

  it('編號已被使用：回 id_taken，不寫任何列', async () => {
    const first = await asAdminA((tx) => recordDeclaration(tx));
    const again = await asAdminA((tx) => recordDeclaration(tx, defaultDeclaration(), first.id));
    expect(again).toMatchObject({ outcome: 'id_taken', detail: null });
    expect(await ownerRows(`SELECT 1 FROM registry.third_party_declarations`)).toHaveLength(1);
    expect((await events(orgA, adminA.party)).length).toBe(1);
  });

  it('同一個對象可以有多筆聲明（只增，不覆蓋）', async () => {
    const input = defaultDeclaration();
    await asAdminA((tx) => recordDeclaration(tx, input));
    await asAdminA((tx) => recordDeclaration(tx, { ...input, basis: 'legal_basis', basisNote: '法定代理' }));
    expect(await ownerRows(`SELECT 1 FROM registry.third_party_declarations WHERE subject_id = $1`, [input.subjectId])).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
describe('檢查聲明與跨組織隔離', () => {
  it('有聲明回 true，沒有聲明、別的對象種類、別的對象編號回 false', async () => {
    const input = defaultDeclaration({ subjectKind: 'trust_party' });
    await asAdminA((tx) => recordDeclaration(tx, input));
    expect(await asAdminA((tx) => hasDeclaration(tx, 'trust_party', input.subjectId))).toBe(true);
    expect(await asAdminA((tx) => hasDeclaration(tx, 'titleholder', input.subjectId))).toBe(false);
    expect(await asAdminA((tx) => hasDeclaration(tx, 'trust_party', newUlid()))).toBe(false);
    expect(await asAdminA((tx) => hasDeclaration(tx, 'unknown_kind', input.subjectId))).toBe(false);
  });

  it('組織內任一角色的成員都能檢查（含唯讀）', async () => {
    const input = defaultDeclaration();
    await asAdminA((tx) => recordDeclaration(tx, input));
    for (const p of [adminA, staffA, viewerA]) {
      expect(await as(orgA, p.party, (tx) => hasDeclaration(tx, input.subjectKind, input.subjectId))).toBe(true);
    }
  });

  it('跨組織讀不到：乙方查甲方的聲明是 false，與沒有聲明逐位元相同；乙方自己的聲明互不影響', async () => {
    const input = defaultDeclaration();
    await asAdminA((tx) => recordDeclaration(tx, input));
    const seenByB = await asAdminB((tx) => hasDeclaration(tx, input.subjectKind, input.subjectId));
    const never = await asAdminB((tx) => hasDeclaration(tx, input.subjectKind, newUlid()));
    expect(seenByB).toBe(false);
    expect(seenByB).toBe(never);
    // 乙方對同一個對象記自己的聲明，兩邊各看各的
    await asAdminB((tx) => recordDeclaration(tx, input));
    expect(await asAdminB((tx) => hasDeclaration(tx, input.subjectKind, input.subjectId))).toBe(true);
    expect(await ownerRows(`SELECT org_id FROM registry.third_party_declarations ORDER BY org_id`)).toHaveLength(2);
  });

  it('沒有成員身分的人與營運者脈絡被拒（42501）', async () => {
    await expect(asNonMember(orgA, outsider.party, (tx) => hasDeclaration(tx, 'titleholder', newUlid()))).rejects.toMatchObject({ code: '42501' });
    await expect(asNonMember(orgA, adminB.party, (tx) => hasDeclaration(tx, 'titleholder', newUlid()))).rejects.toMatchObject({ code: '42501' });
    await expect(asOperatorIn(orgA, (tx) => hasDeclaration(tx, 'titleholder', newUlid()))).rejects.toMatchObject({ code: '42501' });
  });
});

// ---------------------------------------------------------------------------
describe('稽核事件', () => {
  it('記錄一筆寫一筆事件，寫在動作所屬組織的鏈，payload 只放編號與列舉值，不含說明', async () => {
    const note = '依民法第 1086 條，父母為未成年子女的法定代理人';
    const input = defaultDeclaration({ basis: 'legal_basis', basisNote: note });
    const r = await asAdminA((tx) => recordDeclaration(tx, input));
    await asAdminB((tx) => recordDeclaration(tx));

    const a = await events(orgA, adminA.party);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actor_type: 'party', actor_id: adminA.party, action: 'third_party_declaration.record', object_type: 'third_party_declaration', object_id: r.id });
    expect(a[0].payload).toEqual({ declaration_id: r.id, subject_kind: 'titleholder', subject_id: input.subjectId, basis: 'legal_basis' });
    expect(JSON.stringify(a[0].payload)).not.toContain(note);
    // 乙方的鏈只有自己的事件
    expect((await events(orgB, adminB.party)).length).toBe(1);
  });

  it('動作已登記，稽核鏈驗證通過；被拒與值不合規時不寫事件', async () => {
    expect(isAuditAction('third_party_declaration.record')).toBe(true);
    await asAdminA((tx) => recordDeclaration(tx));
    await as(orgA, staffA.party, (tx) => recordDeclaration(tx));
    await asAdminA((tx) => recordDeclaration(tx, defaultDeclaration({ basis: 'legal_basis', basisNote: null }))); // invalid
    await expect(as(orgA, viewerA.party, (tx) => recordDeclaration(tx))).rejects.toMatchObject({ code: '42501' });
    expect((await events(orgA, adminA.party)).length).toBe(2);
    const report = await asAdminA((tx) => verifyChain(tx));
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('記錄與稽核事件在同一個交易：交易還原時兩者都不留', async () => {
    await expect(
      asAdminA(async (tx) => {
        await recordDeclaration(tx);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await ownerRows(`SELECT 1 FROM registry.third_party_declarations`)).toHaveLength(0);
    expect((await events(orgA, adminA.party)).length).toBe(0);
  });
});
