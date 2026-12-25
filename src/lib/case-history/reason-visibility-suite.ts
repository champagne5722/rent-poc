import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import type { MovableEnv } from '@/lib/movables/movable-test-env';
import { listUnitCaseHistory } from './index';

// #1470、ADR-0112 決議 8：屋主不是轉租契約的當事人，業者在轉租案件填的原因文字不給屋主。
// 讀取函式 registry.rental_unit_history_for（migration 0512）的判斷。PGlite 與真實 PostgreSQL 共用這一份。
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
  });
}
