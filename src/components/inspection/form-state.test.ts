import { describe, expect, it } from 'vitest';
import type { InspectionRecord } from '@/lib/inspection-records/types';
import { errorSummary, formFromRecord, hasErrors, isDirty, parseMeterText, submitErrors, toPatch, validateDraft, type DraftForm } from './form-state';

// 入住點交草稿表單的狀態與驗證（MIL-135 畫面段）。純函式，沒有 DOM。

function record(overrides: Partial<InspectionRecord> = {}): InspectionRecord {
  return {
    id: '01HZ0000000000000000000010',
    caseId: '01HZ0000000000000000000001',
    kind: 'move_in',
    state: 'draft',
    inspectedOn: null,
    meters: { electricity: null, gas: null, water: null },
    rows: [
      { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '', note: '' },
      { rowNo: 1, movableId: '01MVB0000000000000TYNHAWCZ', provider: 'host', name: '熱水器', quantity: 1, repair: 'tenant', condition: '', note: '' },
    ],
    note: '',
    createdByPartyId: '01HZ0000000000000000000002',
    createdAt: '2026-11-29T01:00:00.000Z',
    submittedAt: null,
    confirmedAt: null,
    deemedCompletedAt: null,
    deemedNoticeId: null,
    ...overrides,
  };
}

function filled(): DraftForm {
  return {
    inspectedOn: '2026-11-29',
    electricity: '1234.5',
    gas: '88',
    water: '',
    rows: [
      { rowNo: 0, condition: '正常', note: '' },
      { rowNo: 1, condition: '有水垢', note: '入住前清洗' },
    ],
    note: '',
  };
}

describe('formFromRecord', () => {
  it('空草稿：日期與度數是空字串，設備列帶入 rowNo', () => {
    const form = formFromRecord(record());
    expect(form.inspectedOn).toBe('');
    expect([form.electricity, form.gas, form.water]).toEqual(['', '', '']);
    expect(form.rows.map((r) => r.rowNo)).toEqual([0, 1]);
  });

  it('已有值的草稿：度數轉成文字', () => {
    const form = formFromRecord(record({ inspectedOn: '2026-11-29', meters: { electricity: 100.5, gas: 0, water: null } }));
    expect(form).toMatchObject({ inspectedOn: '2026-11-29', electricity: '100.5', gas: '0', water: '' });
  });
});

describe('parseMeterText', () => {
  it('空字串是沒填，不是 0', () => {
    expect(parseMeterText('  ', 'water')).toEqual({ ok: true, value: null });
  });

  it('接受整數與最多三位小數', () => {
    expect(parseMeterText('0', 'gas')).toEqual({ ok: true, value: 0 });
    expect(parseMeterText('1234.567', 'electricity')).toEqual({ ok: true, value: 1234.567 });
  });

  it.each(['-1', 'abc', '1e3', '1.2345', '1,000', '999999999.9991'])('拒絕 %s', (text) => {
    expect(parseMeterText(text, 'electricity').ok).toBe(false);
  });
});

describe('validateDraft', () => {
  it('全部空白不算格式錯誤，必填由 submitErrors 決定', () => {
    expect(hasErrors(validateDraft(formFromRecord(record())))).toBe(false);
  });

  it('不存在的日期與壞掉的度數各自出現在對應欄位', () => {
    const errors = validateDraft({ ...filled(), inspectedOn: '2026-02-30', gas: 'x' });
    expect(errors.inspectedOn).toContain('YYYY-MM-DD');
    expect(errors.gas).toContain('瓦斯表');
    expect(errors.electricity).toBeUndefined();
  });

  it('設備列的狀態與備註超過長度時，錯誤掛在那一列', () => {
    const form = filled();
    form.rows[1] = { rowNo: 1, condition: '字'.repeat(101), note: '字'.repeat(501) };
    const errors = validateDraft(form);
    expect(errors.rows[1]).toEqual({ condition: expect.stringContaining('100'), note: expect.stringContaining('500') });
    expect(errors.rows[0]).toBeUndefined();
  });

  it('整體備註超過 2000 字', () => {
    expect(validateDraft({ ...filled(), note: '字'.repeat(2001) }).note).toContain('2000');
  });
});

