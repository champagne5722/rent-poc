import { describe, expect, it } from 'vitest';
import { classifyOwnershipOutcome, planOwnershipChange, type ExistingRosterFacts, type OutcomeFacts } from './outcome';
import { row, roster, twoHalves, HALF } from './outcome-cases';
import { CHANGE_CASES, type ChangeCase } from './ownership-change-cases';
import { validateRoster, type NormalizedRoster, type RosterInput } from './roster';

// 規則 3（所有權變更）的純函式（MIL-225 資料段二）。與資料庫的對照在 src/lib/pg/ownership-change.test.ts，兩邊跑同一份 CHANGE_CASES。

const NOW = new Date('2026-11-28T02:00:00Z');

function normalize(input: RosterInput): NormalizedRoster {
  const checked = validateRoster(input, NOW);
  if (!checked.ok) throw new Error(`案例的所有權部不合格：${checked.message}`);
  return checked.normalized;
}

function existingOf(c: ChangeCase): ExistingRosterFacts {
  const base = normalize(c.existing);
  const founderRow = base.rows.find((r) => r.is_applicant)!.row_no;
  return {
    printed_on: base.printed_on,
    ownership_type: base.ownership_type,
    rows: base.rows.map((r) => ({
      registration_seq: r.registration_seq,
      holder_masked: r.holder_masked,
      share_num: r.share_num,
      share_den: r.share_den,
      link: r.row_no === founderRow ? 'live' : (c.joined.find((j) => j.row === r.row_no)?.state ?? null),
    })),
  };
}

function factsOf(c: ChangeCase): OutcomeFacts {
  return { earlierCount: 1 + c.joined.filter((j) => j.state === 'live').length, survivorCount: 1, survivorEstablished: true, existing: existingOf(c), incoming: normalize(c.incoming) };
}

describe('classifyOwnershipOutcome 與 planOwnershipChange：共用案例', () => {
  it.each(CHANGE_CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const r = classifyOwnershipOutcome(factsOf(c));
    expect(r.outcome).toBe(c.expected.outcome);
    if (c.expected.outcome === 'ownership_change') {
      expect(r.change).toEqual({ carry: c.expected.carry.map(([oldRow, newRow]) => ({ oldRow, newRow })), lapse: c.expected.lapse });
    } else {
      expect(r.change).toBeNull();
    }
    expect(r.applicantRow).toBeNull();
  });

  it('案例的名稱不重複，兩種結果都有', () => {
    expect(new Set(CHANGE_CASES.map((c) => c.name)).size).toBe(CHANGE_CASES.length);
    expect(new Set(CHANGE_CASES.map((c) => c.expected.outcome))).toEqual(new Set(['ownership_change', 'conflict']));
  });
});

describe('planOwnershipChange：資料庫讀得到的前提', () => {
  const base = CHANGE_CASES[0];
  const existing = existingOf(base);
  const incoming = normalize(base.incoming);

  it('基準案例：王先生留下，弟弟失效', () => {
    expect(planOwnershipChange(existing, incoming)).toEqual({ carry: [{ oldRow: 1, newRow: 1 }], lapse: [2] });
  });

  it('別的組織有已驗證的鍵，卻沒有活的對應（例如營運者決定並存的一方）：無法分辨', () => {
    expect(planOwnershipChange(existing, incoming, 1)).toBeNull();
    expect(classifyOwnershipOutcome({ ...factsOf(base), unlinkedVerified: 1 }).outcome).toBe('conflict');
  });

  it('申請人的組織在舊所有權部已有活的對應：無法分辨', () => {
    const claimant = { ...existing, rows: existing.rows.map((r, i) => (i === 1 ? { ...r, link_is_claimant: true } : r)) };
    expect(planOwnershipChange(claimant, incoming)).toBeNull();
  });

  it('已失效的對應就算屬於申請人的組織，也不算', () => {
    const lapsed = { ...existing, rows: existing.rows.map((r, i) => (i === 1 ? { ...r, link: 'lapsed' as const, link_is_claimant: true } : r)) };
    expect(planOwnershipChange(lapsed, incoming)).toEqual({ carry: [{ oldRow: 1, newRow: 1 }], lapse: [] });
  });

  it('新所有權部沒有申請人那一列：無法分辨', () => {
    expect(planOwnershipChange(existing, { ...incoming, rows: incoming.rows.map((r) => ({ ...r, is_applicant: false })) })).toBeNull();
  });

  it('應有部分不比：持分相同與不同的結果一樣', () => {
    const a = normalize(roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26'));
    const b = normalize(roster('common', [row('王○明', '0001', [1, 4]), row('陳○生', '0003', [3, 4], true)], '2026-11-26'));
    expect(planOwnershipChange(existing, a)).toEqual(planOwnershipChange(existing, b));
  });

  it('沒有人有活的對應：沒有人失效，也沒有人帶過去', () => {
    const none = { ...existing, rows: existing.rows.map((r) => ({ ...r, link: null })) };
    expect(planOwnershipChange(none, incoming)).toEqual({ carry: [], lapse: [] });
  });

  it('內容相同時不走規則 3：同樣的所有權部是 join', () => {
    const same = classifyOwnershipOutcome({ ...factsOf({ ...base, joined: [] }), incoming: normalize(twoHalves(2, '2026-11-26')) });
    expect(same.outcome).toBe('join');
  });
});
