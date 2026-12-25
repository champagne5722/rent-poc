import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import type { MovableEnv } from '@/lib/movables/movable-test-env';
import type { OrgTx, Tx } from '@/lib/pg/with-tx';
import { listOwnCaseHistoryOfCase, listUnitCaseHistory } from './index';

// 讀取函式 registry.rental_unit_history_for（migration 0513）的判斷：誰讀得到哪幾筆，原因文字給誰。PGlite 與真實 PostgreSQL 共用這一份。
// - #1470、ADR-0112 決議 8：屋主不是轉租契約的當事人，業者在轉租案件填的原因文字不給屋主。
// - #1576、ADR-0106 決議 3：業者因為申請而看得到租賃單位時，只讀得到自己主辦的案件。
// 直接寫履歷表（資料表擁有者），讓每一種業務各有一筆「業者主辦、原因文字有值」的履歷。

const KINDS = ['lease', 'master_lease', 'sublease', 'management', 'letting_mandate'] as const;

export function describeCaseHistoryReasonVisibility(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    const seedHistory = async (unitId: string, kind: string, text: string, caseOrgId = env.practice.orgId) => {
      await env.ownerQuery(
        `INSERT INTO registry.rental_unit_history (id, rental_unit_id, case_org_id, case_id, case_kind, period_start, period_end, ended_on, end_reason, end_reason_text)
         VALUES ($1, $2, $3, $4, $5, '2026-01-01', '2026-06-30', '2026-07-01', 'early_termination', $6)`,
        [newUlid(), unitId, caseOrgId, newUlid(), kind, text],
      );
    };

    /** 呼叫者現在看不看得到這個租賃單位：讀取函式 get_unit_details 只回 org_holds_unit 成立的單位。 */
    const holdsUnit = (unitId: string) => async (tx: OrgTx) => (await tx.query('SELECT 1 FROM registry.get_unit_details($1::text[])', [[unitId]])).rows.length > 0;

    it('屋主讀履歷：轉租案件那一筆沒有原因文字，其餘欄位照舊；屋主是當事人的四種業務原因文字照舊', async () => {
      const unit = await env.ownerUnit();
      for (const kind of KINDS) await seedHistory(unit.unitId, kind, `原因-${kind}`);

      const view = await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId));
      expect(view).toHaveLength(5);
      const byKind = Object.fromEntries(view.map((e) => [e.caseKind, e]));
      expect(byKind.sublease).toMatchObject({ own: false, caseId: null, periodStart: '2026-01-01', periodEnd: '2026-06-30', endedOn: '2026-07-01', endReason: 'early_termination', endReasonText: null });
      for (const kind of ['lease', 'master_lease', 'management', 'letting_mandate'] as const) expect(byKind[kind].endReasonText, kind).toBe(`原因-${kind}`);
      expect(JSON.stringify(view)).not.toContain('原因-sublease');
    });

    it('主辦組織讀自己案件的履歷：轉租案件的原因文字照舊', async () => {
      const unit = await env.ownerUnit();
      await seedHistory(unit.unitId, 'sublease', '次承租人提前退租');
      const view = await env.as(env.practice, (tx) => listUnitCaseHistory(tx, unit.unitId));
      expect(view).toMatchObject([{ own: true, caseKind: 'sublease', endReasonText: '次承租人提前退租' }]);
    });

    it('屋主自己主辦的轉租案件（own）原因文字照舊', async () => {
      const unit = await env.ownerUnit();
      await seedHistory(unit.unitId, 'sublease', '屋主自己填的', env.owner.orgId);
      const view = await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId));
      expect(view).toMatchObject([{ own: true, caseKind: 'sublease', endReasonText: '屋主自己填的' }]);
    });

    it('日後新增的案件種類：屋主讀得到那一筆，原因文字預設不給', async () => {
      const unit = await env.ownerUnit();
      const [{ definition }] = await env.ownerQuery<{ definition: string }>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'rental_unit_history_case_kind_check'`,
      );
      await env.ownerQuery('ALTER TABLE registry.rental_unit_history DROP CONSTRAINT rental_unit_history_case_kind_check');
      try {
        await seedHistory(unit.unitId, 'future_kind', '新種類的原因');
        expect(await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId))).toMatchObject([{ own: false, caseKind: 'future_kind', endReasonText: null }]);
        expect(await env.as(env.practice, (tx) => listUnitCaseHistory(tx, unit.unitId)), '主辦組織照舊讀得到自己填的').toMatchObject([{ own: true, endReasonText: '新種類的原因' }]);
      } finally {
        await env.ownerQuery('DELETE FROM registry.rental_unit_history WHERE rental_unit_id = $1', [unit.unitId]);
        await env.ownerQuery(`ALTER TABLE registry.rental_unit_history ADD CONSTRAINT rental_unit_history_case_kind_check ${definition}`);
      }
    });

    it.each(['management', 'master_lease', 'letting_mandate'] as const)('業者因為有效的申請（%s）看得到租賃單位：履歷只有自己主辦的那幾筆，別家業者的案件連種類與日期都不出現', async (kind) => {
      const unit = await env.ownerUnit();
      for (const k of KINDS) await seedHistory(unit.unitId, k, `別家-${k}`, env.stranger.orgId);
      await env.kit.seedRequest('accepted', [unit.unitId], { kind });
      expect(await env.as(env.practice, holdsUnit(unit.unitId)), '申請有效，業者看得到這個租賃單位').toBe(true);
      expect(await env.as(env.practice, (tx) => listUnitCaseHistory(tx, unit.unitId)), '自己沒有案件時，和沒有履歷相同').toEqual([]);

      await seedHistory(unit.unitId, 'sublease', '自己填的');
      const view = await env.as(env.practice, (tx) => listUnitCaseHistory(tx, unit.unitId));
      expect(view).toMatchObject([{ own: true, caseKind: 'sublease', endReasonText: '自己填的' }]);
      expect(await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId)), '屋主讀得到全部').toHaveLength(6);
    });

    it('申請結束之後，業者仍然只讀得到自己主辦的那幾筆', async () => {
      const unit = await env.ownerUnit();
      const requestId = await env.kit.seedRequest('accepted', [unit.unitId], { kind: 'master_lease' });
      await seedHistory(unit.unitId, 'master_lease', '自己填的');
      await seedHistory(unit.unitId, 'master_lease', '別家填的', env.stranger.orgId);
      await env.kit.endRequest(requestId);
      expect(await env.as(env.practice, holdsUnit(unit.unitId)), '申請結束，業者看不到這個租賃單位').toBe(false);
      expect(await env.as(env.practice, (tx) => listUnitCaseHistory(tx, unit.unitId))).toMatchObject([{ own: true, endReasonText: '自己填的' }]);
      expect(await env.as(env.stranger, (tx) => listUnitCaseHistory(tx, unit.unitId))).toMatchObject([{ own: true, endReasonText: '別家填的' }]);
    });

    it('從自己主辦的案件讀履歷：申請結束前後都只有自己主辦的，帶租賃單位；別的組織拿同一個案件編號讀是空的', async () => {
      const unit = await env.ownerUnit();
      const requestId = await env.kit.seedRequest('accepted', [unit.unitId], { kind: 'master_lease' });
      const caseId = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'master_lease' });
      await seedHistory(unit.unitId, 'master_lease', '自己填的');
      await seedHistory(unit.unitId, 'master_lease', '別家填的', env.stranger.orgId);
      const read = (tx: OrgTx) => listOwnCaseHistoryOfCase(tx, caseId);
      const own = [{ own: true, caseKind: 'master_lease', endReasonText: '自己填的', rentalUnitId: unit.unitId }];
      expect(await env.as(env.practice, read)).toMatchObject(own);
      await env.kit.endRequest(requestId);
      expect(await env.as(env.practice, holdsUnit(unit.unitId)), '申請結束，業者看不到這個租賃單位').toBe(false);
      expect(await env.as(env.practice, read)).toMatchObject(own);
      expect(await env.as(env.stranger, read), '別家業者').toEqual([]);
      expect(await env.as(env.owner, read), '屋主：這個入口只給主辦組織').toEqual([]);
    });

    it('屋主從自己主辦的案件讀：同一個租賃單位別人主辦的案件不在內（從物件的履歷才讀得到）', async () => {
      const unit = await env.ownerUnit();
      const caseId = await env.kit.seedCase(null, unit.unitId, { caseKind: 'sublease', orgId: env.owner.orgId });
      await seedHistory(unit.unitId, 'lease', '屋主自己填的', env.owner.orgId);
      await seedHistory(unit.unitId, 'master_lease', '業者填的');
      expect(await env.as(env.owner, (tx) => listOwnCaseHistoryOfCase(tx, caseId))).toMatchObject([{ own: true, caseKind: 'lease', endReasonText: '屋主自己填的' }]);
      expect(await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId))).toHaveLength(2);
    });

    it('營運者脈絡與沒有組織脈絡都是零列', async () => {
      const unit = await env.ownerUnit();
      await seedHistory(unit.unitId, 'master_lease', '原因');
      const read = async (tx: Tx) => (await tx.query('SELECT * FROM registry.rental_unit_history_for($1)', [unit.unitId])).rows;
      expect(await env.as(env.practice, read), '同一個單位在主辦組織的脈絡有一筆').toHaveLength(1);
      for (const orgId of [env.practice.orgId, env.owner.orgId]) {
        expect(await env.withTx({ kind: 'operator', operatorId: newUlid(), orgId, ticketId: 'test:1576' }, read)).toEqual([]);
      }
      expect(await env.withTx({ kind: 'control' }, read)).toEqual([]);
      expect(await env.withTx({ kind: 'party', partyId: env.practice.partyId }, read)).toEqual([]);
    });
  });
}
