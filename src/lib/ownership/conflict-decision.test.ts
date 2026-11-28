import { describe, expect, it } from 'vitest';
import { CONFLICT_DECISION_CASES, type ConflictDecisionCase, type Expected } from './conflict-decision-cases';
import { OPEN_REASONS, planConflictDecision, type ConflictDecisionFacts, type ConflictDecisionKind, type ConflictPlan } from './conflict-decision';
import type { ExistingRosterFacts } from './outcome';
import { validateRoster, type NormalizedRoster, type RosterInput } from './roster';

// 矛盾個案的三種決定的純函式（MIL-225 資料段三）。與資料庫的對照在 src/lib/pg/ownership-conflict-decision.test.ts，兩邊跑同一份 CONFLICT_DECISION_CASES。

const NOW = new Date('2026-11-29T02:00:00Z');

function normalize(input: RosterInput): NormalizedRoster {
  const checked = validateRoster(input, NOW);
  if (!checked.ok) throw new Error(`案例的所有權部不合格：${checked.message}`);
  return checked.normalized;
}

/** 決定當下的事實。甲是先成立的一方（申請人標記在他那一列），joined 的共有人各佔一列，lapseAfterOpen 的列已失效。 */
function factsOf(c: ConflictDecisionCase): ConflictDecisionFacts {
  const lapsed = new Set(c.lapseAfterOpen ?? []);
  let existing: ExistingRosterFacts | null = null;
  let founderLive = true;
  if (c.existing) {
    const base = normalize(c.existing);
    const founderRow = base.rows.find((r) => r.is_applicant)!.row_no;
    founderLive = !lapsed.has(founderRow);
    existing = {
      printed_on: base.printed_on,
      ownership_type: base.ownership_type,
      rows: base.rows.map((r) => {
        if (r.row_no === founderRow) return { ...r, link: founderLive ? ('live' as const) : ('lapsed' as const) };
        const j = c.joined.find((x) => x.row === r.row_no);
        const state = j ? (j.state === 'live' && !lapsed.has(r.row_no) ? 'live' : 'lapsed') : null;
        return { ...r, link: state };
      }),
    };
  }
  const joinedLive = c.joined.filter((j) => j.state === 'live' && !lapsed.has(j.row)).length;
  const otherVerified = (founderLive ? 1 : 0) + joinedLive + (c.unlinked ?? 0);
  return {
    openReason: c.openReason,
    otherVerified,
    survivorCount: otherVerified > 0 ? 1 : 0,
    survivorEstablished: true,
    existing,
    draft: c.draft ? normalize(c.draft) : null,
    unlinkedVerified: c.unlinked ?? 0,
  };
}

/** 案例的預期，轉成 planConflictDecision 的回傳形狀。 */
function expectedPlan(e: Expected): ConflictPlan {
  if (e.kind === 'blocked') return e;
  return {
    kind: 'ok',
    branch: e.branch,
    lapseRows: e.lapseRows ?? [],
    lapseWithoutRow: e.lapseWithoutRow ?? 0,
    carry: (e.carry ?? []).map(([oldRow, newRow]) => ({ oldRow, newRow })),
    applicantRow: e.applicantRow ?? null,
  };
}

const DECISIONS: readonly ConflictDecisionKind[] = ['later_prevails', 'later_rejected', 'coexist'];

describe('planConflictDecision：共用案例', () => {
  for (const c of CONFLICT_DECISION_CASES) {
    describe(c.name, () => {
      it.each(DECISIONS.map((d) => [d] as const))('%s', (decision) => {
        const plan = planConflictDecision(factsOf(c), decision);
        const want = expectedPlan(c.expected[decision]);
        if (plan.kind === 'ok' && want.kind === 'ok') {
          expect({ ...plan, lapseRows: [...plan.lapseRows].sort() }).toEqual({ ...want, lapseRows: [...want.lapseRows].sort() });
        } else {
          expect(plan).toEqual(want);
        }
      });
    });
  }

  it('案例的名稱不重複，六種原因都有案例', () => {
    expect(new Set(CONFLICT_DECISION_CASES.map((c) => c.name)).size).toBe(CONFLICT_DECISION_CASES.length);
    const covered = new Set(CONFLICT_DECISION_CASES.map((c) => c.openReason));
    // survivor_unclear 在資料庫需要兩個存續錨點，用下面的單獨測試
    expect([...OPEN_REASONS].filter((r) => r !== 'survivor_unclear' && !covered.has(r))).toEqual([]);
  });
});

