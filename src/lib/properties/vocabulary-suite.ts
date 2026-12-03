import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx, WithTx } from '@/lib/pg/with-tx';
import { EQUIPMENT_OPTIONS } from '@/lib/types';
import {
  addCategory,
  addCustomItem,
  disableCategory,
  disableItem,
  ensureNames,
  listCategories,
  listVocabulary,
} from './vocabulary';

// 動產類別與種類（#508，規格 #461）的測試本體。PGlite 版是 vocabulary.test.ts，
// 真實 PostgreSQL 版是 vocabulary.pg.test.ts，兩邊共用這一份，所以每個測試都成對。
// 連線身分是 app_rw。每個測試用新的組織，彼此不干擾。

export interface VocabularyHarness {
  withTx: WithTx;
  /** 建立兩個全新的組織，回傳 ID。 */
  createOrgs(): Promise<[string, string]>;
  close(): Promise<void>;
}

const DEFAULT_PLACEMENT: Record<string, string> = {
  冷氣: '家電',
  洗衣機: '家電',
  冰箱: '家電',
  熱水器: '家電',
  瓦斯爐: '家電',
  床: '家具',
  衣櫃: '家具',
  書桌: '家具',
  網路: '服務',
  第四台: '服務',
};
const DEFAULT_CATEGORIES = ['家電', '家具', '車輛', '藝術品與收藏', '其他', '服務'];

