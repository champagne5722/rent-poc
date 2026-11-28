import { describe, expect, it } from 'vitest';
import type { OwnershipConflictDecisionPreview } from '../types';
import {
  canSubmitDecision,
  contactRequestBody,
  contactedAtToIso,
  decisionRequestBody,
  firstContactErrorField,
  firstErrorField,
  initialConflictDecisionForm,
  initialContactForm,
  selectDecision,
  validateConflictForm,
  validateContactState,
  type ConflictDecisionFormState,
  type ConflictPreviewState,
} from './conflict-form';

// 審核台個案畫面的表單狀態（MIL-225 畫面段二）。

const preview = (patch: Partial<OwnershipConflictDecisionPreview> = {}): OwnershipConflictDecisionPreview => ({
  decision: 'later_prevails',
  status: 'open',
  allowed: true,
  blockCode: null,
  branch: 'change',
  needsConfirmation: true,
  lapsingOrgCount: 1,
  activeCaseCount: 2,
  ...patch,
});
const ok = (p: OwnershipConflictDecisionPreview): ConflictPreviewState => ({ kind: 'ok', preview: p });
const form = (patch: Partial<ConflictDecisionFormState>): ConflictDecisionFormState => ({ ...initialConflictDecisionForm, ...patch });

describe('決定表單：驗證', () => {
  it('三種決定都沒選、理由空白時，兩個欄位各有一則錯誤', () => {
    const errors = validateConflictForm(initialConflictDecisionForm);
    expect(errors.decision).toBe('請選擇三種決定之一');
    expect(errors.reason).toBe('請填決定的理由');
    expect(errors.basis).toBeUndefined();
  });

  it('後來的不成立必須選不符的項目，其他決定不需要', () => {
    expect(validateConflictForm(form({ decision: 'later_rejected', reason: '謄本不符' })).basis).toBe('後來的不成立時，請選擇不符的項目');
    expect(validateConflictForm(form({ decision: 'later_rejected', reason: '謄本不符', basis: 'key_mismatch' }))).toEqual({});
    expect(validateConflictForm(form({ decision: 'later_prevails', reason: '謄本較新' }))).toEqual({});
    expect(validateConflictForm(form({ decision: 'coexist', reason: '同為共有人' }))).toEqual({});
  });

  it('理由 500 字以內，501 字有錯', () => {
    expect(validateConflictForm(form({ decision: 'coexist', reason: 'a'.repeat(500) }))).toEqual({});
    expect(validateConflictForm(form({ decision: 'coexist', reason: 'a'.repeat(501) })).reason).toBe('決定的理由不得超過 500 字');
  });

  it('只有空白的理由算沒填', () => {
    expect(validateConflictForm(form({ decision: 'coexist', reason: '   ' })).reason).toBe('請填決定的理由');
  });

  it('理由與不符的項目同時有錯時，兩個都列出，畫面順序是決定、不符的項目、理由', () => {
    const errors = validateConflictForm(form({ decision: 'later_rejected', reason: '' }));
    expect(Object.keys(errors).sort()).toEqual(['basis', 'reason']);
    expect(firstErrorField(errors)).toBe('basis');
    expect(firstErrorField({ reason: 'x' })).toBe('reason');
    expect(firstErrorField({})).toBeNull();
  });
});

describe('決定表單：換決定', () => {
  it('換成後來的不成立以外的決定時，清掉不符的項目，保留理由', () => {
    const state = form({ decision: 'later_rejected', basis: 'both_mismatch', reason: '理由' });
    expect(selectDecision(state, 'coexist')).toEqual({ decision: 'coexist', basis: null, reason: '理由' });
    expect(selectDecision(state, 'later_rejected').basis).toBe('both_mismatch');
  });
});

