import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_ORG_ID } from '@/lib/auth/config';
import { brandOverrideCss } from '@/lib/design-system/brand';
import { loadBrandOverrideCss, loadDesignSystem } from '@/lib/design-system/load';
import { defaultBrandOf, loadThemeVars } from '@/lib/design-system/theme-source';
import { actAs, actAsContext, actAsError, actAsParty, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { DELETE, GET, PUT } from './route';

// 設計系統的品牌色（#1132）：route 與頁面載入的權限、格式與對比的檢查、覆寫值有沒有套用到根版型。
// requestContext() 換成 stub；資料庫是 PGlite，連線身分是 app_rw。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
const operatorId = newUlid();
const operatorParty = newUlid();

beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', '營運者')`, [operatorParty]);
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorId, operatorParty]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });
});

const actAsOperator = () => actAsContext({ kind: 'operator', userId: operatorId, partyId: operatorParty, requestId: 'test' });
const put = (body: unknown) => PUT(new Request('http://localhost/api/settings/design-system', { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body) }));
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const DEFAULT = defaultBrandOf(loadThemeVars());
const themeEvents = () => kit.asAudit(async (db) => (await db.query<{ payload: unknown; actor_id: string }>(`SELECT payload, actor_id FROM audit.events WHERE action = 'platform_theme.update' ORDER BY seq`)).rows);

describe('權限：只有平台營運者', () => {
  it('沒登入：讀、存、還原都是 401', async () => {
    actAsError(new Unauthenticated());
    expect((await GET()).status).toBe(401);
    expect((await put({ brand: '#1f6f5c' })).status).toBe(401);
    expect((await DELETE()).status).toBe(401);
  });

  it.each([
    ['組織的管理員', () => actAs(kit.orgA)],
    ['沒有組織的個人', () => actAsParty()],
  ])('%s：讀、存、還原都是 403，值不變，沒有稽核事件', async (_name, become) => {
    become();
    for (const res of [await GET(), await put({ brand: '#1f6f5c' }), await DELETE()]) {
      expect(res.status).toBe(403);
      expect(await json(res)).toEqual({ error: '只有平台營運者能調整設計系統' });
    }
    expect(await loadBrandOverrideCss()).toBe('');
    expect(await themeEvents()).toEqual([]);
  });

  it('頁面的載入函式：不是平台營運者是 forbidden，沒登入丟 Unauthenticated', async () => {
    actAs(kit.orgA);
    expect(await loadDesignSystem()).toEqual({ kind: 'forbidden' });
    actAsParty();
    expect(await loadDesignSystem()).toEqual({ kind: 'forbidden' });
    actAsError(new Unauthenticated());
    await expect(loadDesignSystem()).rejects.toBeInstanceOf(Unauthenticated);
  });

  it('頁面的載入函式：平台營運者拿到主題檔的值與目前的覆寫', async () => {
    actAsOperator();
    const loaded = await loadDesignSystem();
    expect(loaded).toMatchObject({ kind: 'ok', defaultBrand: DEFAULT, override: null, surfaces: { onBrand: '#ffffff' } });
    await put({ brand: '#1f6f5c' });
    expect(await loadDesignSystem()).toMatchObject({ kind: 'ok', defaultBrand: DEFAULT, override: '#1f6f5c' });
  });
});

describe('只看不寫稽核', () => {
  it('營運者開設定頁、讀 GET 不在稽核鏈留下存取事件；存檔才留', async () => {
    actAsOperator();
    const accessEvents = () => kit.asAudit(async (db) => (await db.query(`SELECT count(*)::int AS n FROM audit.events WHERE action = 'operator.access'`)).rows[0]);
    await loadDesignSystem();
    await GET();
    expect(await accessEvents()).toEqual({ n: 0 });
    await put({ brand: '#1f6f5c' });
    expect((await themeEvents()).length).toBe(1);
  });
});