describe('planConflictDecision：個案的原因與決定時的事實不符', () => {
  const base = CONFLICT_DECISION_CASES[0];

  it('舊個案（原因是空值）：照舊的行為，不看草稿與所有權部', () => {
    const facts = { ...factsOf(base), openReason: null };
    expect(planConflictDecision(facts, 'later_prevails')).toMatchObject({ kind: 'ok', branch: 'legacy', lapseWithoutRow: 1 });
    expect(planConflictDecision(facts, 'coexist')).toMatchObject({ kind: 'ok', branch: 'coexist_legacy' });
  });

  it('舊個案：鍵上有兩個以上別的組織的節點時，後來的成立回 conflict_needs_reopen，不丟錯', () => {
    const facts = { ...factsOf(base), openReason: null, otherVerified: 2 };
    expect(planConflictDecision(facts, 'later_prevails')).toEqual({ kind: 'blocked', code: 'conflict_needs_reopen' });
    expect(planConflictDecision(facts, 'coexist')).toMatchObject({ kind: 'ok', branch: 'coexist_legacy' });
  });

  it('存續錨點不是剛好一個（survivor_unclear）：照舊的行為', () => {
    const facts = { ...factsOf(base), openReason: 'survivor_unclear' as const, survivorCount: 2, otherVerified: 2 };
    expect(planConflictDecision(facts, 'later_prevails')).toEqual({ kind: 'blocked', code: 'conflict_needs_reopen' });
  });

  it('開個案時兩人主張同一列，決定時所有權部已被換成比較新的：回 conflict_needs_reopen', () => {
    const newer = {
      ...factsOf(base),
      existing: { ...factsOf(base).existing!, printed_on: '2026-11-28' },
      draft: normalize({ printed_on: '2026-11-25', ownership_type: 'sole', rows: [{ registration_seq: '0001', holder_masked: '陳○生', share_num: null, share_den: null, is_applicant: true }] }),
    };
    expect(planConflictDecision(newer, 'later_prevails')).toEqual({ kind: 'blocked', code: 'conflict_needs_reopen' });
    expect(planConflictDecision(newer, 'coexist')).toEqual({ kind: 'blocked', code: 'conflict_needs_reopen' });
  });

  it('先前的一方都已失效（沒有別的組織的已驗證節點）：回 conflict_needs_reopen', () => {
    const none = { ...factsOf(base), otherVerified: 0, survivorCount: 0 };
    expect(planConflictDecision(none, 'later_prevails')).toEqual({ kind: 'blocked', code: 'conflict_needs_reopen' });
    expect(planConflictDecision(none, 'coexist')).toEqual({ kind: 'blocked', code: 'conflict_needs_reopen' });
  });

  it('後來的不成立：任何情況都可以，草稿不套用', () => {
    for (const reason of OPEN_REASONS) {
      expect(planConflictDecision({ ...factsOf(base), openReason: reason }, 'later_rejected')).toMatchObject({ kind: 'ok', branch: 'reject', lapseRows: [], applicantRow: null });
    }
  });

  it('申請人自己的組織在既有所有權部已有活的對應：兩人主張同一列的決定都不能做', () => {
    const facts = factsOf(base);
    const mine = { ...facts, existing: { ...facts.existing!, rows: facts.existing!.rows.map((r, i) => (i === 1 ? { ...r, link: 'live' as const, link_is_claimant: true } : r)) } };
    expect(planConflictDecision(mine, 'later_prevails')).toEqual({ kind: 'blocked', code: 'conflict_needs_reopen' });
    expect(planConflictDecision(mine, 'coexist')).toEqual({ kind: 'blocked', code: 'coexist_roster_mismatch' });
  });
});