export function describeVocabulary(label: string, open: () => Promise<VocabularyHarness>): void {
  describe(label, () => {
    let h: VocabularyHarness;
    beforeAll(async () => {
      h = await open();
    });
    afterAll(() => h.close());

    const run = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => h.withTx({ kind: 'org', orgId } as const, fn);

    const categoryByName = async (orgId: string, name: string) => {
      const found = (await run(orgId, (tx) => listCategories(tx, { includeDisabled: true }))).find((c) => c.name === name);
      if (!found) throw new Error(`找不到類別 ${name}`);
      return found;
    };
    const auditActions = (orgId: string) =>
      run(orgId, async (tx) =>
        (await tx.query<{ action: string; payload: Record<string, unknown> }>(
          `SELECT action, payload FROM audit.events WHERE action LIKE 'movable_%' ORDER BY seq`,
        )).rows,
      );

    it('平台預設六個類別與 10 個預設種類的歸屬正確，重複補齊不產生重複列', async () => {
      const [org] = await h.createOrgs();
      const first = await run(org, (tx) => listVocabulary(tx));
      await run(org, (tx) => listVocabulary(tx));
      const categories = await run(org, (tx) => listCategories(tx));
      expect(categories.map((c) => [c.name, c.nature, c.is_custom])).toEqual([
        ['家電', 'physical', false],
        ['家具', 'physical', false],
        ['車輛', 'physical', false],
        ['藝術品與收藏', 'physical', false],
        ['其他', 'physical', false],
        ['服務', 'service', false],
      ]);
      expect(categories.map((c) => c.name)).toEqual(DEFAULT_CATEGORIES);
      const items = await run(org, (tx) => listVocabulary(tx));
      expect(items.map((i) => i.name)).toEqual([...EQUIPMENT_OPTIONS]);
      expect(items).toEqual(first);
      expect(Object.fromEntries(items.map((i) => [i.name, i.category_name]))).toEqual(DEFAULT_PLACEMENT);
      expect(items.every((i) => !i.is_custom && !i.is_disabled)).toBe(true);
      expect(items.find((i) => i.name === '網路')?.category_nature).toBe('service');
      expect(items.find((i) => i.name === '冷氣')?.category_nature).toBe('physical');
    });

    it('重複補齊不會把已停用的預設類別或種類改回啟用，也不改名稱與性質', async () => {
      const [org] = await h.createOrgs();
      await run(org, (tx) => listVocabulary(tx));
      const appliance = await categoryByName(org, '家電');
      const service = await categoryByName(org, '服務');
      const items = await run(org, (tx) => listVocabulary(tx, { includeDisabled: true }));
      const fridge = items.find((i) => i.name === '冰箱')!;
      await run(org, (tx) => disableCategory(tx, service.id));
      await run(org, (tx) => disableItem(tx, fridge.id));
      // 再補齊一次（ensureNames 也會先補預設）
      await run(org, (tx) => ensureNames(tx, ['掃地機器人']));
      await run(org, (tx) => listVocabulary(tx));
      const after = await run(org, (tx) => listCategories(tx, { includeDisabled: true }));
      expect(after.find((c) => c.id === service.id)).toMatchObject({ name: '服務', nature: 'service', is_disabled: true });
      expect(after.find((c) => c.id === appliance.id)).toMatchObject({ name: '家電', nature: 'physical', is_disabled: false });
      expect(after).toHaveLength(6);
      const afterItems = await run(org, (tx) => listVocabulary(tx, { includeDisabled: true }));
      expect(afterItems.find((i) => i.id === fridge.id)).toMatchObject({ name: '冰箱', is_disabled: true });
    });

    it('類別名稱在同一組織內重複被擋下，自訂類別與平台預設同名也被擋下', async () => {
      const [org] = await h.createOrgs();
      // 第一個動作就是新增：預設必須先補齊，才會與預設同名撞到
      expect(await run(org, (tx) => addCategory(tx, { name: '家電', nature: 'physical' }))).toEqual({ ok: false, reason: 'duplicate' });
      expect((await run(org, (tx) => addCategory(tx, { name: '珠寶', nature: 'physical' }))).ok).toBe(true);
      expect(await run(org, (tx) => addCategory(tx, { name: '珠寶', nature: 'service' }))).toEqual({ ok: false, reason: 'duplicate' });
      expect(await run(org, (tx) => addCategory(tx, { name: '  ', nature: 'physical' }))).toEqual({ ok: false, reason: 'empty_name' });
    });

    it('組織能新增自己的類別，必須選性質，新增後改性質被觸發器擋下', async () => {
      const [org] = await h.createOrgs();
      const added = await run(org, (tx) => addCategory(tx, { name: '  珠寶  ', nature: 'physical' }));
      if (!added.ok) throw new Error('應成功');
      expect(added.category).toMatchObject({ name: '珠寶', nature: 'physical', is_custom: true, is_disabled: false });
      expect(await run(org, (tx) => addCategory(tx, { name: '酒', nature: 'bad' as never }))).toEqual({ ok: false, reason: 'invalid_nature' });
      await expect(
        run(org, (tx) => tx.query(`UPDATE org.movable_categories SET nature = 'service' WHERE id = $1`, [added.category.id])),
      ).rejects.toThrow(/性質建立後不得修改/);
      // 預設類別同樣不能改
      const home = await categoryByName(org, '家電');
      await expect(
        run(org, (tx) => tx.query(`UPDATE org.movable_categories SET nature = 'service' WHERE id = $1`, [home.id])),
      ).rejects.toThrow(/性質建立後不得修改/);
      // 其他欄位（停用）仍可改
      await expect(run(org, (tx) => tx.query(`UPDATE org.movable_categories SET is_disabled = true WHERE id = $1`, [home.id]))).resolves.toBeDefined();
    });

    it('每個種類必須屬於一個類別，能放在預設類別或自己新增的類別底下，沒選類別被擋下', async () => {
      const [org] = await h.createOrgs();
      await run(org, (tx) => listVocabulary(tx));
      const car = await categoryByName(org, '車輛');
      const jewelry = await run(org, (tx) => addCategory(tx, { name: '珠寶', nature: 'physical' }));
      if (!jewelry.ok) throw new Error('應成功');
      const inCar = await run(org, (tx) => addCustomItem(tx, '轎車', car.id));
      const inJewelry = await run(org, (tx) => addCustomItem(tx, '戒指', jewelry.category.id));
      expect(inCar).toMatchObject({ ok: true, item: { name: '轎車', is_custom: true, category_id: car.id, category_name: '車輛', is_disabled: false } });
      expect(inJewelry).toMatchObject({ ok: true, item: { category_name: '珠寶', category_nature: 'physical' } });
      // 沒選類別：函式拒絕，資料庫也拒絕
      expect(await run(org, (tx) => addCustomItem(tx, '摩托車', ''))).toEqual({ ok: false, reason: 'category_not_found' });
      await expect(
        run(org, (tx) =>
          tx.query(`INSERT INTO org.equipment_vocabulary (id, org_id, name, is_custom) VALUES ($1, current_setting('app.org_id', true), '無類別', true)`, [newUlid()]),
        ),
      ).rejects.toThrow(/category_id|null/i);
      // 與既有種類（含預設）同名被擋下
      expect(await run(org, (tx) => addCustomItem(tx, '冷氣', car.id))).toEqual({ ok: false, reason: 'duplicate' });
      expect(await run(org, (tx) => addCustomItem(tx, '  ', car.id))).toEqual({ ok: false, reason: 'empty_name' });
    });

    it('種類所屬的類別建立後不得改，類別必須屬於同一組織', async () => {
      const [orgA, orgB] = await h.createOrgs();
      await run(orgA, (tx) => listVocabulary(tx));
      await run(orgB, (tx) => listVocabulary(tx));
      const carA = await categoryByName(orgA, '車輛');
      const carB = await categoryByName(orgB, '車輛');
      const fridge = (await run(orgA, (tx) => listVocabulary(tx))).find((i) => i.name === '冰箱')!;
      await expect(
        run(orgA, (tx) => tx.query(`UPDATE org.equipment_vocabulary SET category_id = $1 WHERE id = $2`, [carA.id, fridge.id])),
      ).rejects.toThrow(/類別建立後不得修改/);
      // 別的組織的類別：函式回找不到，直接寫入被複合外鍵擋下
      expect(await run(orgA, (tx) => addCustomItem(tx, '轎車', carB.id))).toEqual({ ok: false, reason: 'category_not_found' });
      await expect(
        run(orgA, (tx) =>
          tx.query(`INSERT INTO org.equipment_vocabulary (id, org_id, name, is_custom, category_id) VALUES ($1, current_setting('app.org_id', true), '轎車', true, $2)`, [
            newUlid(),
            carB.id,
          ]),
        ),
      ).rejects.toThrow(/foreign key|外鍵/i);
    });

    it('類別與種類無法永久刪除，只能停用', async () => {
      const [org] = await h.createOrgs();
      const items = await run(org, (tx) => listVocabulary(tx));
      const home = await categoryByName(org, '家電');
      await expect(run(org, (tx) => tx.query('DELETE FROM org.movable_categories WHERE id = $1', [home.id]))).rejects.toThrow(/只能停用/);
      await expect(run(org, (tx) => tx.query('DELETE FROM org.equipment_vocabulary WHERE id = $1', [items[0].id]))).rejects.toThrow(/只能停用/);
      await expect(run(org, (tx) => tx.query('TRUNCATE org.movable_categories'))).rejects.toThrow();
      await expect(run(org, (tx) => tx.query('TRUNCATE org.equipment_vocabulary'))).rejects.toThrow();
      expect(await run(org, (tx) => listCategories(tx, { includeDisabled: true }))).toHaveLength(6);
      expect(await run(org, (tx) => listVocabulary(tx, { includeDisabled: true }))).toHaveLength(10);
    });

    it('停用類別：新登記的選項不出現該類別與它底下的種類，種類自己的停用欄位沒被改', async () => {
      const [org] = await h.createOrgs();
      const items = await run(org, (tx) => listVocabulary(tx));
      const home = await categoryByName(org, '家電');
      expect(await run(org, (tx) => disableCategory(tx, home.id))).toBe('disabled');
      expect(await run(org, (tx) => disableCategory(tx, home.id))).toBe('already_disabled');
      expect((await run(org, (tx) => listCategories(tx))).map((c) => c.name)).not.toContain('家電');
      const visible = await run(org, (tx) => listVocabulary(tx));
      expect(visible.map((i) => i.name)).toEqual(['床', '衣櫃', '書桌', '網路', '第四台']);
      const all = await run(org, (tx) => listVocabulary(tx, { includeDisabled: true }));
      expect(all).toHaveLength(items.length);
      const fridge = all.find((i) => i.name === '冰箱')!;
      expect(fridge.is_disabled).toBe(false);
      // 停用的類別底下不能再新增種類
      expect(await run(org, (tx) => addCustomItem(tx, '烘衣機', home.id))).toEqual({ ok: false, reason: 'category_disabled' });
    });

    it('停用種類：新登記的選項不出現，其他種類不受影響，重複停用與找不到各有結果', async () => {
      const [org] = await h.createOrgs();
      const items = await run(org, (tx) => listVocabulary(tx));
      const bed = items.find((i) => i.name === '床')!;
      expect(await run(org, (tx) => disableItem(tx, bed.id))).toBe('disabled');
      expect(await run(org, (tx) => disableItem(tx, bed.id))).toBe('already_disabled');
      expect(await run(org, (tx) => disableItem(tx, newUlid()))).toBe('not_found');
      expect(await run(org, (tx) => disableCategory(tx, newUlid()))).toBe('not_found');
      const visible = await run(org, (tx) => listVocabulary(tx));
      expect(visible.map((i) => i.name)).not.toContain('床');
      expect(visible).toHaveLength(9);
      expect((await run(org, (tx) => listVocabulary(tx, { includeDisabled: true }))).find((i) => i.id === bed.id)?.is_disabled).toBe(true);
    });

    it('跨組織讀不到別人的類別與種類，也停用不到', async () => {
      const [orgA, orgB] = await h.createOrgs();
      const jewelry = await run(orgA, (tx) => addCategory(tx, { name: '珠寶', nature: 'physical' }));
      if (!jewelry.ok) throw new Error('應成功');
      await run(orgA, (tx) => addCustomItem(tx, '戒指', jewelry.category.id));
      const seenCategories = await run(orgB, (tx) => listCategories(tx, { includeDisabled: true }));
      const seenItems = await run(orgB, (tx) => listVocabulary(tx, { includeDisabled: true }));
      expect(seenCategories.map((c) => c.name)).toEqual(DEFAULT_CATEGORIES);
      expect(seenItems.map((i) => i.name)).toEqual([...EQUIPMENT_OPTIONS]);
      // B 停用 A 的類別：與不存在相同
      expect(await run(orgB, (tx) => disableCategory(tx, jewelry.category.id))).toBe('not_found');
      // B 能有同名的類別
      expect((await run(orgB, (tx) => addCategory(tx, { name: '珠寶', nature: 'service' }))).ok).toBe(true);
    });

    it('存物件時補進詞彙庫的新設備歸在預設的「其他」類別', async () => {
      const [org] = await h.createOrgs();
      await run(org, (tx) => ensureNames(tx, ['按摩浴缸', '冷氣']));
      const items = await run(org, (tx) => listVocabulary(tx));
      expect(items.map((i) => i.name)).toEqual([...EQUIPMENT_OPTIONS, '按摩浴缸']);
      expect(items.at(-1)).toMatchObject({ is_custom: true, category_name: '其他', category_nature: 'physical' });
      expect(items.find((i) => i.name === '冷氣')?.is_custom).toBe(false);
    });

    it('類別與種類的新增與停用各寫一筆稽核事件，payload 只放編號、列舉值與欄位名稱', async () => {
      const [org] = await h.createOrgs();
      const jewelry = await run(org, (tx) => addCategory(tx, { name: '珠寶', nature: 'physical' }));
      if (!jewelry.ok) throw new Error('應成功');
      const ring = await run(org, (tx) => addCustomItem(tx, '戒指', jewelry.category.id));
      if (!ring.ok) throw new Error('應成功');
      await run(org, (tx) => disableItem(tx, ring.item.id));
      await run(org, (tx) => disableItem(tx, ring.item.id)); // 已停用，不再寫事件
      await run(org, (tx) => disableCategory(tx, jewelry.category.id));
      expect(await auditActions(org)).toEqual([
        { action: 'movable_category.create', payload: { nature: 'physical' } },
        { action: 'movable_kind.create', payload: { category_id: jewelry.category.id } },
        { action: 'movable_kind.disable', payload: { fields: ['is_disabled'] } },
        { action: 'movable_category.disable', payload: { fields: ['is_disabled'] } },
      ]);
    });
  });
}
