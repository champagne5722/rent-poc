// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  ROSTER_FIELD,
  addRow,
  canAddRow,
  canRemoveRow,
  decisionFieldVisibility,
  errorsByField,
  formatFraction,
  formatRegistrationDate,
  formatRegistrationReason,
  hasRegistrationData,
  initialRosterForm,
  registrationHintVisible,
  removeRow,
  rosterErrorFromApi,
  rosterSumView,
  setApplicant,
  setPrintedOn,
  setType,
  toRosterBody,
  updateRow,
  validateRosterForm,
  type RosterFormState,
} from './roster-form';

// 審核台所有權部表單的純函式（MIL-223 畫面段）。驗證規則的本體在 roster.ts，這裡測狀態轉換、合計與欄位對應。

const NOW = new Date('2026-11-28T04:00:00Z');

function common(rows: Array<{ holder: string; num?: string; den?: string; applicant?: boolean }>, type: 'common' | 'joint' = 'common'): RosterFormState {
  let s = setPrintedOn(initialRosterForm(), '2026-11-20');
  s = setType(s, type);
  while (s.rows.length < rows.length) s = addRow(s);
  rows.forEach((r, i) => {
    s = updateRow(s, i, { holder: r.holder, num: r.num ?? '', den: r.den ?? '' });
    if (r.applicant) s = setApplicant(s, i);
  });
  return s;
}

describe('列的狀態轉換', () => {
  it('選單獨所有：只剩一列，申請人固定是這一列，應有部分清空', () => {
    let s = common([{ holder: '王○明', num: '1', den: '2', applicant: true }, { holder: '王○華', num: '1', den: '2' }]);
    s = setType(s, 'sole');
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ holder: '王○明', num: '', den: '', applicant: true });
    expect(canAddRow(s)).toBe(false);
    expect(canRemoveRow(s)).toBe(false);
  });

  it('選共有：補到兩列，至少兩列才能刪', () => {
    let s = setType(initialRosterForm(), 'common');
    expect(s.rows).toHaveLength(2);
    expect(canRemoveRow(s)).toBe(false);
    s = addRow(s);
    expect(s.rows).toHaveLength(3);
    expect(canRemoveRow(s)).toBe(true);
    s = removeRow(s, 0);
    expect(s.rows).toHaveLength(2);
    expect(removeRow(s, 0)).toBe(s);
  });

  it('新增的列有新的 key，刪除後不重複', () => {
    let s = setType(initialRosterForm(), 'common');
    s = addRow(addRow(s));
    s = removeRow(s, 1);
    s = addRow(s);
    const keys = s.rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('列數到 50 列就不能再新增', () => {
    let s = setType(initialRosterForm(), 'common');
    while (s.rows.length < 50) s = addRow(s);
    expect(canAddRow(s)).toBe(false);
    expect(addRow(s)).toBe(s);
  });

  it('標出申請人是單選', () => {
    let s = setType(initialRosterForm(), 'common');
    s = setApplicant(s, 0);
    s = setApplicant(s, 1);
    expect(s.rows.map((r) => r.applicant)).toEqual([false, true]);
  });
});

