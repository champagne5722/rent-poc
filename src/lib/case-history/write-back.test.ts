import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordSettlement } from '@/lib/case-settlement';
import { openPgliteMovableEnv, type MovableEnv } from '@/lib/movables/movable-test-env';
import { describeCaseHistoryVisibility } from './visibility-suite';
import { listUnitCaseHistory } from './index';
import { managedLeaseReadyToClose } from './write-back-kit';

// 結案時寫回資產的跨組織部分（#1038，migration 0401）。安全相關：
// - 代管租賃案件的退租點交，屋主提供的動產（provider owner）在屋主的組織，狀況要寫到那裡。結案時委託常常已經結束（那時由屋主經手、屋主結案），寫回不靠委託有效。
// - 租賃單位的履歷：屋主看得到業務、期間與結束原因，看不到案件編號；無關的組織讀不到。

let env: MovableEnv;
beforeAll(async () => {
  env = await openPgliteMovableEnv();
});
afterAll(() => env?.close());

const ownerConditionNote = async (movableId: string) =>
  (await env.ownerQuery<{ condition_note: string | null }>('SELECT condition_note FROM org.movables WHERE id = $1', [movableId], env.owner.orgId))[0].condition_note;

/** 由今天的經手方結案：委託還有效時是業者；委託已經結束時案件當下由屋主經手（#1594），屋主切到資料所在的組織結案。 */
async function close(caseId: string, by: 'practice' | 'owner' = 'practice') {
  const actor = by === 'owner' ? env.owner : env.practice;
  const result = await env.as(actor, async (tx) => {
    // 屋主經手的案件資料放在業者的組織：切過去並鎖住經手紀錄，和正式的入口相同（withTx 的 record）
    if (by === 'owner') await tx.query(`SELECT 1 FROM org.enter_handled_record($1, 'case', $2, true)`, [actor.orgId, caseId]);
    return recordSettlement(tx, { caseId, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', evidence: null, actorPartyId: actor.partyId, path: 'host_org' });
  });
  expect(result.ok).toBe(true);
}

describe('結案時寫回屋主的動產狀況（provider owner）', () => {
  it.each([
    ['委託還有效', false],
    ['委託已經結束', true],
  ])('%s：退租點交的狀況寫到屋主組織的那件動產', async (_label, endMandateFirst) => {
    const { leaseCase, movable } = await managedLeaseReadyToClose(env, { endMandateFirst });
    expect(await ownerConditionNote(movable.id)).toBeNull();
    await close(leaseCase, endMandateFirst ? 'owner' : 'practice');
    expect(await ownerConditionNote(movable.id)).toBe('損壞：不冷');
  });

  it('結算中還沒結案時不寫', async () => {
    const { movable } = await managedLeaseReadyToClose(env, { endMandateFirst: false });
    expect(await ownerConditionNote(movable.id)).toBeNull();
  });
});

describe('租賃單位的履歷（registry.rental_unit_history_for）', () => {
  it('屋主看得到業務、期間與結束原因，沒有案件編號；業者看得到自己的案件；無關的組織讀不到', async () => {
    // 委託還有效、由業者結案。委託結束之後由屋主經手再結案的履歷，屬於前一手讀紀錄的測試（case-custody-record）
    const { unit, leaseCase } = await managedLeaseReadyToClose(env, { endMandateFirst: false });
    await close(leaseCase);

    const ownerView = await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId));
    expect(ownerView).toEqual([
      {
        caseId: null,
        own: false,
        caseKind: 'lease',
        periodStart: '2026-01-01',
        periodEnd: '2027-12-31',
        endedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        endReason: 'unspecified',
        endReasonText: null,
      },
    ]);
    expect(JSON.stringify(ownerView)).not.toContain(leaseCase);
    expect(JSON.stringify(ownerView)).not.toContain(env.practice.orgId);

    const practiceView = await env.as(env.practice, (tx) => listUnitCaseHistory(tx, unit.unitId));
    expect(practiceView).toMatchObject([{ caseId: leaseCase, own: true }]);

    expect(await env.as(env.stranger, (tx) => listUnitCaseHistory(tx, unit.unitId))).toEqual([]);
  });

  it('app_rw 不能直接讀寫履歷表', async () => {
    await expect(env.as(env.owner, (tx) => tx.query('SELECT * FROM registry.rental_unit_history'))).rejects.toThrow(/permission denied/);
  });
});

describeCaseHistoryVisibility('出租履歷：誰讀得到哪幾筆、原因文字給誰（PGlite）', openPgliteMovableEnv);
