import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyChain } from '@/lib/audit/verify';
import { newUlid } from '@/lib/pg/ulid';
import { defaultDeclaration, recordDeclaration } from '@/lib/third-party-declarations/test-kit';
import { createTitleholder, DEFAULT_LEGAL, seedTranscriptTitleholder } from '@/lib/titleholders/test-kit';
import type { Actor, MovableEnv } from './movable-test-env';
import { getMovable, movableHoldings, movableLineage, replaceMovable, replaceMovableHoldings, retireMovable, type HoldingInput } from './index';

// 動產的持有關係（#511）與拆分、汰換、標記不再使用（#512）的測試本體。
// PGlite 版是 lifecycle.test.ts，真實 PostgreSQL 版是 lifecycle.pg.test.ts。每個測試用新的組織，彼此不干擾。

export function describeMovableLifecycle(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    /** 管理員登記一位組織來源的所有權人，並留下第三人資料的聲明。 */
    async function holder(actor: Actor, name: string, options: { declared?: boolean; relation?: 'own' | 'external' } = {}): Promise<string> {
      return env.as(actor, async (tx) => {
        const created = await createTitleholder(tx, { kind: 'natural_person', name, relation: options.relation });
        if (options.declared !== false) await recordDeclaration(tx, defaultDeclaration({ subjectId: created.id }));
        return created.id;
      });
    }
    const holdingsOf = async (actor: Actor, id: string) => (await env.as(actor, (tx) => movableHoldings(tx, [id]))).get(id) ?? [];
    const briefOf = async (actor: Actor, id: string) =>
      (await holdingsOf(actor, id)).map((h) => ({ name: h.holderName, mode: h.mode, share: h.share ? `${h.share.num}/${h.share.den}` : null, presumed: h.presumed }));
    const setHoldings = (actor: Actor, id: string, holdings: HoldingInput[], now?: Date) => env.as(actor, (tx) => replaceMovableHoldings(tx, id, holdings, { now }));
    const codeOf = (run: Promise<unknown>) => run.then(() => null, (e: { code?: string }) => e.code ?? 'error');
    const read = (actor: Actor, id: string) => env.as(actor, (tx) => getMovable(tx, id));
    const events = (actor: Actor) =>
      env.as(actor, async (tx) =>
        (await tx.query<{ action: string; object_id: string; payload: Record<string, unknown> }>(`SELECT action, object_id, payload FROM audit.events WHERE action LIKE 'movable%' ORDER BY seq`)).rows,
      );

    describe('登記時的預設持有', () => {
      it('一位所有權人：單獨所有', async () => {
        const org = await env.newOrg();
        await holder(org, '王○明');
        const m = await env.register(org, '冷氣');
        expect(await briefOf(org, m.id)).toEqual([{ name: '王○明', mode: 'sole', share: '1/1', presumed: false }]);
      });

      it('多位：分別共有，應有部分推定均等並標記', async () => {
        const org = await env.newOrg();
        for (const name of ['王○明', '李○華', '陳○芳']) await holder(org, name);
        const m = await env.register(org, '冷氣');
        expect(await briefOf(org, m.id)).toEqual([
          { name: '王○明', mode: 'common', share: '1/3', presumed: true },
          { name: '李○華', mode: 'common', share: '1/3', presumed: true },
          { name: '陳○芳', mode: 'common', share: '1/3', presumed: true },
        ]);
      });

      it('沒有所有權人、商號、有人還沒有聲明：歸屬待確認，照常登記', async () => {
        const empty = await env.newOrg();
        expect(await holdingsOf(empty, (await env.register(empty, '冷氣')).id)).toEqual([]);

        const firm = await env.newOrg();
        await env.ownerQuery(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '87654321', '好家商號', 'firm', $2)`, [newUlid(), firm.orgId]);
        await holder(firm, '王○明');
        expect(await holdingsOf(firm, (await env.register(firm, '冷氣')).id)).toEqual([]);

        const undeclared = await env.newOrg();
        await holder(undeclared, '王○明');
        await holder(undeclared, '李○華', { declared: false });
        expect(await holdingsOf(undeclared, (await env.register(undeclared, '冷氣')).id)).toEqual([]);
      });

      it('外人（例如出租設備的公司）不帶入，也不讓組織自己的所有權人變成歸屬待確認（#855 丙段）', async () => {
        const org = await env.newOrg();
        await holder(org, '王○明');
        await env.as(org, async (tx) => {
          const rental = await createTitleholder(tx, { kind: 'legal_entity', name: '好租設備股份有限公司', taxId: '24681357', representativeMasked: '林○德', relation: 'external' });
          await recordDeclaration(tx, defaultDeclaration({ subjectId: rental.id }));
        });
        expect(await briefOf(org, (await env.register(org, '冷氣')).id)).toEqual([{ name: '王○明', mode: 'sole', share: '1/1', presumed: false }]);
      });

      it('只有外人時，動產是歸屬待確認', async () => {
        const org = await env.newOrg();
        await holder(org, '好租設備', { relation: 'external' });
        expect(await holdingsOf(org, (await env.register(org, '冷氣')).id)).toEqual([]);
      });

      it('外人仍能由使用者明確選為持有人', async () => {
        const org = await env.newOrg();
        const rental = await holder(org, '好租設備', { relation: 'external' });
        const m = await env.register(org, '冷氣');
        expect(await setHoldings(org, m.id, [{ titleholderId: rental, mode: 'sole', share: { num: 1, den: 1 } }])).toMatchObject({ ok: true });
        expect(await briefOf(org, m.id)).toEqual([{ name: '好租設備', mode: 'sole', share: '1/1', presumed: false }]);
      });

      it('謄本來源的所有權人不需要聲明，法人回完整名稱', async () => {
        const org = await env.newOrg();
        await env.kit.owner(() => seedTranscriptTitleholder({ query: (sql, params) => env.ownerQuery(sql, params) }, DEFAULT_LEGAL, { orgId: org.orgId }));
        expect(await briefOf(org, (await env.register(org, '冷氣')).id)).toEqual([{ name: '甲乙建設股份有限公司', mode: 'sole', share: '1/1', presumed: false }]);
      });

      it('起日是注入的今天（台北日期）', async () => {
        const org = await env.newOrg();
        await holder(org, '王○明');
        const m = await env.register(org, '冷氣', {}, { now: new Date('2026-03-01T17:00:00Z') });
        expect((await holdingsOf(org, m.id))[0].startedOn).toBe('2026-03-02');
      });
    });

    describe('四種持有方式的規則：應用程式與資料庫都用同一個共用函式', () => {
      let org: Actor;
      let a: string;
      let b: string;
      beforeAll(async () => {
        org = await env.newOrg();
        a = await holder(org, '王○明');
        b = await holder(org, '李○華');
      });
      const common = (titleholderId: string, num: number, den: number): HoldingInput => ({ titleholderId, mode: 'common', share: { num, den } });
      const joint = (titleholderId: string, num: number, den: number, extra: Partial<HoldingInput> = {}): HoldingInput => ({
        titleholderId,
        mode: 'joint',
        potentialShare: { num, den },
        basis: 'partnership',
        ...extra,
      });

      it('合法的組合都存得下', async () => {
        const sets: HoldingInput[][] = [
          [{ titleholderId: a, mode: 'sole', share: { num: 1, den: 1 } }],
          [common(a, 1, 3), common(b, 2, 3)],
          [common(a, 1, 999999), common(b, 999998, 999999)],
          [joint(a, 1, 2), joint(b, 1, 2)],
          [joint(a, 1, 2, { basis: 'other_law_or_custom', basisNote: '祭祀公業的派下員' }), joint(b, 1, 2, { basis: 'other_law_or_custom', basisNote: '祭祀公業的派下員' })],
          [{ titleholderId: a, mode: 'trust' }],
          [{ titleholderId: a, mode: 'trust', share: { num: 1, den: 2 } }, { titleholderId: b, mode: 'trust', share: { num: 1, den: 2 } }],
          [],
        ];
        const m = await env.register(org, '冷氣');
        for (const set of sets) {
          const result = await setHoldings(org, m.id, set);
          expect(result.ok && result.holdings.map((h) => h.mode)).toEqual(set.map((h) => h.mode));
        }
      });

      it.each<[string, (ids: { a: string; b: string }) => HoldingInput[]]>([
        ['sole_rule', ({ a }) => [{ titleholderId: a, mode: 'sole', share: { num: 1, den: 2 } }]],
        ['sole_rule', ({ a, b }) => [{ titleholderId: a, mode: 'sole', share: { num: 1, den: 1 } }, { titleholderId: b, mode: 'sole', share: { num: 1, den: 1 } }]],
        ['common_count', ({ a }) => [common(a, 1, 1)]],
        ['share_total', ({ a, b }) => [common(a, 1, 3), common(b, 1, 3)]],
        ['share_total', ({ a, b }) => [common(a, 2, 3), common(b, 2, 3)]],
        ['share_invalid', ({ a, b }) => [common(a, 1, 1000000), common(b, 999999, 1000000)]],
        ['share_invalid', ({ a, b }) => [common(a, 0, 1), common(b, 1, 1)]],
        ['share_invalid', ({ a, b }) => [{ titleholderId: a, mode: 'common' }, common(b, 1, 1)]],
        ['mixed_mode', ({ a, b }) => [common(a, 1, 2), joint(b, 1, 2)]],
        ['joint_count', ({ a }) => [joint(a, 1, 1)]],
        ['share_total', ({ a, b }) => [joint(a, 1, 2), joint(b, 1, 3)]],
        ['share_not_allowed', ({ a, b }) => [joint(a, 1, 2, { share: { num: 1, den: 2 } }), joint(b, 1, 2)]],
        ['basis_required', ({ a, b }) => [joint(a, 1, 2, { basis: undefined }), joint(b, 1, 2, { basis: undefined })]],
        ['basis_required', ({ a, b }) => [joint(a, 1, 2), joint(b, 1, 2, { basis: 'inheritance' })]],
        ['basis_not_allowed', ({ a }) => [{ titleholderId: a, mode: 'sole', share: { num: 1, den: 1 }, basis: 'inheritance' }]],
        ['potential_invalid', ({ a }) => [{ titleholderId: a, mode: 'sole', share: { num: 1, den: 1 }, potentialShare: { num: 1, den: 1 } }]],
        ['basis_note_invalid', ({ a, b }) => [joint(a, 1, 2, { basis: 'other_law_or_custom' }), joint(b, 1, 2, { basis: 'other_law_or_custom' })]],
        ['share_total', ({ a, b }) => [{ titleholderId: a, mode: 'trust', share: { num: 2, den: 3 } }, { titleholderId: b, mode: 'trust', share: { num: 2, den: 3 } }]],
      ])('違規：%s', async (reason, make) => {
        const m = await env.register(org, '冷氣');
        const before = await holdingsOf(org, m.id);
        expect(await setHoldings(org, m.id, make({ a, b }))).toEqual({ ok: false, reason });
        expect(await holdingsOf(org, m.id)).toEqual(before);
      });

      it('直接寫資料庫也擋得住：交易結束時檢查整個集合，違規就整個還原', async () => {
        const m = await env.register(org, '冷氣');
        const before = await holdingsOf(org, m.id);
        const add = env.as(org, (tx) =>
          tx.query(
            `INSERT INTO org.movable_holdings (id, org_id, movable_id, titleholder_id, mode, share_num, share_den, started_on) VALUES ($1, $2, $3, $4, 'common', 1, 2, '2026-01-01')`,
            [newUlid(), org.orgId, m.id, a],
          ),
        );
        await expect(add).rejects.toThrow(/持有關係不合規則：share_total/);
        expect(await holdingsOf(org, m.id)).toEqual(before);
      });

      it('規則只有一份：動產的觸發器呼叫共用函式；核對謄本的來源得為未載明，使用者申報不得', async () => {
        const { rows } = await env.as(org, (tx) => tx.query<{ uses: boolean }>(`SELECT prosrc LIKE '%registry.holding_set_problem(%' AS uses FROM pg_proc WHERE oid = 'org.movable_holdings_check_set'::regproc`));
        expect(rows).toEqual([{ uses: true }]);
        const set = JSON.stringify([1, 1].map(() => ({ mode: 'joint', potential_num: 1, potential_den: 2, basis: 'unstated' })));
        const problem = async (source: string) =>
          (await env.as(org, (tx) => tx.query<{ p: string | null }>('SELECT registry.holding_set_problem($1, $2::jsonb) AS p', [source, set]))).rows[0].p;
        expect(await problem('transcript')).toBeNull();
        expect(await problem('self_declared')).toBe('basis_required');
      });
    });

    describe('引用所有權人', () => {
      it('別的組織認領的與不存在的所有權人，回應相同；資料庫的錯誤也逐字相同', async () => {
        const [mine, other] = [await env.newOrg(), await env.newOrg()];
        const foreign = await holder(other, '外○人');
        const m = await env.register(mine, '冷氣');
        for (const id of [foreign, newUlid(), 'x']) {
          expect(await setHoldings(mine, m.id, [{ titleholderId: id, mode: 'sole', share: { num: 1, den: 1 } }])).toEqual({ ok: false, reason: 'holder_not_found' });
        }
        const insert = (id: string) =>
          env
            .as(mine, (tx) =>
              tx.query(
                `INSERT INTO org.movable_holdings (id, org_id, movable_id, titleholder_id, mode, share_num, share_den, started_on) VALUES ($1, $2, $3, $4, 'sole', 1, 1, '2026-01-01')`,
                [newUlid(), mine.orgId, m.id, id],
              ),
            )
            .then(() => null, (e: { code?: string; message: string }) => ({ code: e.code, message: e.message }));
        expect(await insert(foreign)).toEqual(await insert(newUlid()));
        expect((await insert(foreign))?.code).toBe('23503');
      });

      it('組織來源的所有權人沒有第三人資料的聲明：被擋下，補了聲明之後可以', async () => {
        const org = await env.newOrg();
        const id = await holder(org, '張○三', { declared: false });
        const m = await env.register(org, '冷氣');
        const sole: HoldingInput[] = [{ titleholderId: id, mode: 'sole', share: { num: 1, den: 1 } }];
        expect(await setHoldings(org, m.id, sole)).toEqual({ ok: false, reason: 'declaration_required' });
        await env.as(org, (tx) => recordDeclaration(tx, defaultDeclaration({ subjectId: id })));
        expect(await setHoldings(org, m.id, sole)).toMatchObject({ ok: true });
      });
    });

    describe('只增不改', () => {
      it('修改持有是結束舊的、新增新的：舊的留著，迄日與起日是同一天；兩張表都不能更新、刪除、清空', async () => {
        const org = await env.newOrg();
        const [a, b] = [await holder(org, '王○明'), await holder(org, '李○華')];
        const m = await env.register(org, '冷氣', {}, { now: new Date('2026-01-10T02:00:00Z') });
        await setHoldings(org, m.id, [{ titleholderId: b, mode: 'sole', share: { num: 1, den: 1 } }], new Date('2026-02-20T02:00:00Z'));
        const { rows } = await env.as(org, (tx) =>
          tx.query(
            `SELECT h.titleholder_id, h.started_on::text AS started_on, e.ended_on::text AS ended_on
               FROM org.movable_holdings h LEFT JOIN org.movable_holding_endings e ON e.holding_id = h.id WHERE h.movable_id = $1 ORDER BY h.id`,
            [m.id],
          ),
        );
        expect(rows).toEqual([
          { titleholder_id: a, started_on: '2026-01-10', ended_on: '2026-02-20' },
          { titleholder_id: b, started_on: '2026-01-10', ended_on: '2026-02-20' },
          { titleholder_id: b, started_on: '2026-02-20', ended_on: null },
        ]);
        for (const table of ['org.movable_holdings', 'org.movable_holding_endings']) {
          for (const sql of [`UPDATE ${table} SET created_at = now()`, `DELETE FROM ${table}`, `TRUNCATE ${table}`]) {
            expect(await codeOf(env.as(org, (tx) => tx.query(sql))), sql).toBe('42501');
            await expect(env.ownerQuery(sql, [], org.orgId), sql).rejects.toThrow();
          }
        }
        expect(await setHoldings(org, m.id, [], new Date('2026-02-19T02:00:00Z'))).toEqual({ ok: false, reason: 'starts_before_current' });
      });

      it('每筆持有關係至多一筆結束紀錄', async () => {
        const org = await env.newOrg();
        await holder(org, '王○明');
        const m = await env.register(org, '冷氣');
        const [{ id }] = await holdingsOf(org, m.id);
        await setHoldings(org, m.id, []);
        const end = env.as(org, (tx) => tx.query(`INSERT INTO org.movable_holding_endings (id, org_id, holding_id, ended_on) VALUES ($1, $2, $3, '2099-01-01')`, [newUlid(), org.orgId, id]));
        expect(await codeOf(end)).toBe('23505');
      });
    });

    it('讀取：只回自己組織的動產。別的組織、營運者脈絡與沒有組織脈絡都是零列', async () => {
      const org = await env.newOrg();
      await holder(org, '王○明');
      const m = await env.register(org, '冷氣');
      expect(await holdingsOf(org, m.id)).toHaveLength(1);
      expect(await holdingsOf(env.stranger, m.id)).toEqual([]);
      const raw = (ctx: Parameters<typeof env.withTx>[0]) => env.withTx(ctx, async (tx) => (await tx.query('SELECT * FROM registry.movable_holding_summary($1::text[])', [[m.id]])).rows);
      expect(await raw({ kind: 'party', partyId: org.partyId })).toEqual([]);
      expect(await raw({ kind: 'control' })).toEqual([]);
    });

    describe('標記不再使用', () => {
      it('整筆報廢：原因與日期記下，持有關係不結束，不得恢復也不得再改持有', async () => {
        const org = await env.newOrg();
        await holder(org, '王○明');
        const m = await env.register(org, '冷氣', { quantity: 2 });
        const result = await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'scrapped' }, { now: new Date('2026-05-05T02:00:00Z') }));
        expect(result).toMatchObject({ ok: true, remaining: null, retired: { id: m.id, quantity: 2, retired_reason: 'scrapped', retired_on: '2026-05-05' } });
        expect(await holdingsOf(org, m.id)).toHaveLength(1);
        expect(await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'scrapped' }))).toEqual({ ok: false, reason: 'retired' });
        expect(await setHoldings(org, m.id, [])).toEqual({ ok: false, reason: 'retired' });
      });

      it('登錄錯誤沒有確認被擋下；報廢與移出不要求確認；汰換不走這個入口', async () => {
        const org = await env.newOrg();
        const m = await env.register(org, '冷氣');
        expect(await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'entry_error' }))).toEqual({ ok: false, reason: 'confirmation_required' });
        expect(await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'replaced' as never }))).toEqual({ ok: false, reason: 'invalid_reason' });
        expect((await read(org, m.id))?.status).toBe('in_use');
        expect(await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'entry_error', confirmed: true }))).toMatchObject({ ok: true });
      });

      it('只處理一部分：拆成兩筆，數量總和不變，內容與持有複製，照片不複製，拆分來源正確', async () => {
        const org = await env.newOrg();
        await holder(org, '王○明');
        const m = await env.register(org, '冷氣', { name: '大金', quantity: 4, conditionNote: '正常', acquiredOn: '2024-01-02', locationNote: '客廳' });
        await env.as(org, (tx) =>
          tx.query(
            `INSERT INTO org.movable_photos (id, org_id, movable_id, object_key, sha256, content_type, byte_size, file_name) VALUES ($1, $2, $3, $4, $5, 'image/jpeg', 10, 'a.jpg')`,
            [newUlid(), org.orgId, m.id, `org/${org.orgId}/movable/${m.id}/1.jpg`, 'a'.repeat(64)],
          ),
        );
        const result = await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'removed_out', quantity: 1 }));
        if (!result.ok) throw new Error(result.reason);
        expect(result.remaining).toMatchObject({ id: m.id, quantity: 3, status: 'in_use' });
        expect(result.retired).toMatchObject({
          quantity: 1,
          status: 'retired',
          split_from_id: m.id,
          replaces_id: null,
          kind_id: m.kind_id,
          name: '大金',
          condition_note: '正常',
          acquired_on: '2024-01-02',
          location_note: '客廳',
        });
        expect(await briefOf(org, result.retired.id)).toEqual(await briefOf(org, m.id));
        const photos = await env.as(org, (tx) => tx.query<{ movable_id: string }>('SELECT movable_id FROM org.movable_photos'));
        expect(photos.rows).toEqual([{ movable_id: m.id }]);
      });

      it('件數等於數量時不拆；大於數量、不是正整數被擋下；服務沒有件數', async () => {
        const org = await env.newOrg();
        const m = await env.register(org, '冷氣', { quantity: 2 });
        for (const [quantity, reason] of [[3, 'quantity_exceeds'], [0, 'invalid_quantity'], [1.5, 'invalid_quantity']] as const) {
          expect(await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'scrapped', quantity }))).toEqual({ ok: false, reason });
        }
        expect(await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'scrapped', quantity: 2 }))).toMatchObject({ ok: true, remaining: null, retired: { id: m.id } });
        const net = await env.register(org, '網路');
        expect(await env.as(org, (tx) => retireMovable(tx, net.id, { reason: 'removed_out', quantity: 5 }))).toMatchObject({ ok: true, remaining: null });
      });

      it('同一個交易中途失敗：數量、拆出的那一筆與稽核全部還原', async () => {
        const org = await env.newOrg();
        const m = await env.register(org, '冷氣', { quantity: 3 });
        const before = await events(org);
        await expect(
          env.as(org, async (tx) => {
            await retireMovable(tx, m.id, { reason: 'scrapped', quantity: 1 });
            throw new Error('中途失敗');
          }),
        ).rejects.toThrow('中途失敗');
        expect(await read(org, m.id)).toMatchObject({ quantity: 3, status: 'in_use' });
        expect((await env.as(org, (tx) => tx.query('SELECT 1 FROM org.movables'))).rows).toHaveLength(1);
        expect(await events(org)).toEqual(before);
      });

      it('別的組織的與不存在的動產，結果相同', async () => {
        const m = await env.register(env.owner, '冷氣');
        for (const id of [m.id, newUlid(), 'x']) {
          expect(await env.as(env.stranger, (tx) => retireMovable(tx, id, { reason: 'scrapped' }))).toEqual({ ok: false, reason: 'not_found' });
          expect(await env.as(env.stranger, (tx) => replaceMovable(tx, id, { replacement: { kind: 'register' } }))).toEqual({ ok: false, reason: 'not_found' });
          expect(await env.as(env.stranger, (tx) => movableLineage(tx, id))).toBeNull();
        }
      });
    });

    describe('汰換', () => {
      it('當場登記新的：沿用種類、位置說明與持有，記下取代了誰；取代關係之後改不了', async () => {
        const org = await env.newOrg();
        await holder(org, '王○明');
        const old = await env.register(org, '冷氣', { name: '舊型', locationNote: '主臥' });
        const result = await env.as(org, (tx) => replaceMovable(tx, old.id, { replacement: { kind: 'register', name: '新型' } }, { now: new Date('2026-06-01T02:00:00Z') }));
        if (!result.ok) throw new Error(result.reason);
        expect(result.retired).toMatchObject({ id: old.id, retired_reason: 'replaced', retired_on: '2026-06-01' });
        expect(result.replacement).toMatchObject({ name: '新型', kind_id: old.kind_id, location_note: '主臥', replaces_id: old.id, quantity: 1 });
        expect((await holdingsOf(org, result.replacement.id)).map((h) => [h.holderName, h.startedOn])).toEqual([['王○明', '2026-06-01']]);
        await expect(env.as(org, (tx) => tx.query('UPDATE org.movables SET replaces_id = NULL WHERE id = $1', [result.replacement.id]))).rejects.toThrow(/不得修改/);
      });

      it('只汰換一部分：先拆分，新的取代拆出來的那一筆，原本的仍使用中', async () => {
        const org = await env.newOrg();
        const old = await env.register(org, '冷氣', { quantity: 3 });
        const result = await env.as(org, (tx) => replaceMovable(tx, old.id, { quantity: 1, replacement: { kind: 'register', name: '新型' } }));
        if (!result.ok) throw new Error(result.reason);
        expect(result.remaining).toMatchObject({ id: old.id, quantity: 2, status: 'in_use' });
        expect(result.retired).toMatchObject({ split_from_id: old.id, quantity: 1, retired_reason: 'replaced' });
        expect(result.replacement).toMatchObject({ replaces_id: result.retired.id, quantity: 1 });
        expect((await env.as(org, (tx) => movableLineage(tx, old.id)))?.currentId).toBe(old.id);
      });

      it('選一筆已存在的使用中動產：不改它的持有；已經取代過別的、不再使用的、同一筆、別的組織的都不能選', async () => {
        const org = await env.newOrg();
        await holder(org, '王○明');
        const [old, spare, another] = [await env.register(org, '冷氣'), await env.register(org, '冷氣'), await env.register(org, '冷氣')];
        const before = await holdingsOf(org, spare.id);
        const pick = (id: string, movableId: string) => env.as(org, (tx) => replaceMovable(tx, id, { replacement: { kind: 'existing', movableId } }));
        expect(await pick(old.id, old.id)).toEqual({ ok: false, reason: 'replacement_not_found' });
        expect(await pick(old.id, (await env.register(env.stranger, '冷氣')).id)).toEqual({ ok: false, reason: 'replacement_not_found' });
        expect(await pick(old.id, spare.id)).toMatchObject({ ok: true, replacement: { id: spare.id, replaces_id: old.id } });
        expect(await holdingsOf(org, spare.id)).toEqual(before);
        expect(await pick(another.id, spare.id)).toEqual({ ok: false, reason: 'replacement_taken' });
        expect(await pick(another.id, old.id)).toEqual({ ok: false, reason: 'replacement_not_found' });
        expect((await read(org, another.id))?.status).toBe('in_use');
      });

      it('新的登記不合規：整個汰換不發生', async () => {
        const org = await env.newOrg();
        const old = await env.register(org, '冷氣', { quantity: 2 });
        expect(await env.as(org, (tx) => replaceMovable(tx, old.id, { quantity: 1, replacement: { kind: 'register', name: '字'.repeat(101) } }))).toEqual({ ok: false, reason: 'invalid_name' });
        expect(await read(org, old.id)).toMatchObject({ quantity: 2, status: 'in_use' });
        expect((await env.as(org, (tx) => tx.query('SELECT 1 FROM org.movables'))).rows).toHaveLength(1);
      });

      it('多代汰換：任何一代都找得到最終使用中的那一件，也列得出所有舊編號；最後一件報廢後找不到', async () => {
        const org = await env.newOrg();
        const ids = [(await env.register(org, '冷氣')).id];
        for (let i = 0; i < 3; i += 1) {
          const next = await env.as(org, (tx) => replaceMovable(tx, ids[i], { replacement: { kind: 'register' } }));
          if (!next.ok) throw new Error(next.reason);
          ids.push(next.replacement.id);
        }
        for (const id of ids) expect((await env.as(org, (tx) => movableLineage(tx, id)))?.currentId).toBe(ids[3]);
        expect((await env.as(org, (tx) => movableLineage(tx, ids[3])))?.replaced).toEqual([ids[2], ids[1], ids[0]]);
        await env.as(org, (tx) => retireMovable(tx, ids[3], { reason: 'scrapped' }));
        for (const id of ids) expect((await env.as(org, (tx) => movableLineage(tx, id)))?.currentId).toBeNull();
      });

      it('資料庫也守住關係：被取代的必須是已汰換的，而且至多被取代一次', async () => {
        const org = await env.newOrg();
        const [inUse, scrapped, replaced] = [await env.register(org, '冷氣'), await env.register(org, '冷氣'), await env.register(org, '冷氣')];
        await env.as(org, (tx) => retireMovable(tx, scrapped.id, { reason: 'scrapped' }));
        await env.as(org, (tx) => replaceMovable(tx, replaced.id, { replacement: { kind: 'register' } }));
        const link = async (replacesId: string) =>
          codeOf(env.as(org, (tx) => tx.query('INSERT INTO org.movables (id, org_id, kind_id, replaces_id) VALUES ($1, $2, $3, $4)', [newUlid(), org.orgId, inUse.kind_id, replacesId])));
        expect(await link(inUse.id)).toBe('23514');
        expect(await link(scrapped.id)).toBe('23514');
        expect(await link(replaced.id)).toBe('23505');
      });
    });

    it('稽核：登記、拆分、汰換、標記不再使用、持有的新增與結束各一筆，只放編號與列舉值，鏈驗證通過', async () => {
      const org = await env.newOrg();
      const a = await holder(org, '王○明');
      const m = await env.register(org, '冷氣', { name: '機密型號', quantity: 2, locationNote: '機密位置' });
      const done = await env.as(org, (tx) => replaceMovable(tx, m.id, { quantity: 1, replacement: { kind: 'register', name: '機密新型' } }));
      if (!done.ok) throw new Error(done.reason);
      await env.as(org, (tx) => retireMovable(tx, m.id, { reason: 'scrapped' }));
      await setHoldings(org, done.replacement.id, []);
      const rows = await events(org);
      expect(rows.map((e) => [e.action, e.object_id, e.payload]).filter(([action]) => !String(action).startsWith('movable_holding'))).toEqual([
        ['movable.create', m.id, { kind_id: m.kind_id }],
        ['movable.split', m.id, { split_id: done.retired.id }],
        ['movable.create', done.replacement.id, { kind_id: m.kind_id, replaces_id: done.retired.id }],
        ['movable.replace', done.retired.id, { replacement_id: done.replacement.id }],
        ['movable.retire', m.id, { reason: 'scrapped' }],
      ]);
      const holdingEvents = rows.filter((e) => e.action.startsWith('movable_holding'));
      expect(holdingEvents.map((e) => e.action)).toEqual(['movable_holding.create', 'movable_holding.create', 'movable_holding.create', 'movable_holding.end']);
      expect(holdingEvents[0].payload).toEqual({ movable_id: m.id, titleholder_id: a, mode: 'sole' });
      expect(JSON.stringify(rows)).not.toMatch(/機密|王/);
      expect(await env.as(org, (tx) => verifyChain(tx))).toMatchObject({ ok: true });
    });
  });
}
