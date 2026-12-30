import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, MovableEnv } from '@/lib/movables/movable-test-env';
import { newUlid } from '@/lib/pg/ulid';
import { loadCaseListRows } from '@/lib/case-list/db-rows';
import { readCaseDetail } from '@/lib/case-detail/load';

// 案件成員與主辦組織讀到同一個到簽約的進度（#1378，migration 0463）。PGlite 與真實 PostgreSQL 共用這份測試本體。
// 三個定義者函式：看得到案件的人都得到相同的答案，看不到與不存在的回應相同，而且不回名單、合約內容與 ID。
//   registry.case_co_owned        租賃單位是不是共有。主辦的業者仍讀不到所有權部的名單。
//   registry.case_brokered        是不是仲介成交。經紀業者仍讀不到前提關係。
//   registry.case_document_states 文件項目的狀態。轉租案件的屋主仍讀不到文件項目與合約。

export function describeCaseProgressReads(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    let broker: Actor;
    let coOwnedUnit: string;
    let coOwnedCase: string;
    let soleCase: string;
    let subleaseCase: string;
    let brokeredCase: string;

    const rows = <T extends Record<string, unknown>>(actor: Actor, sql: string, params: unknown[] = []) =>
      env.as(actor, async (tx) => (await tx.query<T>(sql, params)).rows);
    const one = async (actor: Actor, fn: string, caseId: string) => (await rows<{ r: boolean | null }>(actor, `SELECT registry.${fn}($1) AS r`, [caseId]))[0].r;
    const addMember = (caseId: string, actor: Actor, relation: string) =>
      env.ownerQuery('INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)', [newUlid(), env.practice.orgId, caseId, actor.partyId, relation], env.practice.orgId);

    /** 單位錨點上的一份所有權部，屋主是第 1 列。rowCount 是 1 時是單獨所有。 */
    async function writeRoster(anchorId: string, rowCount: number): Promise<void> {
      const [node] = await env.ownerQuery<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND status = 'verified'`, [anchorId], env.owner.orgId);
      const id = newUlid();
      await env.ownerQuery('BEGIN');
      try {
        await env.ownerQuery(
          `INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
           VALUES ($1, $2, $3, DATE '2026-11-28', $4, $5, $6, $7)`,
          [id, anchorId, rowCount > 1 ? 'common' : 'sole', rowCount, node.id, newUlid(), newUlid()],
        );
        for (let n = 1; n <= rowCount; n += 1) {
          await env.ownerQuery('INSERT INTO registry.ownership_roster_rows (roster_id, row_no, holder_masked, share_num, share_den) VALUES ($1, $2, $3, 1, $4)', [id, n, `王○${'明華美'[n - 1]}`, rowCount]);
        }
        await env.ownerQuery('SELECT registry.record_holding($1, 1, $2, $3, NULL, false)', [id, env.owner.orgId, node.id]);
        await env.ownerQuery('COMMIT');
      } catch (error) {
        await env.ownerQuery('ROLLBACK');
        throw error;
      }
    }

    beforeAll(async () => {
      env = await open();
      broker = await env.newOrg();
      const coOwned = await env.ownerUnit();
      const sole = await env.ownerUnit();
      coOwnedUnit = coOwned.unitId;
      await writeRoster(coOwned.anchorId, 2);
      await writeRoster(sole.anchorId, 1);

      // 業者主辦、屋主是委託人的委託管理案件
      coOwnedCase = await env.kit.seedCase(null, coOwned.unitId, { caseKind: 'management' });
      soleCase = await env.kit.seedCase(null, sole.unitId, { caseKind: 'management' });
      await addMember(coOwnedCase, env.owner, 'mandator');
      await addMember(soleCase, env.owner, 'mandator');

      // 業者主辦、屋主是轉租案件的屋主（owner），合約已簽完
      subleaseCase = await env.kit.seedCase(null, (await env.ownerUnit()).unitId, { caseKind: 'sublease' });
      await addMember(subleaseCase, env.owner, 'owner');
      await env.kit.attachContract(env.practice.orgId, subleaseCase, 'completed');

      // 業者主辦、仲介成交的租賃案件，經紀業者是案件成員（broker）。居間關係的鏡像直接寫：真實流程由 org.case_links 的觸發器寫入
      brokeredCase = await env.kit.seedCase(null, (await env.ownerUnit()).unitId, { caseKind: 'lease' });
      // 經紀人是簽章席位：要帶席位欄，靠的是經紀業者的成員資格（migration 0610）。經紀業者先登錄一個執業主體
      const brokerEntity = newUlid();
      await env.ownerQuery(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, $2, '經紀業者', 'company', $3)`, [brokerEntity, String(Math.floor(10000000 + Math.random() * 89999999)), broker.orgId]);
      await env.ownerQuery(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, 'broker', 'lease.broker', $5, $6)`,
        [newUlid(), env.practice.orgId, brokeredCase, broker.partyId, brokerEntity, newUlid()],
        env.practice.orgId,
      );
      await env.ownerQuery('INSERT INTO registry.brokered_cases (case_id, org_id, mandate_case_id, broker_org_id) VALUES ($1, $2, $3, $4)', [brokeredCase, env.practice.orgId, newUlid(), broker.orgId]);
    }, 120_000);
    afterAll(async () => {
      await env?.close();
    });

    describe('registry.case_co_owned', () => {
      it('主辦的業者與屋主讀到相同的是或否', async () => {
        for (const actor of [env.practice, env.owner]) {
          expect(await one(actor, 'case_co_owned', coOwnedCase)).toBe(true);
          expect(await one(actor, 'case_co_owned', soleCase)).toBe(false);
        }
      });

      it('業者讀不到名單的規則不變：同一個單位的所有權部，業者讀到零列，屋主讀得到', async () => {
        const roster = (actor: Actor) => rows(actor, 'SELECT * FROM registry.get_ownership_roster($1)', [coOwnedUnit]);
        expect(await roster(env.practice)).toEqual([]);
        expect(await roster(env.owner)).toHaveLength(2);
      });

      // 委託管理案件的標的跟著委託標的清單。清單整份換掉（先刪全部、再寫新的，和 mandate-schedule 的 replaceMandateItems 相同）之後，
      // 是不是共有以現在的標的為準，不看已經不是標的的舊單位
      describe('委託標的清單整份換掉之後，以現在的標的為準', () => {
        const NOW = new Date();
        const replaceMandateItems = (actor: Actor, contractId: string, unitIds: string[]) =>
          env.as(actor, async (tx) => {
            await tx.query('DELETE FROM org.contract_mandate_items WHERE contract_id = $1', [contractId]);
            for (const [position, unitId] of unitIds.entries()) {
              await tx.query(
                `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
                 VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, '物件', '地址', '[]'::jsonb, $5)`,
                [newUlid(), contractId, position, newUlid(), unitId],
              );
            }
          });
        /** 業者主辦、屋主是委託人的委託管理案件，委託標的清單先是 from，再整份換成 to。 */
        async function replaced(fromRows: number, toRows: number): Promise<string> {
          const from = await env.ownerUnit();
          const to = await env.ownerUnit();
          await writeRoster(from.anchorId, fromRows);
          await writeRoster(to.anchorId, toRows);
          const caseId = await env.kit.seedCase(null, from.unitId, { caseKind: 'management' });
          await addMember(caseId, env.owner, 'mandator');
          const contractId = await env.kit.attachContract(env.practice.orgId, caseId, 'draft');
          await replaceMandateItems(env.practice, contractId, [from.unitId]);
          await replaceMandateItems(env.practice, contractId, [to.unitId]);
          const targets = await rows<{ rental_unit_id: string }>(env.practice, 'SELECT rental_unit_id FROM org.case_targets WHERE case_id = $1', [caseId]);
          expect(targets.map((t) => t.rental_unit_id)).toEqual([to.unitId]);
          return caseId;
        }
        const listed = (actor: Actor, caseId: string) =>
          env.as(actor, async (tx) => (await loadCaseListRows(tx, NOW)).find((r) => r.id === caseId));
        async function expectCoOwned(caseId: string, expected: boolean) {
          for (const actor of [env.practice, env.owner]) expect(await one(actor, 'case_co_owned', caseId)).toBe(expected);
          const hostRow = await listed(env.practice, caseId);
          const ownerRow = await listed(env.owner, caseId);
          for (const row of [hostRow, ownerRow]) expect(row?.documents.some((d) => d.title === '共有人同意書')).toBe(expected);
          expect(ownerRow?.progress).toEqual(hostRow?.progress);
          const detail = await env.as(env.practice, (tx) => readCaseDetail(tx, { caseId, now: NOW }));
          expect(detail?.scope).toBe('host');
          const detailItems = [...detail!.signingItems, ...detail!.otherItems].filter((i) => i.status !== 'not_applicable');
          expect(detailItems.some((i) => i.requirementKey === 'management.co_owner_consent')).toBe(expected);
          expect(detail!.progress).toEqual(hostRow?.progress);
        }

        it('原本的單位是共有、新的單位不是共有：主辦組織與屋主都讀到不是共有', async () => {
          await expectCoOwned(await replaced(2, 1), false);
        });

        it('原本的單位不是共有、新的單位是共有：主辦組織與屋主都讀到是共有', async () => {
          await expectCoOwned(await replaced(1, 2), true);
        });
      });

      it('看不到案件與案件不存在的回應相同：空值', async () => {
        expect(await one(env.stranger, 'case_co_owned', coOwnedCase)).toBeNull();
        expect(await one(env.stranger, 'case_co_owned', soleCase)).toBeNull();
        expect(await one(env.practice, 'case_co_owned', newUlid())).toBeNull();
      });
    });

    describe('registry.case_brokered', () => {
      it('經紀業者讀不到前提關係，仍知道是仲介成交；主辦組織讀到相同的答案', async () => {
        expect(await rows(broker, `SELECT * FROM registry.case_prerequisites($1, (now() AT TIME ZONE 'Asia/Taipei')::date)`, [brokeredCase])).toEqual([]);
        expect(await one(broker, 'case_brokered', brokeredCase)).toBe(true);
        expect(await one(env.practice, 'case_brokered', brokeredCase)).toBe(true);
        expect(await one(env.practice, 'case_brokered', soleCase)).toBe(false);
      });

      it('看不到案件與案件不存在的回應相同：空值', async () => {
        expect(await one(env.stranger, 'case_brokered', brokeredCase)).toBeNull();
        expect(await one(broker, 'case_brokered', soleCase)).toBeNull();
        expect(await one(broker, 'case_brokered', newUlid())).toBeNull();
      });
    });

    describe('registry.case_document_states', () => {
      const states = (actor: Actor, caseId: string) => rows(actor, 'SELECT * FROM registry.case_document_states($1)', [caseId]);

      it('轉租案件的屋主讀到和主辦組織相同的契約狀態', async () => {
        const host = await states(env.practice, subleaseCase);
        expect(host).toEqual([expect.objectContaining({ requirement_key: 'sublease.contract', contract_status: 'completed', document_status: null })]);
        expect(await states(env.owner, subleaseCase)).toEqual(host);
      });

      it('屋主仍讀不到文件項目、合約與合約的 ID：直接讀是零列，函式只回項目鍵、完成方式、狀態與交付日', async () => {
        expect(await rows(env.owner, 'SELECT * FROM org.case_documents WHERE case_id = $1', [subleaseCase])).toEqual([]);
        expect(await rows(env.owner, 'SELECT * FROM org.contracts WHERE case_id = $1', [subleaseCase])).toEqual([]);
        const [row] = await states(env.owner, subleaseCase);
        expect(Object.keys(row).sort()).toEqual(['completion_method', 'contract_status', 'delivered_on', 'document_status', 'requirement_key']);
      });

      it('讀完之後呼叫者的組織脈絡還原', async () => {
        const org = await env.as(env.owner, async (tx) => {
          await tx.query('SELECT * FROM registry.case_document_states($1)', [subleaseCase]);
          return (await tx.query<{ org: string }>(`SELECT current_setting('app.org_id', true) AS org`)).rows[0].org;
        });
        expect(org).toBe(env.owner.orgId);
      });

      it('看不到案件與案件不存在的回應相同：零列', async () => {
        expect(await states(env.stranger, subleaseCase)).toEqual([]);
        expect(await states(env.owner, newUlid())).toEqual([]);
      });
    });
  });
}