describe('決定表單：能不能送出', () => {
  const state = form({ decision: 'later_prevails', reason: '理由' });

  it('預覽回能做時可以送出', () => {
    expect(canSubmitDecision(state, ok(preview()), false)).toBe(true);
  });

  it('預覽回不能做時不能送出，三種錯誤碼都一樣', () => {
    for (const blockCode of ['draft_older_than_roster', 'coexist_roster_mismatch', 'conflict_needs_reopen'] as const) {
      expect(canSubmitDecision(state, ok(preview({ allowed: false, blockCode })), false)).toBe(false);
    }
  });

  it('預覽還沒回來、失敗、尚未開始、個案已決定、送出中，都不能送出', () => {
    expect(canSubmitDecision(state, { kind: 'idle' }, false)).toBe(false);
    expect(canSubmitDecision(state, { kind: 'loading', decision: 'later_prevails' }, false)).toBe(false);
    expect(canSubmitDecision(state, { kind: 'error', message: 'x' }, false)).toBe(false);
    expect(canSubmitDecision(state, ok(preview({ status: 'decided' })), false)).toBe(false);
    expect(canSubmitDecision(state, ok(preview()), true)).toBe(false);
    expect(canSubmitDecision(initialConflictDecisionForm, ok(preview()), false)).toBe(false);
  });

  it('預覽是另一種決定的結果時不能送出（換決定後舊的預覽不算數）', () => {
    expect(canSubmitDecision(form({ decision: 'coexist' }), ok(preview({ decision: 'later_prevails' })), false)).toBe(false);
  });
});

describe('決定表單：送出的 body', () => {
  it('後來的成立帶第二道確認時多 confirm_ownership_change: true', () => {
    expect(decisionRequestBody(form({ decision: 'later_prevails', reason: ' 理由 ' }), true)).toEqual({
      decision: 'later_prevails',
      reason: '理由',
      confirm_ownership_change: true,
    });
  });

  it('沒確認時不帶，其他決定即使傳 true 也不帶', () => {
    expect(decisionRequestBody(form({ decision: 'later_prevails', reason: 'x' }), false)).not.toHaveProperty('confirm_ownership_change');
    expect(decisionRequestBody(form({ decision: 'coexist', reason: 'x' }), true)).toEqual({ decision: 'coexist', reason: 'x' });
  });

  it('後來的不成立帶 basis', () => {
    expect(decisionRequestBody(form({ decision: 'later_rejected', reason: 'x', basis: 'holder_mismatch' }), false)).toEqual({
      decision: 'later_rejected',
      reason: 'x',
      basis: 'holder_mismatch',
    });
  });

  it('表單沒通過驗證時丟錯，不送出殘缺的 body', () => {
    expect(() => decisionRequestBody(initialConflictDecisionForm, false)).toThrow();
  });
});

describe('聯絡表單', () => {
  const now = new Date('2026-11-29T04:00:00.000Z');

  it('四個欄位都沒填時，對象、管道、結果各有一則錯誤，時間可以不填', () => {
    const errors = validateContactState(initialContactForm, now);
    expect(errors.target).toBe('請選擇聯絡的對象');
    expect(errors.channel).toBe('請選擇聯絡的管道');
    expect(errors.outcome).toBe('請填聯絡的結果');
    expect(errors.contactedAt).toBeUndefined();
    expect(firstContactErrorField(errors)).toBe('target');
  });

  it('結果 500 字以內，時間不得晚於現在', () => {
    const base = { target: 'earlier', channel: 'phone', outcome: '已聯絡', contactedAt: '' } as const;
    expect(validateContactState({ ...base, outcome: 'a'.repeat(501) }, now).outcome).toContain('500');
    expect(validateContactState({ ...base, contactedAt: '2026-11-29T11:00' }, now)).toEqual({});
    expect(validateContactState({ ...base, contactedAt: '2026-11-29T11:00' }, now).contactedAt).toBeUndefined();
    expect(validateContactState({ ...base, contactedAt: '2026-11-29T12:30' }, now).contactedAt).toBe('聯絡時間不得晚於現在');
  });

  it('輸入框的時間固定當作臺北時間', () => {
    expect(contactedAtToIso('2026-11-29T12:30')).toBe('2026-11-29T04:30:00.000Z');
    expect(contactedAtToIso('')).toBe('');
    expect(contactedAtToIso('不是時間')).toBe('不是時間');
  });

  it('body：沒填時間就不帶 contacted_at，結果去掉前後空白', () => {
    expect(contactRequestBody({ target: 'later', channel: 'email', outcome: ' 已寄信 ', contactedAt: '' })).toEqual({
      target: 'later',
      channel: 'email',
      outcome: '已寄信',
    });
    expect(contactRequestBody({ target: 'later', channel: 'other', outcome: 'x', contactedAt: '2026-11-29T12:30' })).toHaveProperty('contacted_at', '2026-11-29T04:30:00.000Z');
  });
});
