import { describe, expect, it } from 'vitest';
import { GRANT_CASES, type GrantCase } from './grant-cases';
import { GRANTING_CASE_STATES, requestGrantsProperty } from './grant';
import type { RequestFacts } from './status';

// 申請讓業者看得到物件的純函式（MIL-210 後半資料段一，MIL-239 接上連結的案件）。與資料庫的對照在 src/lib/pg/practice-visibility.test.ts，兩邊跑同一份 GRANT_CASES。

const NOW = new Date('2026-12-01T00:00:00.000Z');
const hours = (n: number, from: Date) => new Date(from.getTime() + n * 3_600_000);

/** 依案例組出申請的事實。接受時間是 NOW 往前 hoursSinceAccepted 小時。 */
function factsOfCase(c: GrantCase): RequestFacts {
  const acceptedAt = c.hoursSinceAccepted === undefined ? null : hours(-c.hoursSinceAccepted, NOW);
  const created = hours(-2000, NOW);
  return {
    status: c.status,
    linkExpiresAt: hours(168, created),
    submittedAt: c.status === 'pending_owner' ? null : hours(-1000, NOW),
    acceptedAt,
    contractSentAt: c.contractSent ? hours(-10, NOW) : null,
  };
}

describe('requestGrantsProperty：共用案例', () => {
  it.each(GRANT_CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const granted = requestGrantsProperty(
      {
        request: factsOfCase(c),
        requestKind: c.requestKind ?? 'management',
        unitInRequest: c.unitInRequest ?? true,
        established: c.established ?? true,
        ownerHolds: c.ownerHolds ?? true,
        linkedCases: (c.linkedCases ?? []).map((l) => ({ caseKind: l.caseKind, state: l.state, coversUnit: l.onOtherUnit !== true })),
      },
      NOW,
    );
    expect(granted).toBe(c.expected);
  });

  it('案例的名稱不重複', () => {
    expect(new Set(GRANT_CASES.map((c) => c.name)).size).toBe(GRANT_CASES.length);
  });

  it('案例涵蓋每一種資料庫存的申請狀態', () => {
    expect(new Set(GRANT_CASES.map((c) => c.status))).toEqual(
      new Set(['pending_owner', 'pending_practice', 'accepted', 'declined', 'withdrawn', 'ended', 'completed']),
    );
  });

  it('簽署中、生效中、退租點交中與結算中的案件讓已完成的申請繼續有效', () => {
    expect([...GRANTING_CASE_STATES]).toEqual(['signing', 'active', 'move_out', 'settling']);
  });

  it('兩種申請種類、每一種案件狀態都有案例', () => {
    const states = (kind: 'management' | 'master_lease') =>
      new Set(GRANT_CASES.filter((c) => (c.requestKind ?? 'management') === kind).flatMap((c) => (c.linkedCases ?? []).map((l) => l.state)));
    expect(states('management')).toEqual(new Set(['draft', 'signing', 'active', 'terminated', 'expired', 'aborted']));
    expect(states('master_lease')).toEqual(new Set(['draft', 'signing', 'active', 'move_out', 'settling', 'closed', 'aborted']));
  });
});