describe('合計的即時計算', () => {
  it('單獨所有與還沒選類型不顯示合計', () => {
    expect(rosterSumView(initialRosterForm()).kind).toBe('hidden');
    expect(rosterSumView(setType(initialRosterForm(), 'sole')).kind).toBe('hidden');
  });

  it('三列各 1/3 合計剛好是 1，不受浮點誤差影響', () => {
    const view = rosterSumView(common([{ holder: 'a', num: '1', den: '3' }, { holder: 'b', num: '1', den: '3' }, { holder: 'c', num: '1', den: '3' }]));
    expect(view.kind).toBe('equal');
    expect(view.total).toBe('1');
  });

  it('1/10 加 2/10 加 7/10 是 1', () => {
    const view = rosterSumView(common([{ holder: 'a', num: '1', den: '10' }, { holder: 'b', num: '2', den: '10' }, { holder: 'c', num: '7', den: '10' }]));
    expect(view.kind).toBe('equal');
  });

  it('合計不足時寫出合計與差額', () => {
    const view = rosterSumView(common([{ holder: 'a', num: '1', den: '2' }, { holder: 'b', num: '1', den: '4' }]));
    expect(view).toMatchObject({ kind: 'under', total: '3/4', gap: '1/4' });
    expect(view.message).toContain('合計必須等於 1');
  });

  it('合計超過時寫出多出的差額', () => {
    const view = rosterSumView(common([{ holder: 'a', num: '2', den: '3' }, { holder: 'b', num: '1', den: '2' }]));
    expect(view).toMatchObject({ kind: 'over', total: '7/6', gap: '1/6' });
  });

  it('所有列都留白時說明系統推定均等', () => {
    const view = rosterSumView(common([{ holder: 'a' }, { holder: 'b' }, { holder: 'c' }], 'joint'));
    expect(view.kind).toBe('presumed');
    expect(view.message).toContain('1/3');
  });

  it('有些列填、有些沒填時算不出合計', () => {
    const view = rosterSumView(common([{ holder: 'a', num: '1', den: '2' }, { holder: 'b' }]));
    expect(view.kind).toBe('incomplete');
  });

  it('formatFraction：分母是 1 時只寫分子', () => {
    expect(formatFraction({ num: BigInt(1), den: BigInt(1) })).toBe('1');
    expect(formatFraction({ num: BigInt(3), den: BigInt(4) })).toBe('3/4');
  });
});

describe('送出前的驗證', () => {
  it('分別共有，合計是 1：通過，body 與 route 的形狀相同', () => {
    const s = common([{ holder: '王○明', num: '1', den: '2', applicant: true }, { holder: '王○華', num: '1', den: '2' }]);
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body).toEqual({
      printed_on: '2026-11-20',
      ownership_type: 'common',
      rows: [
        { registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true },
        { registration_seq: null, holder_masked: '王○華', share_num: 1, share_den: 2, is_applicant: false },
      ],
    });
  });

  it('單獨所有：一列，不送應有部分，申請人是這一列', () => {
    let s = setPrintedOn(setType(initialRosterForm(), 'sole'), '2026-11-20');
    s = updateRow(s, 0, { holder: '王○明', seq: ' 0001 ' });
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.rows).toEqual([{ registration_seq: '0001', holder_masked: '王○明', share_num: null, share_den: null, is_applicant: true }]);
  });

  it('公同共有留白：通過，應有部分不送', () => {
    const s = common([{ holder: 'a', applicant: true }, { holder: 'b' }], 'joint');
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.rows.every((r) => r.share_num === null && r.share_den === null)).toBe(true);
  });

  it('公同共有填了：合計必須等於 1', () => {
    const s = common([{ holder: 'a', num: '1', den: '3', applicant: true }, { holder: 'b', num: '1', den: '3' }], 'joint');
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual([{ field: ROSTER_FIELD.sum, message: expect.stringContaining('合計必須等於 1') }]);
  });

  it('分別共有合計不是 1：不能送出，錯誤掛在合計', () => {
    const s = common([{ holder: 'a', num: '1', den: '2', applicant: true }, { holder: 'b', num: '1', den: '3' }]);
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([ROSTER_FIELD.sum]);
  });

  it('什麼都沒填：錯誤照畫面由上而下排列，第一個是列印日期', () => {
    const result = validateRosterForm(initialRosterForm(), NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([ROSTER_FIELD.printedOn, ROSTER_FIELD.type, ROSTER_FIELD.holder(0)]);
  });

  it('遮罩姓名含證號：錯誤在那一列的姓名欄', () => {
    const s = common([{ holder: 'A123456789', num: '1', den: '2', applicant: true }, { holder: '王○華', num: '1', den: '2' }]);
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual([{ field: ROSTER_FIELD.holder(0), message: expect.stringContaining('不得含證號') }]);
  });

  it('沒有標申請人：錯誤在申請人欄', () => {
    const s = common([{ holder: 'a', num: '1', den: '2' }, { holder: 'b', num: '1', den: '2' }]);
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([ROSTER_FIELD.applicant]);
  });

  it('部分列填、部分列沒填：錯誤在沒填的那一列', () => {
    const s = common([{ holder: 'a', num: '1', den: '2', applicant: true }, { holder: 'b' }]);
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([ROSTER_FIELD.num(1)]);
  });

  it('應有部分不是整數、分子大於分母、只填一半：各自在那一列', () => {
    const base = [{ holder: 'a', applicant: true }, { holder: 'b' }, { holder: 'c' }];
    const s = common([
      { ...base[0], num: '1.5', den: '2' },
      { ...base[1], num: '3', den: '2' },
      { ...base[2], num: '1', den: '' },
    ]);
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([ROSTER_FIELD.num(0), ROSTER_FIELD.num(1), ROSTER_FIELD.num(2)]);
  });

  it('列印日期晚於今天、早於 1900、格式錯誤、日期不存在', () => {
    const s = common([{ holder: 'a', applicant: true }, { holder: 'b' }]);
    for (const bad of ['2026-11-29', '1899-12-31', '2026/11/20', '2026-02-30']) {
      const result = validateRosterForm(setPrintedOn(s, bad), NOW);
      expect(result.ok, bad).toBe(false);
      if (result.ok) continue;
      expect(result.errors[0].field, bad).toBe(ROSTER_FIELD.printedOn);
    }
  });

  it('登記次序必須是 4 位數字', () => {
    let s = common([{ holder: 'a', applicant: true }, { holder: 'b' }]);
    s = updateRow(s, 1, { seq: '12' });
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([ROSTER_FIELD.seq(1)]);
  });

  it('toRosterBody：分母超過六位數不送出去', () => {
    const s = common([{ holder: 'a', num: '1', den: '1000000', applicant: true }, { holder: 'b' }]);
    expect(validateRosterForm(s, NOW).ok).toBe(false);
  });
});

