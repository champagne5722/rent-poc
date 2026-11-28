import { describe, expect, it } from 'vitest';
import { compareFractions, reduceFraction, sumFractions, sumsToOne, taipeiToday, validateRoster, applicantHolderMasked, type Fraction } from './roster';
import { ROSTER_CASES } from './roster-cases';

// 所有權部的純函式（MIL-223）。與資料庫的對照在 src/lib/pg/ownership-roster.test.ts，兩邊跑同一份 ROSTER_CASES。

const NOW = new Date('2026-11-28T02:00:00Z');
const f = (num: number, den: number): Fraction => ({ num: BigInt(num), den: BigInt(den) });

describe('validateRoster：共用案例', () => {
  it.each(ROSTER_CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(validateRoster(c.roster, NOW).ok).toBe(c.ok);
  });
});

describe('validateRoster：正規化的內容', () => {
  const run = (roster: unknown) => {
    const r = validateRoster(roster, NOW);
    if (!r.ok) throw new Error(r.message);
    return r.normalized;
  };

  it('單獨所有補成 1/1，不算推定', () => {
    expect(run({ printed_on: '2026-11-20', ownership_type: 'sole', rows: [{ holder_masked: '王○明', is_applicant: true }] })).toEqual({
      printed_on: '2026-11-20',
      ownership_type: 'sole',
      rows: [{ row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, is_applicant: true }],
    });
  });

  it('沒填應有部分的公同共有推定均等', () => {
    const n = run({ printed_on: '2026-11-20', ownership_type: 'joint', rows: [{ holder_masked: '甲', is_applicant: true }, { holder_masked: '乙' }, { holder_masked: '丙' }] });
    expect(n.rows.map((r) => [r.row_no, r.share_num, r.share_den, r.share_presumed, r.is_applicant])).toEqual([
      [1, 1, 3, true, true],
      [2, 1, 3, true, false],
      [3, 1, 3, true, false],
    ]);
  });

  it('列的次序就是 row_no，輸入的 row_no 不採用', () => {
    const n = run({
      printed_on: '2026-11-20',
      ownership_type: 'common',
      rows: [
        { holder_masked: '甲', row_no: 7, share_num: 1, share_den: 2 },
        { holder_masked: '乙', row_no: 3, share_num: 1, share_den: 2, is_applicant: true },
      ],
    });
    expect(n.rows.map((r) => r.row_no)).toEqual([1, 2]);
    expect(applicantHolderMasked(n)).toBe('乙');
  });

  it('回傳的 input 保留沒填的應有部分（讓資料庫自己推定）', () => {
    const r = validateRoster({ printed_on: '2026-11-20', ownership_type: 'common', rows: [{ holder_masked: '甲', is_applicant: true }, { holder_masked: '乙' }] }, NOW);
    if (!r.ok) throw new Error(r.message);
    expect(r.input.rows.map((x) => [x.share_num, x.share_den])).toEqual([[null, null], [null, null]]);
  });
});

describe('validateRoster：錯誤碼與出錯的列', () => {
  const codeOf = (roster: unknown) => {
    const r = validateRoster(roster, NOW);
    return r.ok ? null : { code: r.code, rowIndex: r.rowIndex };
  };
  const base = (rows: unknown[], over: Record<string, unknown> = {}) => ({ printed_on: '2026-11-20', ownership_type: 'common', rows, ...over });

  it('合計不是 1', () => {
    expect(codeOf(base([{ holder_masked: '甲', is_applicant: true, share_num: 1, share_den: 2 }, { holder_masked: '乙', share_num: 1, share_den: 3 }]))).toEqual({ code: 'shares_sum', rowIndex: undefined });
  });
  it('遮罩姓名含證號：指出是哪一列', () => {
    expect(codeOf(base([{ holder_masked: '甲', is_applicant: true }, { holder_masked: 'A123456789' }]))).toEqual({ code: 'holder_masked_invalid', rowIndex: 1 });
  });
  it('應有部分有誤：指出是哪一列', () => {
    expect(codeOf(base([{ holder_masked: '甲', is_applicant: true, share_num: 1, share_den: 2 }, { holder_masked: '乙', share_num: 3, share_den: 2 }]))).toEqual({ code: 'share_invalid', rowIndex: 1 });
  });
  it('其他', () => {
    expect(codeOf(base([{ holder_masked: '甲' }, { holder_masked: '乙' }]))).toMatchObject({ code: 'applicant_count' });
    expect(codeOf(base([{ holder_masked: '甲', is_applicant: true }, { holder_masked: '乙' }], { printed_on: '2999-01-01' }))).toMatchObject({ code: 'printed_on_future' });
    expect(codeOf(base([{ holder_masked: '甲', is_applicant: true }, { holder_masked: '乙' }], { ownership_type: 'x' }))).toMatchObject({ code: 'ownership_type_invalid' });
    expect(codeOf(base([]))).toMatchObject({ code: 'rows_count' });
    expect(codeOf(base([{ holder_masked: '甲', is_applicant: true }], { ownership_type: 'sole' }))).toBeNull();
  });
});

describe('列印日期以臺北時間判斷今天', () => {
  it('臺北時間已經過 0 點、UTC 還是前一天：當天算今天', () => {
    expect(taipeiToday(new Date('2026-11-27T17:00:00Z'))).toBe('2026-11-28');
    const r = validateRoster({ printed_on: '2026-11-28', ownership_type: 'sole', rows: [{ holder_masked: '甲', is_applicant: true }] }, new Date('2026-11-27T17:00:00Z'));
    expect(r.ok).toBe(true);
  });
  it('隔天不行', () => {
    const r = validateRoster({ printed_on: '2026-11-29', ownership_type: 'sole', rows: [{ holder_masked: '甲', is_applicant: true }] }, new Date('2026-11-27T17:00:00Z'));
    expect(r).toMatchObject({ ok: false, code: 'printed_on_future' });
  });
});

describe('分數運算（整數）', () => {
  it('約分', () => {
    expect(reduceFraction(f(2, 4))).toEqual(f(1, 2));
    expect(reduceFraction(f(0, 5))).toEqual(f(0, 1));
    expect(reduceFraction(f(7, 13))).toEqual(f(7, 13));
  });
  it('加總', () => {
    expect(sumFractions([f(1, 2), f(1, 3), f(1, 6)])).toEqual(f(1, 1));
    expect(sumFractions([f(1, 2), f(1, 3)])).toEqual(f(5, 6));
    expect(sumFractions([])).toEqual({ num: BigInt(0), den: BigInt(1) });
  });
  it('浮點數會出錯的組合，整數運算仍然精確', () => {
    // 0.1 + 0.2 !== 0.3
    expect(sumsToOne([f(1, 10), f(2, 10), f(7, 10)])).toBe(true);
    expect(sumsToOne([f(1, 3), f(1, 3), f(1, 3)])).toBe(true);
    expect(sumsToOne([f(1, 3), f(1, 3), f(1, 3), f(1, 999999)])).toBe(false);
    expect(sumsToOne([f(333333, 999999), f(333333, 999999), f(333333, 999999)])).toBe(true);
  });
  it('比較用交叉相乘，嚴格大於不受浮點影響（MIL-226 會用）', () => {
    expect(compareFractions(f(1, 3), f(2, 6))).toBe(0);
    expect(compareFractions(f(1, 2), f(1, 3))).toBe(1);
    expect(compareFractions(f(999998, 999999), f(1, 1))).toBe(-1);
    // 一半時「嚴格大於」不成立
    expect(compareFractions(sumFractions([f(1, 4), f(1, 4)]), f(1, 2))).toBe(0);
  });
});