describe('submitErrors', () => {
  it('空草稿缺日期、電表、瓦斯表與每一列的狀態；水表不必填', () => {
    const errors = submitErrors(formFromRecord(record()));
    expect(errors.inspectedOn).toBe('請填點交日期');
    expect(errors.electricity).toBe('請填電表度數');
    expect(errors.gas).toBe('請填瓦斯表度數');
    expect(errors.water).toBeUndefined();
    expect(Object.keys(errors.rows)).toEqual(['0', '1']);
  });

  it('填完必填欄位就沒有錯誤；水表與照片選填', () => {
    expect(hasErrors(submitErrors(filled()))).toBe(false);
  });

  it('沒有設備附件（0 列）時不要求逐列狀態', () => {
    const form = { ...filled(), rows: [] };
    expect(hasErrors(submitErrors(form))).toBe(false);
  });

  it('只有空白的狀態算沒填', () => {
    const form = filled();
    form.rows[0].condition = '   ';
    expect(submitErrors(form).rows[0]?.condition).toBe('請填這一列設備的狀態');
  });
});

describe('errorSummary', () => {
  it('每條錯誤一行，設備列的錯誤帶設備名稱', () => {
    const names = new Map([
      [0, '冷氣'],
      [1, '熱水器'],
    ]);
    const lines = errorSummary(submitErrors(formFromRecord(record())), names);
    expect(lines).toContain('請填點交日期');
    expect(lines).toContain('冷氣：請填這一列設備的狀態');
    expect(lines).toContain('熱水器：請填這一列設備的狀態');
  });
});

describe('toPatch', () => {
  it('空日期送 null，空度數送 null，文字去前後空白', () => {
    const patch = toPatch({ ...filled(), inspectedOn: '', water: '', note: '  備註  ' });
    expect(patch.inspectedOn).toBeNull();
    expect(patch.meters).toEqual({ electricity: 1234.5, gas: 88, water: null });
    expect(patch.note).toBe('備註');
  });

  it('設備列只帶 rowNo、狀態與備註', () => {
    expect(toPatch(filled()).rows).toEqual([
      { rowNo: 0, condition: '正常', note: '' },
      { rowNo: 1, condition: '有水垢', note: '入住前清洗' },
    ]);
  });
});

describe('isDirty', () => {
  it('沒改就不是 dirty，只改前後空白也不是', () => {
    const rec = record({ inspectedOn: '2026-11-29', meters: { electricity: 1, gas: 2, water: null } });
    const form = formFromRecord(rec);
    expect(isDirty(form, rec)).toBe(false);
    expect(isDirty({ ...form, note: '  ' }, rec)).toBe(false);
  });

  it('改了任何一個欄位就是 dirty', () => {
    const rec = record();
    const form = formFromRecord(rec);
    expect(isDirty({ ...form, gas: '1' }, rec)).toBe(true);
    expect(isDirty({ ...form, rows: [{ ...form.rows[0], condition: '好' }, form.rows[1]] }, rec)).toBe(true);
  });
});

describe('退租清點：現在的那一件', () => {
  const rows = record().rows;
  const moveOut = record({ kind: 'move_out', rows: [{ ...rows[0], current: { movableId: 'M1', name: '冷氣', model: null, quantity: 1 }, notInUnit: false }, { ...rows[1], current: null, notInUnit: true }] });

  it('帶入、改選與送出；入住點交不帶這一欄', () => {
    const form = formFromRecord(moveOut);
    expect(form.rows.map((r) => r.currentMovableId)).toEqual(['M1', null]);
    expect(isDirty(form, moveOut)).toBe(false);
    const changed = { ...form, rows: [{ ...form.rows[0], currentMovableId: null }, form.rows[1]] };
    expect(isDirty(changed, moveOut)).toBe(true);
    expect(toPatch(changed).rows?.map((r) => r.currentMovableId)).toEqual([null, null]);
    expect(toPatch(formFromRecord(record())).rows?.every((r) => !('currentMovableId' in r))).toBe(true);
  });
});
