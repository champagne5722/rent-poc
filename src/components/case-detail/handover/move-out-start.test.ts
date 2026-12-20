// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { emptyMoveOutForm, firstMoveOutError, moveOutNoticeText, toMoveOutBody, validateMoveOut, type MoveOutForm } from './move-out-start';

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

describe('提前終止（租賃案件）', () => {
  const base = form({ endReason: 'early_termination' });
  it('終止日與原因都必填', () => {
    const errors = validateMoveOut(base, 'lease', TODAY);
    expect(errors.terminationDate).toBeTruthy();
    expect(errors.reason).toBeTruthy();
    expect(firstMoveOutError(errors)).toBe('terminationDate');
  });
  it('終止日必須是存在的日期', () => {
    expect(validateMoveOut({ ...base, terminationDate: '2026-02-30', reason: '搬家' }, 'lease', TODAY).terminationDate).toBeTruthy();
  });
  it('原因只有空白算沒填；超過 200 字不通過，剛好 200 字通過', () => {
    expect(validateMoveOut({ ...base, terminationDate: '2026-12-31', reason: '   ' }, 'lease', TODAY).reason).toBeTruthy();
    expect(validateMoveOut({ ...base, terminationDate: '2026-12-31', reason: '字'.repeat(201) }, 'lease', TODAY).reason).toBeTruthy();
    expect(validateMoveOut({ ...base, terminationDate: '2026-12-31', reason: '字'.repeat(200) }, 'lease', TODAY)).toEqual({});
  });
  it('本文帶終止日與去掉前後空白的原因；不帶屋主欄位', () => {
    expect(toMoveOutBody({ ...base, terminationDate: '2026-12-31', reason: ' 搬家 ', byLessor: 'yes', knownOn: '2026-12-20' }, 'lease')).toEqual({
      endReason: 'early_termination',
      terminationDate: '2026-12-31',
      reason: '搬家',
    });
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
  it('轉租案件沒有這兩個欄位', () => {
    expect(validateMoveOut(base, 'sublease', TODAY)).toEqual({});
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
