import { describe, expect, it } from 'vitest';
import { END_REASON_TEXT_MAX, endReasonPayload, parseMoveOutEndReason, subleaseNoticeDeadline } from './end-reason';

// 結束原因的請求格式（#1038，規格 #1028 User Story 6；#1603 之後只留租期到期與雙方同意提前終止）與包租提前終止時通知轉租承租人的期限（R12，條例第 30 條第 1 項）。

describe('parseMoveOutEndReason', () => {
  it('沒有本文或沒有 endReason：null（有終止通知的案件照通知發起，沒有通知的由 startMoveOut 擋下）', () => {
    expect(parseMoveOutEndReason(undefined)).toEqual({ ok: true, value: null, movedInWithoutRecord: false });
    expect(parseMoveOutEndReason({})).toEqual({ ok: true, value: null, movedInWithoutRecord: false });
  });

  it('到期：只有種類，其他欄位丟掉', () => {
    expect(parseMoveOutEndReason({ endReason: 'expiry', reason: '多的', terminationDate: '2027-01-01' })).toEqual({ ok: true, value: { kind: 'expiry' }, movedInWithoutRecord: false });
  });

  it('雙方同意提前終止：終止日、原因與雙方同意的日期必填，原因去掉前後空白', () => {
    expect(parseMoveOutEndReason({ endReason: 'mutual_termination', terminationDate: '2027-03-31', reason: '  承租人工作調動  ', agreedOn: '2027-03-01' })).toEqual({
      ok: true,
      value: { kind: 'mutual_termination', terminationDate: '2027-03-31', reason: '承租人工作調動', agreedOn: '2027-03-01' },
      movedInWithoutRecord: false,
    });
  });

  it('舊的提前終止：分不出單方還是雙方同意，不看其他欄位，交給 startMoveOut 擋下並說明', () => {
    for (const body of [
      { endReason: 'early_termination' },
      { endReason: 'early_termination', terminationDate: '2027-03-31', reason: '屋主要自住', terminatedByLessor: true, knownOn: '2027-03-01' },
    ]) {
      expect(parseMoveOutEndReason(body)).toEqual({ ok: true, value: { kind: 'unspecified_early_termination' }, movedInWithoutRecord: false });
    }
  });

  it('聲明承租人已經入住：只有 true 算數', () => {
    expect(parseMoveOutEndReason({ movedInWithoutRecord: true })).toEqual({ ok: true, value: null, movedInWithoutRecord: true });
    expect(parseMoveOutEndReason({ endReason: 'expiry', movedInWithoutRecord: false })).toMatchObject({ movedInWithoutRecord: false });
  });

  it.each([
    ['種類不認得', { endReason: 'other' }],
    ['雙方同意沒有終止日', { endReason: 'mutual_termination', reason: '原因', agreedOn: '2027-03-01' }],
    ['終止日不存在', { endReason: 'mutual_termination', terminationDate: '2027-02-30', reason: '原因', agreedOn: '2027-03-01' }],
    ['雙方同意沒有原因', { endReason: 'mutual_termination', terminationDate: '2027-03-31', agreedOn: '2027-03-01' }],
    ['原因只有空白', { endReason: 'mutual_termination', terminationDate: '2027-03-31', reason: '   ', agreedOn: '2027-03-01' }],
    ['原因太長', { endReason: 'mutual_termination', terminationDate: '2027-03-31', reason: '字'.repeat(END_REASON_TEXT_MAX + 1), agreedOn: '2027-03-01' }],
    ['沒有雙方同意的日期', { endReason: 'mutual_termination', terminationDate: '2027-03-31', reason: '原因' }],
    ['雙方同意的日期不存在', { endReason: 'mutual_termination', terminationDate: '2027-03-31', reason: '原因', agreedOn: '2027-13-01' }],
    ['聲明已入住不是布林', { endReason: 'expiry', movedInWithoutRecord: 'yes' }],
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
  it('到期', () => {
    expect(endReasonPayload({ kind: 'expiry' }, null)).toEqual({ endReason: 'expiry' });
  });

  it('一方通知終止（由終止通知產生）：記 notice，包租另記屋主終止、知悉日與通知期限', () => {
    expect(
      endReasonPayload({ kind: 'early_termination', terminationDate: '2027-03-31', reason: '屋主要自住', terminatedByLessor: true, knownOn: '2027-03-01' }, '2027-03-06'),
    ).toEqual({
      endReason: 'early_termination',
      terminationKind: 'notice',
      terminationDate: '2027-03-31',
      endReasonText: '屋主要自住',
      terminatedByLessor: true,
      knownOn: '2027-03-01',
      subleaseNoticeDeadline: '2027-03-06',
    });
  });

  it('雙方同意提前終止：記 mutual_agreement 與同意的日期；包租有通知期限時，知悉日是同意的日期', () => {
    const mutual = { kind: 'mutual_termination', terminationDate: '2027-03-31', reason: '雙方談妥', agreedOn: '2027-03-01' } as const;
    const base = { endReason: 'early_termination', terminationKind: 'mutual_agreement', terminationDate: '2027-03-31', endReasonText: '雙方談妥', agreedOn: '2027-03-01', terminatedByLessor: null };
    expect(endReasonPayload(mutual, null)).toEqual({ ...base, knownOn: null, subleaseNoticeDeadline: null });
    expect(endReasonPayload(mutual, '2027-03-06')).toEqual({ ...base, knownOn: '2027-03-01', subleaseNoticeDeadline: '2027-03-06' });
  });
});