describe('route 回的錯誤對回欄位', () => {
  it('合計錯誤對到合計', () => {
    expect(rosterErrorFromApi({ error: '各列應有部分合計必須等於 1', field: 'roster', code: 'shares_sum' })).toEqual({
      field: ROSTER_FIELD.sum,
      message: '各列應有部分合計必須等於 1',
    });
  });

  it('遮罩姓名錯誤對到那一列（row_index 從 0 起）', () => {
    expect(rosterErrorFromApi({ error: 'x', field: 'roster', code: 'holder_masked_invalid', row_index: 1 })?.field).toBe(ROSTER_FIELD.holder(1));
  });

  it('應有部分的錯誤對到那一列的分子欄', () => {
    expect(rosterErrorFromApi({ error: 'x', field: 'roster', code: 'share_partial', row_index: 2 })?.field).toBe(ROSTER_FIELD.num(2));
  });

  it('roster_required 對到類型，沒見過的代碼對到摘要', () => {
    expect(rosterErrorFromApi({ error: 'x', field: 'roster', code: 'roster_required' })?.field).toBe(ROSTER_FIELD.type);
    expect(rosterErrorFromApi({ error: 'x', field: 'roster', code: 'row_invalid' })?.field).toBe(ROSTER_FIELD.summary);
  });

  it('其他欄位的錯誤不處理', () => {
    expect(rosterErrorFromApi({ error: 'x', field: 'reason' })).toBeNull();
  });

  it('errorsByField 同一欄位只留第一則', () => {
    expect(errorsByField([{ field: 'a', message: '1' }, { field: 'a', message: '2' }, { field: 'b', message: '3' }])).toEqual({ a: '1', b: '3' });
  });
});

describe('toRosterBody', () => {
  it('空白的登記次序送 null，姓名原樣送出由伺服端去空白', () => {
    const s = common([{ holder: ' 王○明 ', applicant: true }, { holder: 'b' }]);
    const body = toRosterBody(s);
    expect(body.rows[0].registration_seq).toBeNull();
    expect(body.rows[0].holder_masked).toBe(' 王○明 ');
  });
});

describe('判定表單依比對結果顯示哪一塊', () => {
  it('兩項都相符：所有權部，沒有登記名義人欄位', () => {
    expect(decisionFieldVisibility(true, true)).toEqual({ roster: true, holderMasked: false });
  });

  it('任一項不符：所有權部收起，改填登記名義人', () => {
    expect(decisionFieldVisibility(false, true)).toEqual({ roster: false, holderMasked: true });
    expect(decisionFieldVisibility(true, false)).toEqual({ roster: false, holderMasked: true });
    expect(decisionFieldVisibility(false, false)).toEqual({ roster: false, holderMasked: true });
  });

  it('還沒判定完：兩塊都不顯示', () => {
    expect(decisionFieldVisibility(undefined, undefined)).toEqual({ roster: false, holderMasked: false });
    expect(decisionFieldVisibility(true, undefined)).toEqual({ roster: false, holderMasked: false });
  });
});

