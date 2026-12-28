// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { emptyMoveOutForm, endReasonOptions, firstMoveOutError, moveOutNoticeText, toMoveOutBody, validateMoveOut, type MoveOutForm } from './move-out-start';

// 發起退租的結束原因表單（#1043，API 在 #1038）。純函式：檢查、本文、通知提醒的文字。

const TODAY = '2026-12-21';
const form = (over: Partial<MoveOutForm> = {}): MoveOutForm => ({ ...emptyMoveOutForm(), ...over });

describe('沒選結束原因', () => {
  it('不檢查其他欄位，本文是 undefined（沿用舊行為，事件的結束原因是空）', () => {
    expect(validateMoveOut(form(), 'lease', TODAY)).toEqual({});
    expect(toMoveOutBody(form(), 'lease')).toBeUndefined();
  });
});

describe('到期', () => {
  it('不需要其他欄位；本文只有 endReason', () => {
    expect(validateMoveOut(form({ endReason: 'expiry' }), 'lease', TODAY)).toEqual({});
    expect(toMoveOutBody(form({ endReason: 'expiry', reason: '殘留', terminationDate: '2026-12-01' }), 'lease')).toEqual({ endReason: 'expiry' });
  });
});

describe('結束原因的選項（#1786）', () => {
  it('租賃與轉租案件：到期與雙方同意提前終止，沒有舊的「提前終止」', () => {
    for (const kind of ['lease', 'sublease']) {
      expect(endReasonOptions(kind)).toEqual([
        { value: 'expiry', label: '到期' },
        { value: 'mutual_termination', label: '雙方同意提前終止' },
      ]);
    }
  });
  it('包租案件照舊：到期與提前終止', () => {
    expect(endReasonOptions('master_lease')).toEqual([
      { value: 'expiry', label: '到期' },
      { value: 'early_termination', label: '提前終止' },
    ]);
  });
  it('租賃案件的表單殘留舊的提前終止：不通過，要重新選', () => {
    expect(validateMoveOut(form({ endReason: 'early_termination', terminationDate: '2026-12-31', reason: '搬家' }), 'lease', TODAY).endReason).toBeTruthy();
    expect(validateMoveOut(form({ endReason: 'mutual_termination', agreedOn: TODAY, terminationDate: '2026-12-31' }), 'master_lease', TODAY).endReason).toBeTruthy();
  });
});

describe('雙方同意提前終止（租賃與轉租案件，#1786）', () => {
  const base = form({ endReason: 'mutual_termination' });
  const filled = { ...base, agreedOn: '2026-12-20', terminationDate: '2026-12-31' };
  it('同意日與終止日都必填；由上到下第一個錯誤是同意日', () => {
    const errors = validateMoveOut(base, 'lease', TODAY);
    expect(errors.agreedOn).toBeTruthy();
    expect(errors.terminationDate).toBeTruthy();
    expect(firstMoveOutError(errors)).toBe('agreedOn');
  });
  it('同意日必須是存在的日期，不得晚於今天；今天本身可以', () => {
    expect(validateMoveOut({ ...filled, agreedOn: '2026-02-30' }, 'lease', TODAY).agreedOn).toBeTruthy();
    expect(validateMoveOut({ ...filled, agreedOn: '2026-12-22' }, 'lease', TODAY).agreedOn).toBeTruthy();
    expect(validateMoveOut({ ...filled, agreedOn: TODAY }, 'lease', TODAY)).toEqual({});
  });
  it('終止日必須是存在的日期；可以在今天之後，也可以在今天之前', () => {
    expect(validateMoveOut({ ...filled, terminationDate: '2026-02-30' }, 'lease', TODAY).terminationDate).toBeTruthy();
    expect(validateMoveOut({ ...filled, terminationDate: '2027-03-31' }, 'lease', TODAY)).toEqual({});
    expect(validateMoveOut({ ...filled, terminationDate: '2026-12-15' }, 'lease', TODAY)).toEqual({});
  });
  it('補充說明選填；超過 200 字不通過，剛好 200 字通過', () => {
    expect(validateMoveOut(filled, 'sublease', TODAY)).toEqual({});
    expect(validateMoveOut({ ...filled, note: '字'.repeat(201) }, 'lease', TODAY).note).toBeTruthy();
    expect(validateMoveOut({ ...filled, note: '字'.repeat(200) }, 'lease', TODAY)).toEqual({});
  });
  it('本文帶同意日與終止日；補充說明有填才帶，去掉前後空白；不帶舊選項的原因與屋主欄位', () => {
    expect(toMoveOutBody({ ...filled, reason: '殘留', byLessor: 'yes', knownOn: '2026-12-20' }, 'lease')).toEqual({
      endReason: 'mutual_termination',
      agreedOn: '2026-12-20',
      terminationDate: '2026-12-31',
    });
    expect(toMoveOutBody({ ...filled, note: ' 承租人調職 ' }, 'sublease')).toEqual({
      endReason: 'mutual_termination',
      agreedOn: '2026-12-20',
      terminationDate: '2026-12-31',
      note: '承租人調職',
    });
  });
});