describe('存檔的檢查', () => {
  beforeEach(actAsOperator);

  it.each([
    ['三碼縮寫', { brand: '#fff' }],
    ['色名', { brand: 'red' }],
    ['後面接 CSS', { brand: '#1f6f5c;}body{display:none' }],
    ['後面接結束標籤', { brand: '#1f6f5c</style><script>alert(1)</script>' }],
    ['不是字串', { brand: 123 }],
    ['陣列', { brand: ['#1f6f5c'] }],
    ['沒有欄位', {}],
    ['空值', null],
    ['不是 JSON', '{'],
  ])('非法色碼回 400，不寫入：%s', async (_name, body) => {
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: '色碼必須是 # 加六位十六進位，例如 #5e6ad2', code: 'invalid_color' });
    expect(await loadBrandOverrideCss()).toBe('');
    expect(await themeEvents()).toEqual([]);
  });

  it('對比不合格回 422，訊息寫出實際的對比與門檻，不寫入', async () => {
    const res = await put({ brand: '#6d78d5' });
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({ error: '對比不足，不能儲存。品牌色上的白色文字 3.96:1，至少要 4.5:1。', code: 'low_contrast' });

    const pale = await json(await put({ brand: '#f5d90a' }));
    expect(pale.error).toBe(
      '對比不足，不能儲存。品牌色上的白色文字 1.41:1，至少要 4.5:1。視窗與側欄上的品牌色 1.23:1，至少要 3:1。工作區卡片上的品牌色 1.34:1，至少要 3:1。白底上的品牌色 1.41:1，至少要 3:1。',
    );
    expect(await loadBrandOverrideCss()).toBe('');
    expect(await themeEvents()).toEqual([]);
  });
});

describe('存、套用、還原', () => {
  beforeEach(actAsOperator);

  it('沒有覆寫時根版型什麼都不輸出；GET 回預設值', async () => {
    expect(await loadBrandOverrideCss()).toBe('');
    expect(await json(await GET())).toEqual({ data: { brand: null, defaultBrand: DEFAULT } });
  });

  it('存合格的顏色：大寫與空白先整理；根版型輸出覆寫的 CSS；任何身分的頁面都套用', async () => {
    const res = await put({ brand: '  #1F6F5C ' });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { brand: '#1f6f5c', changed: true } });
    expect(await json(await GET())).toEqual({ data: { brand: '#1f6f5c', defaultBrand: DEFAULT } });

    const css = "html:root:has([data-ds='linear']){--brand:#1f6f5c;--brand-hover:#1b5f4f;--brand-subtle:#e5eeec;--brand-border:#4e8d7e}";
    expect(brandOverrideCss('#1f6f5c')).toBe(css);
    // 根版型讀覆寫值不看身分：沒登入的請求也讀得到
    actAsError(new Unauthenticated());
    expect(await loadBrandOverrideCss()).toBe(css);
    actAs(kit.orgA);
    expect(await loadBrandOverrideCss()).toBe(css);
  });

  it('還原成預設：覆寫消失，根版型不再輸出', async () => {
    await put({ brand: '#1f6f5c' });
    expect(await loadBrandOverrideCss()).not.toBe('');
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { brand: null, changed: true } });
    expect(await loadBrandOverrideCss()).toBe('');
    expect(await json(await GET())).toEqual({ data: { brand: null, defaultBrand: DEFAULT } });
  });

  it('每次變更留一筆稽核事件，行為者是營運者；值沒變時不留', async () => {
    await put({ brand: '#1f6f5c' });
    expect(await json(await put({ brand: '#1f6f5c' }))).toEqual({ data: { brand: '#1f6f5c', changed: false } });
    await DELETE();
    expect(await json(await DELETE())).toEqual({ data: { brand: null, changed: false } });
    expect(await themeEvents()).toEqual([
      { payload: { before: null, after: '#1f6f5c' }, actor_id: operatorId },
      { payload: { before: '#1f6f5c', after: null }, actor_id: operatorId },
    ]);
  });

  it('讀不到設定時根版型退回預設，不丟錯', async () => {
    await kit.asOwner((db) => db.query(`REVOKE SELECT ON control.platform_theme FROM app_rw`));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await loadBrandOverrideCss()).toBe('');
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