// ---------------------------------------------------------------------------
// 登記日期、原因發生日期、登記原因（MIL-237 畫面段）

/** 單獨所有的一列，列印日期 2026-11-20，再套上登記資料。 */
function soleWith(patch: Parameters<typeof updateRow>[2]): RosterFormState {
  let s = setPrintedOn(setType(initialRosterForm(), 'sole'), '2026-11-20');
  s = updateRow(s, 0, { holder: '王○明', ...patch });
  return s;
}

const firstError = (s: RosterFormState) => {
  const result = validateRosterForm(s, NOW);
  return result.ok ? null : result.errors[0];
};

describe('登記資料：狀態轉換', () => {
  it('新增與補的空白列，三項與原因文字都是空字串', () => {
    const s = setType(initialRosterForm(), 'common');
    for (const row of s.rows) expect(row).toMatchObject({ registeredOn: '', causeOn: '', reason: '', reasonOther: '' });
  });

  it('登記原因改成「其他」以外時，清掉原因文字', () => {
    let s = soleWith({ reason: '其他', reasonOther: '法院和解' });
    expect(s.rows[0].reasonOther).toBe('法院和解');
    s = updateRow(s, 0, { reason: '買賣' });
    expect(s.rows[0].reasonOther).toBe('');
    s = updateRow(s, 0, { reason: '' });
    expect(s.rows[0].reasonOther).toBe('');
  });

  it('改單獨所有時，保留申請人那一列的登記資料', () => {
    let s = common([{ holder: 'a' }, { holder: 'b', applicant: true }]);
    s = updateRow(s, 1, { registeredOn: '2020-05-01', reason: '贈與' });
    s = setType(s, 'sole');
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ holder: 'b', registeredOn: '2020-05-01', reason: '贈與' });
  });
});

describe('登記資料：送出的 body', () => {
  it('三項都沒填：body 沒有這四個鍵，與舊的送出內容相同', () => {
    const result = validateRosterForm(soleWith({}), NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.body.rows[0]).sort()).toEqual(['holder_masked', 'is_applicant', 'registration_seq', 'share_den', 'share_num']);
  });

  it('填了：送出日期與選單的值，不帶空字串', () => {
    const result = validateRosterForm(soleWith({ registeredOn: '2020-05-01', reason: '買賣' }), NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.rows[0]).toMatchObject({ registered_on: '2020-05-01', registration_reason: '買賣' });
    expect(result.body.rows[0]).not.toHaveProperty('cause_occurred_on');
    expect(result.body.rows[0]).not.toHaveProperty('registration_reason_other');
  });

  it('選「其他」：送出原因文字，去掉前後空白', () => {
    const result = validateRosterForm(soleWith({ reason: '其他', reasonOther: ' 法院和解 ' }), NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.rows[0]).toMatchObject({ registration_reason: '其他', registration_reason_other: '法院和解' });
  });

  it('選「其他」但文字留白（或只有空白）：不送原因文字，不算錯誤', () => {
    for (const reasonOther of ['', '   ']) {
      const result = validateRosterForm(soleWith({ reason: '其他', reasonOther }), NOW);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.body.rows[0]).toMatchObject({ registration_reason: '其他' });
      expect(result.body.rows[0]).not.toHaveProperty('registration_reason_other');
    }
  });

  it('toRosterBody：原因不是「其他」時，即使狀態裡有文字也不送', () => {
    const s = soleWith({ reason: '其他', reasonOther: 'x' });
    const forced: RosterFormState = { ...s, rows: [{ ...s.rows[0], reason: '買賣' }] };
    expect(toRosterBody(forced).rows[0]).not.toHaveProperty('registration_reason_other');
  });
});

