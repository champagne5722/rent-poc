import { describe, expect, it } from 'vitest';
import {
  CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_MESSAGE,
  CONSENT_STATUTE, CO_OWNER_JOINT_STATUTE,
  coOwnerConsentFactsOf,
  consentCheckApplies,
  consentEvaluationOf,
  consentShortfallMessage,
  evaluateConsent,
  rightsScopeOf,
  type ConsentEvaluation,
  type RawCoOwnerConsent,
} from './consent-threshold';
import { CONSENT_CASES, consentRows, expectedEvaluation, type ConsentCase } from './consent-threshold-cases';

// 共有人同意門檻的純函式（MIL-226 資料段，民法第 820 條第 1 項）。
// 與資料庫的對照在 src/lib/pg/co-owner-consent.test.ts，兩邊跑同一份 CONSENT_CASES。

const evaluate = (c: ConsentCase): ConsentEvaluation => evaluateConsent({ rows: consentRows(c.shares), signerRowNo: c.signer, coveredRowNos: c.covered ?? [], allRequired: c.allRequired });

describe('evaluateConsent：共用案例', () => {
  it.each(CONSENT_CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(evaluate(c)).toEqual(expectedEvaluation(c));
  });

  it('案例的名稱不重複', () => {
    expect(new Set(CONSENT_CASES.map((c) => c.name)).size).toBe(CONSENT_CASES.length);
  });

  it('案例涵蓋票面的六種與兩條通過的路', () => {
    const outcomes = new Set(CONSENT_CASES.map((c) => `${c.expected.met}:${c.expected.byRule}`));
    expect(outcomes).toEqual(new Set(['false:null', 'true:majority', 'true:two_thirds', 'true:all']));
  });
});

describe('evaluateConsent：民法第 820 條第 1 項與第 828 條第 3 項的四個關鍵情況', () => {
  const rows = (...shares: [number, number][]) => consentRows(shares);
  it('兩人各 1/2：兩人都同意才過，一人同意不過', () => {
    expect(evaluateConsent({ rows: rows([1, 2], [1, 2]), signerRowNo: 1, coveredRowNos: [] }).met).toBe(false);
    expect(evaluateConsent({ rows: rows([1, 2], [1, 2]), signerRowNo: 1, coveredRowNos: [2] }).met).toBe(true);
  });
  it('三人各 1/3：兩人同意就過', () => {
    expect(evaluateConsent({ rows: rows([1, 3], [1, 3], [1, 3]), signerRowNo: 1, coveredRowNos: [2] })).toMatchObject({ met: true, byRule: 'majority' });
  });
  it('一人持 3/4 同意，其他兩人反對：過（應有部分逾三分之二，人數不計）；剛好 2/3 不算逾', () => {
    expect(evaluateConsent({ rows: rows([3, 4], [1, 8], [1, 8]), signerRowNo: 1, coveredRowNos: [] })).toMatchObject({ met: true, byRule: 'two_thirds' });
    expect(evaluateConsent({ rows: rows([2, 3], [1, 6], [1, 6]), signerRowNo: 1, coveredRowNos: [] }).met).toBe(false);
  });
  it('公同共有：全體同意才過，多數與逾三分之二都不夠', () => {
    const r = rows([3, 4], [1, 8], [1, 8]);
    expect(evaluateConsent({ rows: r, signerRowNo: 1, coveredRowNos: [2], allRequired: true }).met).toBe(false);
    expect(evaluateConsent({ rows: r, signerRowNo: 1, coveredRowNos: [2, 3], allRequired: true })).toMatchObject({ met: true, byRule: 'all' });
  });
});

