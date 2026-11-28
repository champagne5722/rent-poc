import { describe, expect, it } from 'vitest';
import { classifyOwnershipOutcome, OWNERSHIP_OUTCOMES, sameRosterContent, type ExistingRosterFacts, type OutcomeFacts } from './outcome';
import { OUTCOME_CASES, threeThirds, twoHalves, withApplicant, type OutcomeCase } from './outcome-cases';
import { validateRoster, type NormalizedRoster, type RosterInput } from './roster';

// 結果判定的純函式（MIL-225 資料段一）。與資料庫的對照在 src/lib/pg/ownership-outcome.test.ts，兩邊跑同一份 OUTCOME_CASES。

const NOW = new Date('2026-11-28T02:00:00Z');

function normalize(input: RosterInput): NormalizedRoster {
  const checked = validateRoster(input, NOW);
  if (!checked.ok) throw new Error(`案例的所有權部不合格：${checked.message}`);
  return checked.normalized;
}

/** 把案例描述轉成判定函式的輸入事實。對應的狀態照案例的 joined 推算。 */
function factsOf(c: OutcomeCase): OutcomeFacts {
  const incoming = c.incoming ? normalize(c.incoming) : null;
  if (!c.existing) return { earlierCount: 0, survivorCount: 0, survivorEstablished: false, existing: null, incoming };
  const { roster, joined } = c.existing;
  // 先成立的一方（王先生）永遠活著。已加入的共有人只有活著而且不是這次的申請人時，才算「別的組織」的已驗證鍵。
  const earlierCount = 1 + (joined && joined.state === 'live' && !joined.claimant ? 1 : 0);
  if (!roster) return { earlierCount, survivorCount: 1, survivorEstablished: true, existing: null, incoming };
  const base = normalize(roster);
  const applicantRow = base.rows.find((r) => r.is_applicant)!.row_no;
  const existing: ExistingRosterFacts = {
    printed_on: base.printed_on,
    ownership_type: base.ownership_type,
    rows: base.rows.map((r) => ({
      registration_seq: r.registration_seq,
      holder_masked: r.holder_masked,
      share_num: r.share_num,
      share_den: r.share_den,
      link: r.row_no === applicantRow ? 'live' : joined && r.row_no === joined.row ? joined.state : null,
      link_is_claimant: joined && r.row_no === joined.row ? Boolean(joined.claimant) : false,
    })),
  };
  return { earlierCount, survivorCount: 1, survivorEstablished: true, existing, incoming };
}

describe('classifyOwnershipOutcome：共用案例', () => {
  it.each(OUTCOME_CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const r = classifyOwnershipOutcome(factsOf(c));
    expect(r.outcome).toBe(c.expected);
    expect(r.applicantRow).toBe(c.expected === 'join' ? (c.applicantRow ?? null) : null);
  });

  it('案例表涵蓋四種結果', () => {
    const seen = new Set(OUTCOME_CASES.map((c) => c.expected));
    for (const outcome of OWNERSHIP_OUTCOMES) expect(seen.has(outcome)).toBe(true);
  });

  it('案例的名稱不重複', () => {
    expect(new Set(OUTCOME_CASES.map((c) => c.name)).size).toBe(OUTCOME_CASES.length);
  });
});

describe('classifyOwnershipOutcome：資料庫讀不到的前提', () => {
  const joinCase = OUTCOME_CASES.find((c) => c.expected === 'join')!;
  const base = factsOf(joinCase);

  it('基準案例是 join', () => {
    expect(classifyOwnershipOutcome(base).outcome).toBe('join');
  });

  it('存續的錨點有多於一個：無法判斷，開個案', () => {
    expect(classifyOwnershipOutcome({ ...base, survivorCount: 2 }).outcome).toBe('conflict');
    expect(classifyOwnershipOutcome({ ...base, survivorCount: 0 }).outcome).toBe('conflict');
  });

  it('存續的錨點還沒成立：開個案', () => {
    expect(classifyOwnershipOutcome({ ...base, survivorEstablished: false }).outcome).toBe('conflict');
  });

  it('沒有別的組織的已驗證鍵時，不看所有權部', () => {
    expect(classifyOwnershipOutcome({ ...base, earlierCount: 0, existing: null, incoming: null }).outcome).toBe('establish');
  });

  it('輸入沒有申請人那一列：開個案', () => {
    const incoming = { ...base.incoming!, rows: base.incoming!.rows.map((r) => ({ ...r, is_applicant: false })) };
    expect(classifyOwnershipOutcome({ ...base, incoming }).outcome).toBe('conflict');
  });
});

describe('sameRosterContent', () => {
  const existing = factsOf({ name: 'x', existing: { roster: twoHalves(1) }, incoming: null, expected: 'conflict' }).existing!;

  it('列印日期與申請人標記不影響結果', () => {
    expect(sameRosterContent(existing, normalize(twoHalves(2, '2026-11-01')))).toBe(true);
    expect(sameRosterContent(existing, normalize(withApplicant(twoHalves(1), 2)))).toBe(true);
  });

  it('應有部分用整數交叉相乘，不用浮點數', () => {
    const big: ExistingRosterFacts = {
      printed_on: '2026-11-20',
      ownership_type: 'common',
      rows: [
        { registration_seq: null, holder_masked: '甲', share_num: 1, share_den: 999999, link: null },
        { registration_seq: null, holder_masked: '乙', share_num: 999998, share_den: 999999, link: null },
      ],
    };
    const same = normalize({
      printed_on: '2026-11-20',
      ownership_type: 'common',
      rows: [
        { registration_seq: null, holder_masked: '甲', share_num: 1, share_den: 999999, is_applicant: true },
        { registration_seq: null, holder_masked: '乙', share_num: 999998, share_den: 999999, is_applicant: false },
      ],
    });
    expect(sameRosterContent(big, same)).toBe(true);
    // 1/999983 與 1/999979 的浮點數幾乎相等，整數比較必須分得出來
    const near = { ...same, rows: [{ ...same.rows[0], share_den: 999983 }, same.rows[1]] };
    expect(sameRosterContent(big, near)).toBe(false);
  });

  it('列數與類型不同就不同', () => {
    expect(sameRosterContent(existing, normalize(threeThirds(1)))).toBe(false);
    expect(sameRosterContent(existing, { ...normalize(twoHalves(1)), ownership_type: 'joint' })).toBe(false);
  });
});