describe('登記資料：送出前的檢查', () => {
  it('登記日期格式不對：錯誤在那一列的登記日期', () => {
    const e = firstError(soleWith({ registeredOn: '2020-13-40' }));
    expect(e?.field).toBe(ROSTER_FIELD.registeredOn(0));
    expect(e?.message).toContain('YYYY-MM-DD');
  });

  it('登記日期早於 1900-01-01：錯誤在登記日期', () => {
    expect(firstError(soleWith({ registeredOn: '1899-12-31' }))?.field).toBe(ROSTER_FIELD.registeredOn(0));
  });

  it('登記日期晚於列印日期：錯誤在登記日期，寫出修正方法', () => {
    expect(firstError(soleWith({ registeredOn: '2026-11-21' }))).toEqual({ field: ROSTER_FIELD.registeredOn(0), message: '登記日期不得晚於列印日期。' });
  });

  it('登記日期等於列印日期：通過', () => {
    expect(validateRosterForm(soleWith({ registeredOn: '2026-11-20' }), NOW).ok).toBe(true);
  });

  it('原因發生日期晚於登記日期：錯誤在原因發生日期', () => {
    expect(firstError(soleWith({ registeredOn: '2020-05-01', causeOn: '2020-05-02' }))).toEqual({
      field: ROSTER_FIELD.causeOn(0),
      message: '原因發生日期不得晚於登記日期。',
    });
  });

  it('沒填登記日期時，原因發生日期不得晚於列印日期', () => {
    expect(firstError(soleWith({ causeOn: '2026-11-21' }))).toEqual({ field: ROSTER_FIELD.causeOn(0), message: '原因發生日期不得晚於列印日期。' });
    expect(validateRosterForm(soleWith({ causeOn: '2026-11-20' }), NOW).ok).toBe(true);
  });

  it('原因發生日期早於登記日期或相同：通過（繼承的死亡日在登記之前）', () => {
    expect(validateRosterForm(soleWith({ registeredOn: '2020-05-01', causeOn: '2019-12-30', reason: '繼承' }), NOW).ok).toBe(true);
    expect(validateRosterForm(soleWith({ registeredOn: '2020-05-01', causeOn: '2020-05-01' }), NOW).ok).toBe(true);
  });

  it('列印日期還沒填：不拿它比較，只報列印日期的錯', () => {
    let s = setType(initialRosterForm(), 'sole');
    s = updateRow(s, 0, { holder: '王○明', registeredOn: '2026-11-21' });
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([ROSTER_FIELD.printedOn]);
  });

  it('原因文字含證號：錯誤在原因文字', () => {
    const e = firstError(soleWith({ reason: '其他', reasonOther: 'A123456789' }));
    expect(e?.field).toBe(ROSTER_FIELD.reasonOther(0));
    expect(e?.message).toContain('不得含證號');
  });

  it('原因文字超過 40 字：錯誤在原因文字，剛好 40 字通過', () => {
    expect(firstError(soleWith({ reason: '其他', reasonOther: '字'.repeat(41) }))?.field).toBe(ROSTER_FIELD.reasonOther(0));
    expect(validateRosterForm(soleWith({ reason: '其他', reasonOther: '字'.repeat(40) }), NOW).ok).toBe(true);
  });

  it('多個錯誤依畫面順序：同一列先登記日期，再原因發生日期，再原因文字，再下一列', () => {
    let s = common([{ holder: 'a', num: '1', den: '2', applicant: true }, { holder: 'b', num: '1', den: '2' }]);
    s = updateRow(s, 1, { registeredOn: '2027-01-01' });
    s = updateRow(s, 0, { reason: '其他', reasonOther: 'A123456789', causeOn: '2026-12-01', registeredOn: '2026-11-19' });
    const result = validateRosterForm(s, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([ROSTER_FIELD.causeOn(0), ROSTER_FIELD.reasonOther(0), ROSTER_FIELD.registeredOn(1)]);
  });
});

describe('登記資料：伺服器的 400 對回欄位', () => {
  const field = (code: string, row_index = 1) => rosterErrorFromApi({ error: 'x', field: 'roster', code, row_index })?.field;

  it('每個新的 code 對到那一列的欄位', () => {
    expect(field('registered_on_invalid')).toBe(ROSTER_FIELD.registeredOn(1));
    expect(field('registered_on_after_printed')).toBe(ROSTER_FIELD.registeredOn(1));
    expect(field('cause_on_invalid')).toBe(ROSTER_FIELD.causeOn(1));
    expect(field('cause_on_after_registered')).toBe(ROSTER_FIELD.causeOn(1));
    expect(field('cause_on_after_printed')).toBe(ROSTER_FIELD.causeOn(1));
    expect(field('registration_reason_invalid')).toBe(ROSTER_FIELD.reason(1));
    expect(field('registration_reason_other_not_allowed')).toBe(ROSTER_FIELD.reason(1));
    expect(field('registration_reason_other_invalid')).toBe(ROSTER_FIELD.reasonOther(1));
  });

  it('第 0 列：row_index 從 0 起', () => {
    expect(field('registered_on_invalid', 0)).toBe(ROSTER_FIELD.registeredOn(0));
  });

  it('保留伺服器的訊息', () => {
    expect(rosterErrorFromApi({ error: '第 2 列的登記日期不得晚於列印日期', field: 'roster', code: 'registered_on_after_printed', row_index: 1 })).toEqual({
      field: ROSTER_FIELD.registeredOn(1),
      message: '第 2 列的登記日期不得晚於列印日期',
    });
  });
});

describe('登記資料：顯示用的函式', () => {
  it('沒有值顯示「未記錄」', () => {
    expect(formatRegistrationDate(null)).toBe('未記錄');
    expect(formatRegistrationDate(undefined)).toBe('未記錄');
    expect(formatRegistrationDate('')).toBe('未記錄');
    expect(formatRegistrationDate('2020-05-01')).toBe('2020-05-01');
    expect(formatRegistrationReason(null, null)).toBe('未記錄');
  });

  it('登記原因：選「其他」有文字寫「其他（文字）」，沒文字寫「其他」，其他原因不顯示文字', () => {
    expect(formatRegistrationReason('買賣', null)).toBe('買賣');
    expect(formatRegistrationReason('其他', '法院和解')).toBe('其他（法院和解）');
    expect(formatRegistrationReason('其他', null)).toBe('其他');
    expect(formatRegistrationReason('買賣', '不該出現')).toBe('買賣');
  });

  it('hasRegistrationData：任何一項有值就是 true', () => {
    expect(hasRegistrationData({})).toBe(false);
    expect(hasRegistrationData({ registered_on: null, cause_occurred_on: null, registration_reason: null })).toBe(false);
    expect(hasRegistrationData({ cause_occurred_on: '2019-12-30' })).toBe(true);
    expect(hasRegistrationData({ registration_reason: '繼承' })).toBe(true);
  });
});

describe('登記資料：申請人那一列的提示', () => {
  it('單獨所有：任何一項沒填就顯示，三項都填了就不顯示', () => {
    expect(registrationHintVisible(soleWith({}), 0)).toBe(true);
    expect(registrationHintVisible(soleWith({ registeredOn: '2020-05-01', causeOn: '2020-04-01' }), 0)).toBe(true);
    expect(registrationHintVisible(soleWith({ registeredOn: '2020-05-01', causeOn: '2020-04-01', reason: '買賣' }), 0)).toBe(false);
  });

  it('共有：只有申請人那一列顯示，還沒標申請人時都不顯示', () => {
    let s = common([{ holder: 'a' }, { holder: 'b' }]);
    expect(registrationHintVisible(s, 0)).toBe(false);
    expect(registrationHintVisible(s, 1)).toBe(false);
    s = setApplicant(s, 1);
    expect(registrationHintVisible(s, 0)).toBe(false);
    expect(registrationHintVisible(s, 1)).toBe(true);
  });

  it('只有空白不算填；不存在的列回 false', () => {
    expect(registrationHintVisible(soleWith({ registeredOn: ' ', causeOn: ' ', reason: '買賣' }), 0)).toBe(true);
    expect(registrationHintVisible(soleWith({}), 5)).toBe(false);
  });

  it('提示不擋送出：三項都沒填仍能通過', () => {
    const s = soleWith({});
    expect(registrationHintVisible(s, 0)).toBe(true);
    expect(validateRosterForm(s, NOW).ok).toBe(true);
  });
});
