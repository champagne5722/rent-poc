import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx, WithTx } from '@/lib/pg/with-tx';
import { addCategory, addCustomItem, disableCategory, disableItem, listVocabulary } from '@/lib/properties';
import { createMovable, getMovable, registerMovable, updateMovable } from './repository';

// 動產（#509，規格 #461）的測試本體。PGlite 版是 movables.test.ts，
// 真實 PostgreSQL 版是 movables.pg.test.ts，兩邊共用這一份，所以每個測試都成對。
// 連線身分是 app_rw。每個測試用新的組織，彼此不干擾。

export interface MovablesHarness {
  withTx: WithTx;
  /** 建立兩個全新的組織，回傳 ID。 */
  createOrgs(): Promise<[string, string]>;
  close(): Promise<void>;
}

export function describeMovables(label: string, open: () => Promise<MovablesHarness>): void {
  describe(label, () => {
    let h: MovablesHarness;
    beforeAll(async () => {
      h = await open();
    });
    afterAll(() => h.close());

    const run = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>, partyId?: string) =>
      h.withTx({ kind: 'org', orgId, ...(partyId ? { partyId } : {}) } as const, fn);

    /** 預設種類的 ID（組織第一次用到時補齊）。冷氣在「家電」（實體），網路在「服務」。 */
    const kindIdOf = async (orgId: string, name: string) => {
      const found = (await run(orgId, (tx) => listVocabulary(tx, { includeDisabled: true }))).find((i) => i.name === name);
      if (!found) throw new Error(`找不到種類 ${name}`);
      return found.id;
    };
    const register = async (orgId: string, kindName: string, extra: Record<string, unknown> = {}) => {
      const kindId = await kindIdOf(orgId, kindName);
      const result = await run(orgId, (tx) => registerMovable(tx, { kindId, ...extra }));
      if (!result.ok) throw new Error(`登記失敗：${result.reason}`);
      return result.movable;
    };
    const today = async (orgId: string) =>
      (await run(orgId, (tx) => tx.query<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Asia/Taipei')::date)::text AS d`))).rows[0].d;
    const auditRows = (orgId: string) =>
      run(orgId, async (tx) =>
        (await tx.query<{ action: string; object_id: string; payload: Record<string, unknown> }>(
          `SELECT action, object_id, payload FROM audit.events WHERE action LIKE 'movable.%' ORDER BY seq`,
        )).rows,
      );
    /** 直接下 SQL 改動產，驗證資料庫觸發器。 */
    const sql = (orgId: string, text: string, params: unknown[] = []) => run(orgId, (tx) => tx.query(text, params));
    /** 標成已汰換。被取代的動產必須先是這個狀態，新的才能記下它取代了誰。 */
    const markReplaced = (orgId: string, id: string) => sql(orgId, `UPDATE org.movables SET status = 'retired', retired_reason = 'replaced' WHERE id = $1`, [id]);

    describe('登記', () => {
      it('只填種類即可登記：數量預設 1、使用中、其餘為空，類別由種類決定', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣');
        expect(m).toMatchObject({
          kind_name: '冷氣',
          category_name: '家電',
          category_nature: 'physical',
          name: null,
          quantity: 1,
          condition_note: null,
          acquired_on: null,
          location_note: null,
          status: 'in_use',
          retired_reason: null,
          retired_on: null,
          replaces_id: null,
          split_from_id: null,
        });
        expect(await run(org, (tx) => getMovable(tx, m.id))).toEqual(m);
      });

      it('選填欄位都能存。空白字串視為沒有填，前後空白被去掉', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冰箱', {
          name: '  大同 TR-100  ',
          quantity: 3,
          conditionNote: '門把鬆動',
          acquiredOn: '2024-05-06',
          locationNote: '倉庫',
        });
        expect(m).toMatchObject({ name: '大同 TR-100', quantity: 3, condition_note: '門把鬆動', acquired_on: '2024-05-06', location_note: '倉庫' });
        const blank = await register(org, '冰箱', { name: '   ', conditionNote: '' });
        expect(blank.name).toBeNull();
        expect(blank.condition_note).toBeNull();
      });

      it('數量必須是 1 到 9999 的整數', async () => {
        const [org] = await h.createOrgs();
        const kindId = await kindIdOf(org, '冷氣');
        for (const quantity of [0, -1, 1.5, 10000, Number.NaN]) {
          expect(await run(org, (tx) => registerMovable(tx, { kindId, quantity }))).toEqual({ ok: false, reason: 'invalid_quantity' });
        }
        expect((await register(org, '冷氣', { quantity: 9999 })).quantity).toBe(9999);
        expect((await register(org, '冷氣', { quantity: 1 })).quantity).toBe(1);
      });

      it('取得日期晚於今天被擋，今天與過去的日期通過，格式錯誤被擋', async () => {
        const [org] = await h.createOrgs();
        const kindId = await kindIdOf(org, '冷氣');
        expect(await run(org, (tx) => registerMovable(tx, { kindId, acquiredOn: '2999-01-01' }))).toEqual({ ok: false, reason: 'acquired_in_future' });
        for (const acquiredOn of ['2024-13-01', '2024-02-30', '昨天', '2024/01/01']) {
          expect(await run(org, (tx) => registerMovable(tx, { kindId, acquiredOn }))).toEqual({ ok: false, reason: 'invalid_acquired_on' });
        }
        expect((await register(org, '冷氣', { acquiredOn: await today(org) })).acquired_on).toBe(await today(org));
        expect((await register(org, '冷氣', { acquiredOn: '2020-01-01' })).acquired_on).toBe('2020-01-01');
      });

      it('種類不存在、不是這個組織的、格式錯誤，結果相同：找不到種類', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const kindOfB = await kindIdOf(orgB, '冷氣');
        await kindIdOf(orgA, '冷氣');
        for (const kindId of [kindOfB, newUlid(), 'not-a-ulid']) {
          expect(await run(orgA, (tx) => registerMovable(tx, { kindId }))).toEqual({ ok: false, reason: 'kind_not_found' });
        }
      });

      it('名稱、狀況、位置說明超過 100 字被擋，剛好 100 字通過', async () => {
        const [org] = await h.createOrgs();
        const kindId = await kindIdOf(org, '冷氣');
        const long = '字'.repeat(101);
        expect(await run(org, (tx) => registerMovable(tx, { kindId, name: long }))).toEqual({ ok: false, reason: 'invalid_name' });
        expect(await run(org, (tx) => registerMovable(tx, { kindId, conditionNote: long }))).toEqual({ ok: false, reason: 'invalid_condition_note' });
        expect(await run(org, (tx) => registerMovable(tx, { kindId, locationNote: long }))).toEqual({ ok: false, reason: 'invalid_location_note' });
        const exact = '字'.repeat(100);
        expect(await register(org, '冷氣', { name: exact, conditionNote: exact, locationNote: exact })).toMatchObject({ name: exact });
      });

      it('資料庫自己也擋：直接寫入超過 100 字、數量超出範圍、取得日期晚於今天', async () => {
        const [org] = await h.createOrgs();
        const kindId = await kindIdOf(org, '冷氣');
        const insert = (column: string, value: unknown) =>
          sql(org, `INSERT INTO org.movables (id, org_id, kind_id, ${column}) VALUES ($1, current_setting('app.org_id', true), $2, $3)`, [newUlid(), kindId, value]);
        await expect(insert('name', '字'.repeat(101))).rejects.toThrow();
        await expect(insert('condition_note', '字'.repeat(101))).rejects.toThrow();
        await expect(insert('location_note', '字'.repeat(101))).rejects.toThrow();
        await expect(insert('quantity', 0)).rejects.toThrow();
        await expect(insert('quantity', 10000)).rejects.toThrow();
        await expect(insert('acquired_on', '2999-01-01')).rejects.toThrow(/取得日期不得晚於今天/);
      });

      it('取代的動產與拆分來源由內部建立函式設定，必須是同一組織的動產', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const old = await register(orgA, '冷氣', { quantity: 3 });
        const foreign = await register(orgB, '冷氣');
        const kindId = await kindIdOf(orgA, '冷氣');

        const split = await run(orgA, (tx) => createMovable(tx, { kindId, quantity: 1 }, { splitFromId: old.id }));
        expect(split.ok && split.movable).toMatchObject({ split_from_id: old.id, replaces_id: null });
        await markReplaced(orgA, old.id);
        const replacement = await run(orgA, (tx) => createMovable(tx, { kindId }, { replacesId: old.id }));
        expect(replacement.ok && replacement.movable).toMatchObject({ replaces_id: old.id, split_from_id: null });

        for (const links of [{ replacesId: foreign.id }, { splitFromId: foreign.id }, { replacesId: newUlid() }]) {
          expect(await run(orgA, (tx) => createMovable(tx, { kindId }, links))).toEqual({ ok: false, reason: 'link_not_found' });
        }
        // 資料庫的複合外鍵也擋：直接寫入別的組織的動產編號
        await expect(
          sql(orgA, `INSERT INTO org.movables (id, org_id, kind_id, replaces_id) VALUES ($1, current_setting('app.org_id', true), $2, $3)`, [newUlid(), kindId, foreign.id]),
        ).rejects.toThrow();
      });

      it('取代的動產記下之後、拆分來源建立之後，都無法修改', async () => {
        const [org] = await h.createOrgs();
        const old = await register(org, '冷氣');
        await markReplaced(org, old.id);
        const kindId = await kindIdOf(org, '冷氣');
        const created = await run(org, (tx) => createMovable(tx, { kindId }, { replacesId: old.id }));
        if (!created.ok) throw new Error('建立失敗');
        const other = await register(org, '冷氣');
        await expect(sql(org, 'UPDATE org.movables SET replaces_id = $2 WHERE id = $1', [created.movable.id, other.id])).rejects.toThrow(/不得修改/);
        await expect(sql(org, 'UPDATE org.movables SET replaces_id = NULL WHERE id = $1', [created.movable.id])).rejects.toThrow(/不得修改/);
        await expect(sql(org, 'UPDATE org.movables SET split_from_id = $2 WHERE id = $1', [created.movable.id, other.id])).rejects.toThrow(/不得修改/);
      });
    });

    describe('種類與類別', () => {
      it('動產的種類建立後改種類被擋，修改函式不接受種類', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣');
        const other = await kindIdOf(org, '床');
        await expect(sql(org, 'UPDATE org.movables SET kind_id = $2 WHERE id = $1', [m.id, other])).rejects.toThrow(/種類建立後不得修改/);
        // 修改函式的輸入沒有種類欄位：夾帶 kindId 也不會生效
        const sneaky = { kindId: other, name: '改名' } as Record<string, unknown>;
        const updated = await run(org, (tx) => updateMovable(tx, m.id, sneaky));
        expect(updated.ok && updated.movable).toMatchObject({ kind_id: m.kind_id, name: '改名' });
      });

      it('種類已停用時登記被擋，既有的動產不變而且仍能修改', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣');
        const kindId = await kindIdOf(org, '冷氣');
        expect(await run(org, (tx) => disableItem(tx, kindId))).toBe('disabled');
        expect(await run(org, (tx) => registerMovable(tx, { kindId }))).toEqual({ ok: false, reason: 'kind_disabled' });
        const updated = await run(org, (tx) => updateMovable(tx, m.id, { name: '舊的冷氣' }));
        expect(updated.ok).toBe(true);
        expect((await run(org, (tx) => getMovable(tx, m.id)))?.status).toBe('in_use');
      });

      it('種類所屬的類別已停用時登記被擋，種類自己沒有停用也一樣', async () => {
        const [org] = await h.createOrgs();
        const category = await run(org, async (tx) => {
          const added = await addCategory(tx, { name: '珠寶', nature: 'physical' });
          if (!added.ok) throw new Error('新增類別失敗');
          return added.category;
        });
        const kind = await run(org, async (tx) => {
          const added = await addCustomItem(tx, '項鍊', category.id);
          if (!added.ok) throw new Error('新增種類失敗');
          return added.item;
        });
        expect((await run(org, (tx) => registerMovable(tx, { kindId: kind.id }))).ok).toBe(true);
        expect(await run(org, (tx) => disableCategory(tx, category.id))).toBe('disabled');
        expect(await run(org, (tx) => registerMovable(tx, { kindId: kind.id }))).toEqual({ ok: false, reason: 'category_disabled' });
      });
    });

    describe('性質是服務的類別', () => {
      it('登記時數量存 1，傳入的數量被忽略', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '網路', { quantity: 5 });
        expect(m).toMatchObject({ category_name: '服務', category_nature: 'service', quantity: 1 });
        expect((await register(org, '網路')).quantity).toBe(1);
      });

      it('直接寫入數量大於 1 被觸發器擋下，新增與修改都一樣', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '第四台');
        const kindId = await kindIdOf(org, '第四台');
        await expect(sql(org, 'UPDATE org.movables SET quantity = 2 WHERE id = $1', [m.id])).rejects.toThrow(/數量必須是 1/);
        await expect(
          sql(org, `INSERT INTO org.movables (id, org_id, kind_id, quantity) VALUES ($1, current_setting('app.org_id', true), $2, 2)`, [newUlid(), kindId]),
        ).rejects.toThrow(/數量必須是 1/);
      });

      it('修改函式忽略服務動產的數量，其他欄位照改', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '網路');
        const updated = await run(org, (tx) => updateMovable(tx, m.id, { quantity: 4, name: '中華電信' }));
        expect(updated.ok && updated.movable).toMatchObject({ quantity: 1, name: '中華電信' });
        expect(updated.ok && updated.changed).toEqual(['name']);
      });
    });

    describe('修改', () => {
      it('只改有傳的欄位，null 與空白清掉欄位，回傳被修改的欄位名稱', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣', { name: '舊型號', quantity: 2, conditionNote: '堪用' });
        const updated = await run(org, (tx) => updateMovable(tx, m.id, { quantity: 3, conditionNote: null, locationNote: '客廳' }));
        expect(updated.ok && updated.movable).toMatchObject({ name: '舊型號', quantity: 3, condition_note: null, location_note: '客廳' });
        expect(updated.ok && updated.changed.sort()).toEqual(['condition_note', 'location_note', 'quantity']);
      });

      it('檢查規則與登記相同：長度、數量、取得日期', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣');
        expect(await run(org, (tx) => updateMovable(tx, m.id, { name: '字'.repeat(101) }))).toEqual({ ok: false, reason: 'invalid_name' });
        expect(await run(org, (tx) => updateMovable(tx, m.id, { quantity: 0 }))).toEqual({ ok: false, reason: 'invalid_quantity' });
        expect(await run(org, (tx) => updateMovable(tx, m.id, { acquiredOn: '2999-01-01' }))).toEqual({ ok: false, reason: 'acquired_in_future' });
      });

      it('別的組織的與不存在的動產回找不到', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const m = await register(orgA, '冷氣');
        expect(await run(orgB, (tx) => updateMovable(tx, m.id, { name: '偷改' }))).toEqual({ ok: false, reason: 'not_found' });
        expect(await run(orgA, (tx) => updateMovable(tx, newUlid(), { name: 'x' }))).toEqual({ ok: false, reason: 'not_found' });
        expect(await run(orgB, (tx) => getMovable(tx, m.id))).toBeNull();
        expect((await run(orgA, (tx) => getMovable(tx, m.id)))?.name).toBeNull();
      });

      it('修改者與修改時間由資料庫記錄，寫入端指定的值被蓋掉', async () => {
        const [org] = await h.createOrgs();
        const creator = newUlid();
        const editor = newUlid();
        const kindId = await kindIdOf(org, '冷氣');
        const created = await run(org, (tx) => registerMovable(tx, { kindId }), creator);
        if (!created.ok) throw new Error('登記失敗');
        expect(created.movable).toMatchObject({ created_by_party_id: creator, updated_by_party_id: creator });
        const updated = await run(org, (tx) => updateMovable(tx, created.movable.id, { name: '改' }), editor);
        expect(updated.ok && updated.movable).toMatchObject({ created_by_party_id: creator, updated_by_party_id: editor });
        await expect(
          run(org, (tx) => tx.query('UPDATE org.movables SET created_by_party_id = $2 WHERE id = $1', [created.movable.id, newUlid()]), editor),
        ).rejects.toThrow(/不得修改/);
        await run(org, (tx) => tx.query('UPDATE org.movables SET name = $2, updated_by_party_id = $3 WHERE id = $1', [created.movable.id, '直接改', creator]), editor);
        expect(await run(org, (tx) => getMovable(tx, created.movable.id))).toMatchObject({ name: '直接改', created_by_party_id: creator, updated_by_party_id: editor });
      });
    });

    describe('使用狀態', () => {
      it('使用中能改成不再使用：必須有原因，日期預設今天，也能指定日期', async () => {
        const [org] = await h.createOrgs();
        const a = await register(org, '冷氣');
        const b = await register(org, '冷氣');
        await expect(sql(org, `UPDATE org.movables SET status = 'retired' WHERE id = $1`, [a.id])).rejects.toThrow();
        await expect(sql(org, `UPDATE org.movables SET status = 'retired', retired_reason = '壞掉' WHERE id = $1`, [a.id])).rejects.toThrow();
        await sql(org, `UPDATE org.movables SET status = 'retired', retired_reason = 'scrapped' WHERE id = $1`, [a.id]);
        expect(await run(org, (tx) => getMovable(tx, a.id))).toMatchObject({ status: 'retired', retired_reason: 'scrapped', retired_on: await today(org) });
        await sql(org, `UPDATE org.movables SET status = 'retired', retired_reason = 'removed_out', retired_on = '2026-01-02' WHERE id = $1`, [b.id]);
        expect((await run(org, (tx) => getMovable(tx, b.id)))?.retired_on).toBe('2026-01-02');
      });

      it('原因只有四個，沒有原因或日期卻是使用中的組合被擋', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣');
        for (const reason of ['replaced', 'scrapped', 'removed_out', 'entry_error']) {
          const each = await register(org, '冷氣');
          await sql(org, `UPDATE org.movables SET status = 'retired', retired_reason = $2 WHERE id = $1`, [each.id, reason]);
        }
        await expect(sql(org, `UPDATE org.movables SET status = 'retired', retired_reason = 'lost' WHERE id = $1`, [m.id])).rejects.toThrow();
        await expect(sql(org, `UPDATE org.movables SET retired_reason = 'scrapped' WHERE id = $1`, [m.id])).rejects.toThrow();
        await expect(sql(org, `UPDATE org.movables SET retired_on = '2026-01-02' WHERE id = $1`, [m.id])).rejects.toThrow();
      });

      it('反向（不再使用改回使用中）被擋，不再使用的動產整筆唯讀', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣', { quantity: 2 });
        await sql(org, `UPDATE org.movables SET status = 'retired', retired_reason = 'replaced' WHERE id = $1`, [m.id]);
        await expect(
          sql(org, `UPDATE org.movables SET status = 'in_use', retired_reason = NULL, retired_on = NULL WHERE id = $1`, [m.id]),
        ).rejects.toThrow(/整筆唯讀/);
        await expect(sql(org, 'UPDATE org.movables SET quantity = 3 WHERE id = $1', [m.id])).rejects.toThrow(/整筆唯讀/);
        await expect(sql(org, `UPDATE org.movables SET name = '改' WHERE id = $1`, [m.id])).rejects.toThrow(/整筆唯讀/);
        await expect(sql(org, `UPDATE org.movables SET retired_reason = 'scrapped' WHERE id = $1`, [m.id])).rejects.toThrow(/整筆唯讀/);
        expect(await run(org, (tx) => updateMovable(tx, m.id, { quantity: 3 }))).toEqual({ ok: false, reason: 'retired' });
      });

      it('直接新增一筆不再使用的動產被擋', async () => {
        const [org] = await h.createOrgs();
        const kindId = await kindIdOf(org, '冷氣');
        await expect(
          sql(
            org,
            `INSERT INTO org.movables (id, org_id, kind_id, status, retired_reason, retired_on)
             VALUES ($1, current_setting('app.org_id', true), $2, 'retired', 'scrapped', now()::date)`,
            [newUlid(), kindId],
          ),
        ).rejects.toThrow(/必須是使用中/);
      });

      it('只有使用中的動產能改數量', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣', { quantity: 2 });
        expect((await run(org, (tx) => updateMovable(tx, m.id, { quantity: 5 }))).ok).toBe(true);
        await sql(org, `UPDATE org.movables SET status = 'retired', retired_reason = 'removed_out' WHERE id = $1`, [m.id]);
        expect(await run(org, (tx) => updateMovable(tx, m.id, { quantity: 6 }))).toEqual({ ok: false, reason: 'retired' });
        expect((await run(org, (tx) => getMovable(tx, m.id)))?.quantity).toBe(5);
      });
    });

    describe('不得刪除', () => {
      it('刪除與清空都被擋，登錯的標成不再使用', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣');
        await expect(sql(org, 'DELETE FROM org.movables WHERE id = $1', [m.id])).rejects.toThrow(/不得刪除/);
        await expect(sql(org, 'DELETE FROM org.movables')).rejects.toThrow(/不得刪除/);
        await expect(sql(org, 'TRUNCATE org.movables')).rejects.toThrow();
        // 不再使用的也一樣刪不掉
        await sql(org, `UPDATE org.movables SET status = 'retired', retired_reason = 'entry_error' WHERE id = $1`, [m.id]);
        await expect(sql(org, 'DELETE FROM org.movables WHERE id = $1', [m.id])).rejects.toThrow(/不得刪除/);
        expect(await run(org, (tx) => getMovable(tx, m.id))).not.toBeNull();
      });
    });

    describe('稽核', () => {
      it('登記與修改各寫一筆事件，payload 只放編號、列舉值與欄位名稱，不放名稱與自由文字', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣', { name: '機密型號 ABC', conditionNote: '機密狀況', locationNote: '機密位置' });
        await run(org, (tx) => updateMovable(tx, m.id, { name: '機密新型號', conditionNote: null }));
        const events = await auditRows(org);
        expect(events).toEqual([
          { action: 'movable.create', object_id: m.id, payload: { kind_id: m.kind_id } },
          { action: 'movable.update', object_id: m.id, payload: { fields: ['name', 'condition_note'] } },
        ]);
        expect(JSON.stringify(events)).not.toMatch(/機密/);
      });

      it('帶取代的動產與拆分來源時，事件的 payload 放它們的編號', async () => {
        const [org] = await h.createOrgs();
        const old = await register(org, '冷氣', { quantity: 2 });
        await markReplaced(org, old.id);
        const created = await run(org, (tx) => createMovable(tx, { kindId: old.kind_id }, { replacesId: old.id, splitFromId: old.id }));
        if (!created.ok) throw new Error('建立失敗');
        const events = await auditRows(org);
        expect(events.at(-1)).toEqual({
          action: 'movable.create',
          object_id: created.movable.id,
          payload: { kind_id: old.kind_id, replaces_id: old.id, split_from_id: old.id },
        });
      });

      it('沒有任何欄位改變，或被擋下的登記與修改，不寫事件', async () => {
        const [org] = await h.createOrgs();
        const m = await register(org, '冷氣', { name: '同名' });
        const kindId = await kindIdOf(org, '冷氣');
        await run(org, (tx) => updateMovable(tx, m.id, { name: '同名' }));
        await run(org, (tx) => registerMovable(tx, { kindId, quantity: 0 }));
        await run(org, (tx) => updateMovable(tx, m.id, { quantity: 0 }));
        expect((await auditRows(org)).map((e) => e.action)).toEqual(['movable.create']);
      });
    });

    describe('隔離', () => {
      it('別的組織讀不到、改不到、刪不到', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const m = await register(orgA, '冷氣');
        expect((await sql(orgB, 'SELECT id FROM org.movables WHERE id = $1', [m.id])).rows).toEqual([]);
        expect((await sql(orgB, 'UPDATE org.movables SET quantity = 9 WHERE id = $1 RETURNING id', [m.id])).rows).toEqual([]);
        expect((await sql(orgB, 'DELETE FROM org.movables WHERE id = $1 RETURNING id', [m.id])).rows).toEqual([]);
        expect((await run(orgA, (tx) => getMovable(tx, m.id)))?.quantity).toBe(1);
      });

      it('沒有組織脈絡（承租人的 party 脈絡、control 脈絡）讀不到', async () => {
        const [org] = await h.createOrgs();
        await register(org, '冷氣');
        const count = (ctx: Parameters<WithTx>[0]) => h.withTx(ctx, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.movables'));
        expect((await count({ kind: 'party', partyId: newUlid() })).rows).toEqual([{ n: 0 }]);
        expect((await count({ kind: 'control' })).rows).toEqual([{ n: 0 }]);
      });

      it('RLS 政策與既有的組織表（設備詞彙庫）一致，所以營運者脈絡的行為也一致', async () => {
        const [org] = await h.createOrgs();
        const policies = (table: string) =>
          sql(org, `SELECT cmd, roles::text AS roles, qual, with_check FROM pg_policies WHERE schemaname = 'org' AND tablename = $1`, [table]);
        const normalize = (rows: Record<string, unknown>[]) => JSON.stringify(rows).replace(/movables|equipment_vocabulary/g, 'T');
        expect(normalize((await policies('movables')).rows)).toBe(normalize((await policies('equipment_vocabulary')).rows));
        const flags = (table: string) =>
          sql(org, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ('org.' || $1)::regclass`, [table]);
        expect((await flags('movables')).rows).toEqual((await flags('equipment_vocabulary')).rows);
      });
    });
  });
}