describe('提前終止（包租案件的原因欄）', () => {
  const base = form({ endReason: 'early_termination', byLessor: 'no' });
  it('原因只有空白算沒填；超過 200 字不通過，剛好 200 字通過', () => {
    expect(validateMoveOut({ ...base, terminationDate: '2026-12-31', reason: '   ' }, 'master_lease', TODAY).reason).toBeTruthy();
    expect(validateMoveOut({ ...base, terminationDate: '2026-12-31', reason: '字'.repeat(201) }, 'master_lease', TODAY).reason).toBeTruthy();
    expect(validateMoveOut({ ...base, terminationDate: '2026-12-31', reason: '字'.repeat(200) }, 'master_lease', TODAY)).toEqual({});
  });
  it('終止日必須是存在的日期', () => {
    expect(validateMoveOut({ ...base, terminationDate: '2026-02-30', reason: '搬家' }, 'master_lease', TODAY).terminationDate).toBeTruthy();
  });
});

describe('提前終止（包租案件）', () => {
  const base = form({ endReason: 'early_termination', terminationDate: '2026-12-31', reason: '屋主收回' });
  it('必須選是不是屋主提前終止', () => {
    const errors = validateMoveOut(base, 'master_lease', TODAY);
    expect(errors.byLessor).toBeTruthy();
    expect(errors.knownOn).toBeUndefined();
  });
  it('選否：不必填知悉日，本文 terminatedByLessor 是 false、不帶 knownOn', () => {
    const f = { ...base, byLessor: 'no' as const, knownOn: '2026-12-20' };
    expect(validateMoveOut(f, 'master_lease', TODAY)).toEqual({});
    expect(toMoveOutBody(f, 'master_lease')).toEqual({ endReason: 'early_termination', terminationDate: '2026-12-31', reason: '屋主收回', terminatedByLessor: false });
  });
  it('選是：知悉日必填、必須存在、不得晚於今天；今天本身可以', () => {
    const f = { ...base, byLessor: 'yes' as const };
    expect(validateMoveOut(f, 'master_lease', TODAY).knownOn).toBeTruthy();
    expect(validateMoveOut({ ...f, knownOn: '2026-02-30' }, 'master_lease', TODAY).knownOn).toBeTruthy();
    expect(validateMoveOut({ ...f, knownOn: '2026-12-22' }, 'master_lease', TODAY).knownOn).toContain('今天');
    expect(validateMoveOut({ ...f, knownOn: TODAY }, 'master_lease', TODAY)).toEqual({});
    expect(toMoveOutBody({ ...f, knownOn: TODAY }, 'master_lease')).toEqual({
      endReason: 'early_termination',
      terminationDate: '2026-12-31',
      reason: '屋主收回',
      terminatedByLessor: true,
      knownOn: TODAY,
    });
  });
  it('轉租案件沒有這兩個欄位：它用雙方同意提前終止，不問是不是屋主提前終止', () => {
    expect(validateMoveOut(form({ endReason: 'mutual_termination', agreedOn: TODAY, terminationDate: '2026-12-31' }), 'sublease', TODAY)).toEqual({});
  });
});

describe('轉租通知提醒', () => {
  it('沒有通知（不是屋主提前終止）時沒有文字', () => {
    expect(moveOutNoticeText(null)).toBeNull();
  });
  it('寫出期限、轉租案件數，並說明轉租案件不會自動結束', () => {
    const text = moveOutNoticeText({ deadline: '2026-12-25', subleaseCaseIds: ['A', 'B'], total: 2 })!;
    expect(text.title).toContain('五日內');
    expect(text.lines.join('')).toContain('2026-12-25');
    expect(text.lines.join('')).toContain('2 件');
    expect(text.lines.join('')).toContain('不會自動結束');
  });
  it('底下沒有未結束的轉租案件時，寫明不需要通知', () => {
    const text = moveOutNoticeText({ deadline: '2026-12-25', subleaseCaseIds: [], total: 0 })!;
    expect(text.lines.join('')).toContain('沒有');
    expect(text.lines.join('')).toContain('2026-12-25');
  });
});
