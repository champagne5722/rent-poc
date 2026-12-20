import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_ORG_ID } from '../auth/config';
import { readBrandOverride, writeBrandOverride } from '../design-system/store';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type Tx } from './with-tx';

// migration 0390（#1132）：後台的品牌色（control.platform_theme 與 control.set_platform_brand）。
// 以 app_rw 從外部觀察：誰讀得到、誰寫得進去、格式怎麼擋、稽核事件寫在哪一條鏈。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: ReturnType<typeof createWithTx>;

const operatorId = newUlid();
const outsiderId = newUlid(); // 有帳號，但不是平台組織的成員
const orgA = newUlid();
const partyA = newUlid();

const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);
const asOperator = <T>(fn: (tx: Tx<'operator'>) => Promise<T>, id = operatorId, orgId = PLATFORM_ORG_ID) =>
  withTx({ kind: 'operator', operatorId: id, orgId, ticketId: 'settings:design-system' }, fn);

type Event = { actor_type: string; actor_id: string | null; action: string; object_type: string | null; payload: Record<string, unknown>; chain_id: string };
const themeEvents = () =>
  asRole(db, 'audit_owner', async () => (await db.query<Event>(`SELECT actor_type, actor_id, action, object_type, payload, chain_id FROM audit.events WHERE action = 'platform_theme.update' ORDER BY seq`)).rows);

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await owner(async () => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲方')`, [orgA]);
    for (const [userId, email] of [[operatorId, 'op@example.com'], [outsiderId, 'outsider@example.com']] as const) {
      const party = newUlid();
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試帳號')`, [party, email]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, party]);
    }
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'a@example.com', '甲方成員')`, [partyA]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgA, outsiderId]);
  });
});

describe('讀取', () => {
  it('一開始沒有列：沒有覆寫', async () => {
    expect(await withTx({ kind: 'control' }, readBrandOverride)).toBeNull();
  });

  it('任何脈絡都讀得到同一個值：沒登入（control）、組織成員、營運者', async () => {
    await asOperator((tx) => writeBrandOverride(tx, '#1f6f5c'));
    expect(await withTx({ kind: 'control' }, readBrandOverride)).toBe('#1f6f5c');
    expect(await withTx({ kind: 'org', orgId: orgA, partyId: partyA }, readBrandOverride)).toBe('#1f6f5c');
    expect(await asOperator(readBrandOverride)).toBe('#1f6f5c');
  });
});

describe('寫入只經資料庫函式，而且只有平台營運者', () => {
  it('app_rw 不能直接寫表', async () => {
    await expect(db.query(`INSERT INTO control.platform_theme (brand, updated_by) VALUES ('#000000', $1)`, [operatorId])).rejects.toThrow(/permission denied/);
    await asOperator((tx) => writeBrandOverride(tx, '#1f6f5c'));
    await expect(db.query(`UPDATE control.platform_theme SET brand = '#000000'`)).rejects.toThrow(/permission denied/);
    await expect(db.query(`DELETE FROM control.platform_theme`)).rejects.toThrow(/permission denied/);
  });

  it.each([
    ['沒有脈絡（control）', { kind: 'control' } as const],
    ['組織成員', { kind: 'org', orgId: orgA, partyId: partyA } as const],
    ['沒有組織的個人', { kind: 'party', partyId: partyA } as const],
  ])('%s 呼叫函式被拒（42501），值不變', async (_name, ctx) => {
    await expect(withTx(ctx, (tx) => tx.query(`SELECT * FROM control.set_platform_brand('#000000')`))).rejects.toMatchObject({ code: '42501' });
    await expect(withTx(ctx, (tx) => tx.query(`SELECT * FROM control.set_platform_brand(NULL)`))).rejects.toMatchObject({ code: '42501' });
    expect(await withTx({ kind: 'control' }, readBrandOverride)).toBeNull();
    expect(await themeEvents()).toEqual([]);
  });

  it('不是平台組織成員的帳號冒用營運者脈絡被拒；營運者進到別的組織的脈絡也被拒', async () => {
    await expect(asOperator((tx) => writeBrandOverride(tx, '#000000'), outsiderId)).rejects.toMatchObject({ code: '42501' });
    await expect(asOperator((tx) => writeBrandOverride(tx, '#000000'), operatorId, orgA)).rejects.toMatchObject({ code: '42501' });
    expect(await withTx({ kind: 'control' }, readBrandOverride)).toBeNull();
  });

  it.each(['#FFF', '#1F6F5C', 'red', '#1f6f5c;}', "#1f6f5c'--", '', '#1f6f5', '#1f6f5cc'])('格式不是小寫 #rrggbb 被拒（22023）：%j', async (value) => {
    await expect(asOperator((tx) => tx.query(`SELECT * FROM control.set_platform_brand($1)`, [value]))).rejects.toMatchObject({ code: '22023' });
    expect(await withTx({ kind: 'control' }, readBrandOverride)).toBeNull();
  });

  it('writeBrandOverride 在送到資料庫之前就拒絕不合法的值', async () => {
    await expect(asOperator((tx) => writeBrandOverride(tx, '#FFF' as never))).rejects.toThrow(/#rrggbb/);
  });

  it('表的 CHECK 是最後一道：擁有者也寫不進不合法的值，也寫不進第二列', async () => {
    await expect(owner(() => db.query(`INSERT INTO control.platform_theme (brand, updated_by) VALUES ('red', $1)`, [operatorId]))).rejects.toThrow(/check constraint/);
    await owner(() => db.query(`INSERT INTO control.platform_theme (brand, updated_by) VALUES ('#000000', $1)`, [operatorId]));
    await expect(owner(() => db.query(`INSERT INTO control.platform_theme (id, brand, updated_by) VALUES (false, '#111111', $1)`, [operatorId]))).rejects.toThrow(/check constraint/);
    await expect(owner(() => db.query(`INSERT INTO control.platform_theme (brand, updated_by) VALUES ('#111111', $1)`, [operatorId]))).rejects.toThrow(/duplicate key/);
  });
});

describe('存、改、還原，與稽核事件', () => {
  it('存、再改、還原：每次一筆事件，寫在平台組織的鏈，行為者是營運者，payload 只有變更前後的色碼', async () => {
    expect(await asOperator((tx) => writeBrandOverride(tx, '#1f6f5c'))).toEqual({ changed: true });
    expect(await asOperator((tx) => writeBrandOverride(tx, '#b4261f'))).toEqual({ changed: true });
    expect(await withTx({ kind: 'control' }, readBrandOverride)).toBe('#b4261f');
    expect(await asOperator((tx) => writeBrandOverride(tx, null))).toEqual({ changed: true });
    expect(await withTx({ kind: 'control' }, readBrandOverride)).toBeNull();

    const row = await owner(async () => (await db.query(`SELECT count(*)::int AS n FROM control.platform_theme`)).rows[0]);
    expect(row).toEqual({ n: 0 });
    expect(await themeEvents()).toEqual([
      { actor_type: 'operator', actor_id: operatorId, action: 'platform_theme.update', object_type: 'platform_theme', payload: { before: null, after: '#1f6f5c' }, chain_id: PLATFORM_ORG_ID },
      { actor_type: 'operator', actor_id: operatorId, action: 'platform_theme.update', object_type: 'platform_theme', payload: { before: '#1f6f5c', after: '#b4261f' }, chain_id: PLATFORM_ORG_ID },
      { actor_type: 'operator', actor_id: operatorId, action: 'platform_theme.update', object_type: 'platform_theme', payload: { before: '#b4261f', after: null }, chain_id: PLATFORM_ORG_ID },
    ]);
  });

  it('值沒有變時不寫事件：存同一個值、沒有覆寫時還原', async () => {
    expect(await asOperator((tx) => writeBrandOverride(tx, null))).toEqual({ changed: false });
    await asOperator((tx) => writeBrandOverride(tx, '#1f6f5c'));
    expect(await asOperator((tx) => writeBrandOverride(tx, '#1f6f5c'))).toEqual({ changed: false });
    expect((await themeEvents()).length).toBe(1);
  });

  it('記下是誰改的', async () => {
    await asOperator((tx) => writeBrandOverride(tx, '#1f6f5c'));
    const row = await owner(async () => (await db.query(`SELECT brand, updated_by FROM control.platform_theme`)).rows[0]);
    expect(row).toEqual({ brand: '#1f6f5c', updated_by: operatorId });
  });

  it('交易回滾時值與事件都不留', async () => {
    await expect(
      asOperator(async (tx) => {
        await writeBrandOverride(tx, '#1f6f5c');
        throw new Error('中途失敗');
      }),
    ).rejects.toThrow('中途失敗');
    expect(await withTx({ kind: 'control' }, readBrandOverride)).toBeNull();
    expect(await themeEvents()).toEqual([]);
  });
});
