import { describe, expect, it } from 'vitest';
import { END_REASON_TEXT_MAX, endReasonPayload, parseMoveOutEndReason, subleaseNoticeDeadline } from './end-reason';

// 結束原因的請求格式（#1038，規格 #1028 User Story 6）與包租提前終止時通知轉租承租人的期限（R12，條例第 30 條第 1 項）。

describe('parseMoveOutEndReason', () => {
  it('沒有本文或沒有 endReason：null（舊的呼叫端照常發起退租）', () => {
    expect(parseMoveOutEndReason(undefined)).toEqual({ ok: true, value: null });
    expect(parseMoveOutEndReason({})).toEqual({ ok: true, value: null });
  });

  it('到期：只有種類，其他欄位丟掉', () => {
    expect(parseMoveOutEndReason({ endReason: 'expiry', reason: '多的', terminationDate: '2027-01-01' })).toEqual({ ok: true, value: { kind: 'expiry' } });
  });

  it('提前終止：終止日與原因文字必填，原因去掉前後空白', () => {
    expect(parseMoveOutEndReason({ endReason: 'early_termination', terminationDate: '2027-03-31', reason: '  承租人工作調動  ' })).toEqual({
      ok: true,
      value: { kind: 'early_termination', terminationDate: '2027-03-31', reason: '承租人工作調動', terminatedByLessor: null, knownOn: null },
    });
  });

  it('提前終止：包租案件的欄位（屋主提前終止、知悉日）一併收下', () => {
    expect(
      parseMoveOutEndReason({ endReason: 'early_termination', terminationDate: '2027-03-31', reason: '屋主要自住', terminatedByLessor: true, knownOn: '2027-03-01' }),
    ).toEqual({ ok: true, value: { kind: 'early_termination', terminationDate: '2027-03-31', reason: '屋主要自住', terminatedByLessor: true, knownOn: '2027-03-01' } });
  });

  it.each([
    ['種類不認得', { endReason: 'other' }],
    ['提前終止沒有終止日', { endReason: 'early_termination', reason: '原因' }],
    ['終止日不存在', { endReason: 'early_termination', terminationDate: '2027-02-30', reason: '原因' }],
    ['提前終止沒有原因', { endReason: 'early_termination', terminationDate: '2027-03-31' }],
    ['原因只有空白', { endReason: 'early_termination', terminationDate: '2027-03-31', reason: '   ' }],
    ['原因太長', { endReason: 'early_termination', terminationDate: '2027-03-31', reason: '字'.repeat(END_REASON_TEXT_MAX + 1) }],
    ['屋主提前終止不是布林', { endReason: 'early_termination', terminationDate: '2027-03-31', reason: '原因', terminatedByLessor: 'yes' }],
    ['知悉日不存在', { endReason: 'early_termination', terminationDate: '2027-03-31', reason: '原因', knownOn: '2027-13-01' }],
    ['本文不是物件', 'expiry'],
  ])('格式錯誤（%s）：不通過', (_label, body) => {
    const result = parseMoveOutEndReason(body);
    expect(result.ok).toBe(false);
  });
});

describe('subleaseNoticeDeadline：知悉的次日起五日內（條例第 30 條第 1 項）', () => {
  it('知悉日不算，次日是第一天，第五天是期限', () => {
    expect(subleaseNoticeDeadline('2027-03-01')).toBe('2027-03-06');
  });

  it('跨月與閏年', () => {
    expect(subleaseNoticeDeadline('2028-02-27')).toBe('2028-03-03');
    expect(subleaseNoticeDeadline('2027-12-30')).toBe('2028-01-04');
  });
});

describe('endReasonPayload：寫進案件事件的內容', () => {
  it('沒有原因：endReason 是 null', () => {
    expect(endReasonPayload(null, null)).toEqual({ endReason: null });
  });

  it('到期', () => {
    expect(endReasonPayload({ kind: 'expiry' }, null)).toEqual({ endReason: 'expiry' });
  });

  it('提前終止：終止日、原因、屋主提前終止、知悉日與通知期限', () => {
    expect(
      endReasonPayload({ kind: 'early_termination', terminationDate: '2027-03-31', reason: '屋主要自住', terminatedByLessor: true, knownOn: '2027-03-01' }, '2027-03-06'),
    ).toEqual({
      endReason: 'early_termination',
      terminationDate: '2027-03-31',
      endReasonText: '屋主要自住',
      terminatedByLessor: true,
      knownOn: '2027-03-01',
      subleaseNoticeDeadline: '2027-03-06',
    });
  });
});
