import { describe, expect, it } from 'vitest';
import {
  DECISION_RESULT_TEXT,
  OUTCOME_PREVIEW_VALUES,
  canConfirmOutcome,
  describeOutcome,
  expectedDecisionOutcome,
  lapsingLine,
  needsOwnershipChangeConfirm,
  parsePreviewResponse,
  type OutcomePreviewView,
} from './outcome-display';

// 審核台判定前的結果說明（MIL-225 畫面段 U1）。六種結果各一段固定文字。

const view = (outcome: OutcomePreviewView['outcome'], extra: Partial<OutcomePreviewView> = {}): OutcomePreviewView => ({ outcome, ...extra });

describe('六種結果的說明文字', () => {
  it('establish：物件成立，申請人收到通知', () => {
    expect(describeOutcome(view('establish'))).toEqual({
      title: '物件成立',
      lines: ['確認後，物件成立。', '申請人會收到站內通知。'],
    });
  });

  it('join：所有權部與既有的相同，申請人加入為共有人，其他共有人不會收到通知', () => {
    expect(describeOutcome(view('join'))).toEqual({
      title: '申請人加入為共有人',
      lines: ['謄本的所有權部與既有的相同。', '確認後，申請人加入為共有人。', '其他共有人不會收到通知。'],
    });
  });

  it('ownership_change 有數字：寫出失效的組織數與進行中的案件數', () => {
    expect(describeOutcome(view('ownership_change', { lapsingOrgCount: 2, activeCaseCount: 5 }))).toEqual({
      title: '所有權部更換',
      lines: [
        '新謄本比較新，而且所有權部與既有的不同。',
        '確認後，所有權部會換成新的。',
        '將使 2 個組織的所有權失效，這些組織有 5 個進行中的案件。',
        '失效的組織會收到通知。',
        '這些組織既有的案件與合約不會自動取消。',
      ],
    });
  });

  it('ownership_change 沒有數字：只說明其他組織會失效，不出現數字', () => {
    const { lines } = describeOutcome(view('ownership_change'));
    expect(lines).toContain('將使其他組織的所有權失效。');
    expect(lines.join('')).not.toMatch(/[0-9]/);
    expect(lines).toContain('失效的組織會收到通知。');
  });

  it('conflict：無法自動判定，送出後開個案，申請人看不到任何變化', () => {
    expect(describeOutcome(view('conflict'))).toEqual({
      title: '開個案，由你決定',
      lines: ['系統無法自動判定。', '確認後，系統會開個案，由你在個案裡決定。', '申請人看不到任何變化。'],
    });
  });

  it('failed：兩項比對有一項不符，申請標為核對沒通過', () => {
    expect(describeOutcome(view('failed'))).toEqual({
      title: '核對未通過',
      lines: ['兩項比對有一項不符。', '確認後，申請會標為核對沒通過。', '申請人會收到站內通知。'],
    });
  });

  it('held：已有未決的個案，不能在這裡判定', () => {
    expect(describeOutcome(view('held'))).toEqual({
      title: '不能在這裡判定',
      lines: ['這個項目已有未決的個案，不能在這裡判定。'],
    });
  });

  it('每句 40 字以內，不含分號與破折號', () => {
    for (const outcome of OUTCOME_PREVIEW_VALUES) {
      const { lines } = describeOutcome(view(outcome, { lapsingOrgCount: 12, activeCaseCount: 345 }));
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(40);
        expect(line).not.toMatch(/[；;—–]/);
      }
    }
  });
});

describe('lapsingLine：兩個數字不存在時也能運作', () => {
  it('兩個數字都有', () => {
    expect(lapsingLine({ lapsingOrgCount: 1, activeCaseCount: 0 })).toBe('將使 1 個組織的所有權失效，這些組織有 0 個進行中的案件。');
  });

  it('只有組織數', () => {
    expect(lapsingLine({ lapsingOrgCount: 3 })).toBe('將使 3 個組織的所有權失效。');
  });

  it('都沒有', () => {
    expect(lapsingLine({})).toBe('將使其他組織的所有權失效。');
  });
});

describe('parsePreviewResponse', () => {
  it('讀六種結果', () => {
    for (const outcome of OUTCOME_PREVIEW_VALUES) {
      expect(parsePreviewResponse({ data: { outcome } })).toEqual({ outcome });
    }
  });

  it('ownership_change 讀兩個數字', () => {
    expect(parsePreviewResponse({ data: { outcome: 'ownership_change', lapsing_org_count: 2, active_case_count: 7 } })).toEqual({
      outcome: 'ownership_change',
      lapsingOrgCount: 2,
      activeCaseCount: 7,
    });
  });

  it('現在的後端沒有兩個數字', () => {
    expect(parsePreviewResponse({ data: { outcome: 'ownership_change' } })).toEqual({ outcome: 'ownership_change' });
  });

  it('數字不是非負整數時當成沒有', () => {
    expect(parsePreviewResponse({ data: { outcome: 'ownership_change', lapsing_org_count: -1, active_case_count: '3' } })).toEqual({
      outcome: 'ownership_change',
    });
    expect(parsePreviewResponse({ data: { outcome: 'ownership_change', lapsing_org_count: 1.5 } })).toEqual({ outcome: 'ownership_change' });
  });

  it('其他結果不讀數字，也不帶任何多餘欄位', () => {
    expect(parsePreviewResponse({ data: { outcome: 'join', lapsing_org_count: 2, org_names: ['某公司'] } })).toEqual({ outcome: 'join' });
  });

  it('結果不是六種之一或格式不對時回 null', () => {
    expect(parsePreviewResponse({ data: { outcome: 'merged' } })).toBeNull();
    expect(parsePreviewResponse({ data: {} })).toBeNull();
    expect(parsePreviewResponse({})).toBeNull();
    expect(parsePreviewResponse(null)).toBeNull();
    expect(parsePreviewResponse({ data: 'establish' })).toBeNull();
  });
});

describe('確認的規則', () => {
  it('只有所有權變更需要核取方塊', () => {
    expect(OUTCOME_PREVIEW_VALUES.filter(needsOwnershipChangeConfirm)).toEqual(['ownership_change']);
  });

  it('只有 held 不能確認', () => {
    expect(OUTCOME_PREVIEW_VALUES.filter((o) => !canConfirmOutcome(o))).toEqual(['held']);
  });

  it('預覽結果對應的判定 outcome', () => {
    expect(expectedDecisionOutcome('establish')).toBe('verified');
    expect(expectedDecisionOutcome('join')).toBe('verified');
    expect(expectedDecisionOutcome('ownership_change')).toBe('verified');
    expect(expectedDecisionOutcome('failed')).toBe('failed');
    expect(expectedDecisionOutcome('conflict')).toBe('held');
    expect(expectedDecisionOutcome('held')).toBe('held');
  });

  it('實際結果的固定文字不提到任何組織', () => {
    for (const text of Object.values(DECISION_RESULT_TEXT)) expect(text).not.toMatch(/共有|其他組織|別人/);
  });
});