describe('evaluateConsent：邊界與輸入', () => {
  const rows = (...shares: [number, number][]) => consentRows(shares);

  it('1/2 不過，2/3 不過（嚴格大於）', () => {
    expect(evaluateConsent({ rows: rows([1, 2], [1, 2]), signerRowNo: 1, coveredRowNos: [] }).met).toBe(false);
    expect(evaluateConsent({ rows: rows([2, 3], [1, 6], [1, 6]), signerRowNo: 1, coveredRowNos: [] }).met).toBe(false);
  });

  it('應有部分用整數分數比較：1/3 加 1/6 剛好 1/2，不是浮點誤差', () => {
    const r = evaluateConsent({ rows: rows([1, 3], [1, 6], [1, 2]), signerRowNo: 1, coveredRowNos: [2] });
    expect(r.agreedShare).toEqual({ num: '1', den: '2' });
    expect(r.met).toBe(false);
  });

  it('列沒有順序也一樣：依列號排序後再算', () => {
    const shuffled = [...consentRows([[1, 2], [1, 6], [1, 6], [1, 6]])].reverse();
    const r = evaluateConsent({ rows: shuffled, signerRowNo: 1, coveredRowNos: [] });
    expect(r.candidates.map((c) => c.rowNo)).toEqual([2, 3, 4]);
  });

  it('出面簽約的列不在所有權部裡時丟 RangeError，沒有列時也是', () => {
    expect(() => evaluateConsent({ rows: rows([1, 2], [1, 2]), signerRowNo: 3, coveredRowNos: [] })).toThrow(RangeError);
    expect(() => evaluateConsent({ rows: [], signerRowNo: 1, coveredRowNos: [] })).toThrow(RangeError);
  });

  it('輸入只有所有權部的列：別人有沒有對應不影響結果（函式沒有這個輸入）', () => {
    const a = evaluateConsent({ rows: rows([1, 2], [1, 2]), signerRowNo: 1, coveredRowNos: [] });
    const b = evaluateConsent({ rows: rows([1, 2], [1, 2]), signerRowNo: 1, coveredRowNos: [] });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('consentShortfallMessage', () => {
  const messageOf = (name: string) => consentShortfallMessage(evaluate(CONSENT_CASES.find((c) => c.name.startsWith(name))!));

  it('寫條號，不寫契約或租約無效', () => {
    for (const c of CONSENT_CASES.filter((x) => !x.expected.met)) {
      const message = consentShortfallMessage(evaluate(c), { allRequired: c.allRequired });
      expect(message).toContain(c.allRequired ? CO_OWNER_JOINT_STATUTE : CONSENT_STATUTE);
      if (c.allRequired) expect(message).not.toMatch(/過半數|2\/3|820/);
      expect(message).not.toMatch(/無效|租約/);
    }
  });

  it('門檻已達到但信託受託人沒有全體同意：寫還要誰同意，不寫是信託（登記原因不給別人讀）。其他沒達標的訊息不出現這一句（#484）', () => {
    const missing = { rowNo: 2, holderMasked: '共有人○2', shareNum: 1, shareDen: 4 };
    const reached = evaluateConsent({ rows: consentRows([[3, 4], [1, 4]]), signerRowNo: 1, coveredRowNos: [] });
    const message = consentShortfallMessage({ ...reached, met: false, byRule: null, minimalMore: 1, candidates: [missing], minimalRows: [missing] });
    expect(message).toContain('除了人數與應有部分的條件，還必須取得下列共有人的同意。');
    expect(message).not.toContain('已達門檻');
    expect(message).not.toContain('信託');
    expect(message).toContain('需要你與共有人○2（1/4）同意。');
    for (const c of CONSENT_CASES.filter((x) => !x.expected.met)) expect(consentShortfallMessage(evaluate(c), { allRequired: c.allRequired })).not.toContain('還必須取得');
  });

  it('兩人各 1/2：最小集合只有一種，寫那一位的遮罩姓名與人數差距', () => {
    const message = messageOf('各 1/2 兩人，只有簽約人');
    expect(message).toContain('需要你與共有人○2（1/2）同意。');
    expect(message).toContain('人數還差 1 位。');
    expect(message).toContain('應有部分合計剛好 1/2，必須逾 1/2。');
  });

  it('各 1/3 三人：最小集合有多種，列候選', () => {
    const message = messageOf('各 1/3 三人，只有簽約人');
    expect(message).toContain('還要再有 1 位共有人同意。');
    expect(message).toContain('共有人○2（1/3）、共有人○3（1/3）');
    expect(message).not.toContain('需要你與');
  });

  it('每一句 40 字以內（候選名單那一句除外）', () => {
    for (const c of CONSENT_CASES.filter((x) => !x.expected.met && x.shares.length <= 4)) {
      for (const sentence of consentShortfallMessage(evaluate(c), { allRequired: c.allRequired }).split('。').filter(Boolean)) {
        if (sentence.startsWith('人選在下列之中')) continue;
        expect(sentence.length, sentence).toBeLessThanOrEqual(40);
      }
    }
  });
});

describe('資料庫回傳的轉換與送簽前提的事實', () => {
  const rawEvaluation = {
    met: false,
    by_rule: null,
    agreed_count: 1,
    total: 2,
    required_count: 2,
    agreed_share: { num: '1', den: '2' },
    share_over_half: false,
    share_over_two_thirds: false,
    count_gap: 1,
    share_gap_to_half: { num: '0', den: '1' },
    share_gap_to_two_thirds: { num: '1', den: '6' },
    minimal_more: 1,
    candidates: [{ row_no: 2, holder_masked: '共有人○2', share_num: 1, share_den: 2 }],
    minimal_rows: [{ row_no: 2, holder_masked: '共有人○2', share_num: 1, share_den: 2 }],
  } as const;

  it('snake_case 轉成 camelCase，與純函式的輸出同形', () => {
    const c = CONSENT_CASES[0];
    expect(consentEvaluationOf({ ...rawEvaluation, candidates: [...rawEvaluation.candidates], minimal_rows: [...rawEvaluation.minimal_rows] })).toEqual(evaluate(c));
  });

  it('沒有評估的狀態只留狀態', () => {
    for (const status of ['not_applicable', 'no_roster', 'signer_not_on_roster'] as const) {
      expect(coOwnerConsentFactsOf({ status } as RawCoOwnerConsent)).toEqual({ status });
    }
  });

  it('evaluated 帶共有的類型與簽約人的列號', () => {
    const facts = coOwnerConsentFactsOf({
      status: 'evaluated',
      ownership_type: 'common',
      signer_row_no: 1,
      signer_row: { row_no: 1, holder_masked: '共有人○1', share_num: 1, share_den: 2 },
      ...rawEvaluation,
      candidates: [...rawEvaluation.candidates],
      minimal_rows: [...rawEvaluation.minimal_rows],
    });
    expect(facts).toMatchObject({ status: 'evaluated', ownershipType: 'common', signerRowNo: 1 });
  });

  it('轉租不檢查，租賃、包租與委託管理檢查', () => {
    expect(consentCheckApplies('lease')).toBe(true);
    expect(consentCheckApplies('master_lease')).toBe(true);
    expect(consentCheckApplies('management')).toBe(true);
    expect(consentCheckApplies('sublease')).toBe(false);
  });

  it('簽約人不在所有權部的固定句子：不提任何其他共有人，每句 40 字以內', () => {
    for (const sentence of CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_MESSAGE.split('。').filter(Boolean)) expect(sentence.length).toBeLessThanOrEqual(40);
  });
});

describe('rightsScopeOf：契約的權利範圍', () => {
  const evaluated = (ownershipType: 'sole' | 'common' | 'joint', shareNum: number, shareDen: number) =>
    coOwnerConsentFactsOf({
      status: 'evaluated',
      ownership_type: ownershipType,
      signer_row_no: 1,
      signer_row: { row_no: 1, holder_masked: '共有人○1', share_num: shareNum, share_den: shareDen },
      met: true,
      by_rule: 'majority',
      agreed_count: 1,
      total: 1,
      required_count: 1,
      agreed_share: { num: '1', den: '1' },
      share_over_half: true,
      share_over_two_thirds: true,
      count_gap: 0,
      share_gap_to_half: { num: '0', den: '1' },
      share_gap_to_two_thirds: { num: '0', den: '1' },
      minimal_more: 0,
      candidates: [],
      minimal_rows: [],
    });

  it('單獨所有是全部', () => {
    expect(rightsScopeOf(evaluated('sole', 1, 1))).toEqual({ kind: 'whole' });
  });

  it('共有：簽約人那一列的應有部分，約分', () => {
    expect(rightsScopeOf(evaluated('common', 1, 2))).toEqual({ kind: 'share', num: 1, den: 2 });
    expect(rightsScopeOf(evaluated('joint', 2, 6))).toEqual({ kind: 'share', num: 1, den: 3 });
    expect(rightsScopeOf(evaluated('common', 999998, 999999))).toEqual({ kind: 'share', num: 999998, den: 999999 });
  });

  it('沒有評估結果時不帶：沒有所有權部、不是已核對的所有權人、簽約人不在所有權部、沒有事實', () => {
    expect(rightsScopeOf(undefined)).toBeUndefined();
    for (const status of ['no_roster', 'not_applicable', 'signer_not_on_roster'] as const) {
      expect(rightsScopeOf({ status })).toBeUndefined();
    }
  });
});
