// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { blockExplanation } from '@/lib/ownership/conflict-api';
import { initialConflictDecisionForm, validateConflictForm, type ConflictDecisionFormState, type ConflictPreviewState } from '@/lib/ownership/conflict-form';
import type { OwnershipConflictDecisionPreview } from '@/lib/types';
import {
  DECISION_BLOCK_ID,
  DECISION_FAILURE_ID,
  DECISION_FIELD_IDS,
  DECISION_SUBMIT_TEXT,
  DecisionFields,
  PREVIEW_LOADING_TEXT,
  hasPreviewAlert,
} from './ConflictDecision';

// 營運者的三種決定表單（MIL-225 畫面段二）：欄位與 label、預覽回不能做時的說明與停用、後來的成立的數字、每個 409 的說明。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查文字與屬性。

const preview = (patch: Partial<OwnershipConflictDecisionPreview> = {}): OwnershipConflictDecisionPreview => ({
  decision: 'later_prevails',
  status: 'open',
  allowed: true,
  blockCode: null,
  branch: 'change',
  needsConfirmation: true,
  lapsingOrgCount: 2,
  activeCaseCount: 5,
  ...patch,
});
const ok = (p: OwnershipConflictDecisionPreview): ConflictPreviewState => ({ kind: 'ok', preview: p });
const form = (patch: Partial<ConflictDecisionFormState> = {}): ConflictDecisionFormState => ({ ...initialConflictDecisionForm, ...patch });

function render(
  over: Partial<{ form: ConflictDecisionFormState; errors: ReturnType<typeof validateConflictForm>; preview: ConflictPreviewState; failure: string | null; busy: boolean; canSubmit: boolean }> = {},
): string {
  return renderToStaticMarkup(
    createElement(DecisionFields, {
      form: over.form ?? form(),
      errors: over.errors ?? {},
      preview: over.preview ?? { kind: 'idle' },
      failure: over.failure ?? null,
      busy: over.busy ?? false,
      canSubmit: over.canSubmit ?? false,
      onDecision: () => undefined,
      onBasis: () => undefined,
      onReason: () => undefined,
      onSubmit: () => undefined,
    }),
  );
}

describe('決定表單：欄位', () => {
  const html = render();

  it('三種決定都有，各有一句說明', () => {
    for (const text of ['後來的成立', '後來的不成立', '加入為共有人', '申請人的物件成立，先前的一方失效', '先前的一方不受影響，也不會收到通知']) expect(html).toContain(text);
    expect(html.match(/type="radio"/g)).toHaveLength(3);
  });

  it('決定是一組選項：fieldset 加 legend，理由有 label 與 name，字數上限 500', () => {
    expect(html).toContain(`<fieldset id="${DECISION_FIELD_IDS.decision}"`);
    expect(html).toContain('<legend');
    expect(html).toContain('你的決定');
    expect(html).toContain(`for="${DECISION_FIELD_IDS.reason}"`);
    expect(html).toContain('name="conflict-reason"');
    expect(html).toContain('maxLength="500"');
  });

  it('還沒選決定時不出現不符的項目', () => {
    expect(html).not.toContain('不符的項目');
  });

  it('送出按鈕在不能送出時停用', () => {
    expect(html).toContain(DECISION_SUBMIT_TEXT);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[^]*送出決定/);
  });
});

describe('決定表單：後來的不成立', () => {
  it('要選不符的項目，三個選項都在', () => {
    const html = render({ form: form({ decision: 'later_rejected' }) });
    for (const text of ['不符的項目', '建號不符', '登記名義人不符', '兩者都不符']) expect(html).toContain(text);
    expect(html).toContain(`id="${DECISION_FIELD_IDS.basis}"`);
  });

  it('其他兩種決定沒有不符的項目', () => {
    for (const decision of ['later_prevails', 'coexist'] as const) expect(render({ form: form({ decision }) })).not.toContain('不符的項目');
  });
});

describe('決定表單：預覽回不能做', () => {
  const blocked = (blockCode: NonNullable<OwnershipConflictDecisionPreview['blockCode']>, decision: OwnershipConflictDecisionPreview['decision']) =>
    render({ form: form({ decision }), preview: ok(preview({ decision, allowed: false, blockCode, needsConfirmation: false })), canSubmit: false });

  it('draft_older_than_roster 顯示固定說明，送出按鈕停用，按鈕引用說明的 id', () => {
    const html = blocked('draft_older_than_roster', 'later_prevails');
    expect(html).toContain('這份謄本的列印日期沒有比平台已記錄的新，只能判定不成立。');
    expect(html).toContain('role="alert"');
    expect(html).toContain(`aria-describedby="${DECISION_BLOCK_ID}"`);
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it('coexist_roster_mismatch 顯示固定說明', () => {
    expect(blocked('coexist_roster_mismatch', 'coexist')).toContain('這份謄本的內容與平台已記錄的所有權部不同，或申請人的那一列已有人，不能加入為共有人。');
  });

  it('conflict_needs_reopen 顯示固定說明', () => {
    expect(blocked('conflict_needs_reopen', 'later_prevails')).toContain('個案開啟後情況已改變。請判定不成立，並請申請人重新送件。');
  });

  it('預覽是另一種決定的結果時不顯示（換決定後舊的說明不留著）', () => {
    const html = render({ form: form({ decision: 'coexist' }), preview: ok(preview({ decision: 'later_prevails', allowed: false, blockCode: 'draft_older_than_roster' })) });
    expect(html).not.toContain('只能判定不成立');
  });

  it('個案已決定時顯示已決定的說明', () => {
    expect(render({ form: form({ decision: 'coexist' }), preview: ok(preview({ decision: 'coexist', status: 'decided', allowed: false })) })).toContain('已經決定過');
  });
});

describe('決定表單：後來的成立', () => {
  it('顯示會失效的組織數與進行中的案件數，並說明送出時還要再確認一次', () => {
    const html = render({ form: form({ decision: 'later_prevails' }), preview: ok(preview()), canSubmit: true });
    expect(html).toContain('將使 2 個組織的所有權失效，這些組織有 5 個進行中的案件。');
    expect(html).toContain('送出時還要再確認一次。');
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
  });

  it('不需要確認的決定不顯示數字', () => {
    const html = render({ form: form({ decision: 'coexist' }), preview: ok(preview({ decision: 'coexist', needsConfirmation: false, lapsingOrgCount: 0, activeCaseCount: 0 })), canSubmit: true });
    expect(html).not.toContain('將使');
    expect(html).not.toContain(`id="${DECISION_BLOCK_ID}"`);
    expect(html).not.toContain('aria-describedby="conflict-block"');
  });
});

describe('決定表單：預覽的其他狀態', () => {
  it('預覽中顯示一句等待的文字，沒有說明文字', () => {
    const html = render({ form: form({ decision: 'coexist' }), preview: { kind: 'loading', decision: 'coexist' } });
    expect(html).toContain(PREVIEW_LOADING_TEXT);
    expect(html).not.toContain('role="alert"');
  });

  it('預覽失敗時顯示錯誤，按鈕停用', () => {
    const html = render({ form: form({ decision: 'coexist' }), preview: { kind: 'error', message: '網路發生問題。請檢查連線後再送出一次。' } });
    expect(html).toContain('網路發生問題');
    expect(html).toContain('role="alert"');
  });

  it('沒選決定時不顯示預覽區', () => {
    expect(hasPreviewAlert(form(), ok(preview()))).toBe(false);
    expect(render({ preview: ok(preview({ allowed: false, blockCode: 'conflict_needs_reopen' })) })).not.toContain('個案開啟後情況已改變');
  });
});

describe('決定表單：決定回 409 的說明', () => {
  it('三個錯誤碼各顯示自己的說明，表單的內容保留', () => {
    const state = form({ decision: 'later_prevails', reason: '我寫的理由' });
    for (const code of ['draft_older_than_roster', 'coexist_roster_mismatch', 'conflict_needs_reopen'] as const) {
      const html = render({ form: state, preview: ok(preview()), failure: blockExplanation(code), canSubmit: false });
      expect(html).toContain(blockExplanation(code));
      expect(html).toContain('我寫的理由');
      expect(html).toContain(`id="${DECISION_FAILURE_ID}"`);
      expect(html).toContain('role="alert"');
    }
  });

  it('送出按鈕引用失敗說明的 id', () => {
    expect(render({ form: form({ decision: 'coexist' }), failure: '失敗' })).toContain(`aria-describedby="${DECISION_FAILURE_ID}"`);
  });
});

describe('決定表單：欄位錯誤', () => {
  it('理由與不符的項目的錯誤用文字顯示，並用 aria-describedby 關聯', () => {
    const state = form({ decision: 'later_rejected' });
    const errors = validateConflictForm(state);
    const html = render({ form: state, errors });
    expect(html).toContain('請填決定的理由');
    expect(html).toContain('後來的不成立時，請選擇不符的項目');
    expect(html).toContain(`id="${DECISION_FIELD_IDS.reason}-error"`);
    expect(html).toMatch(new RegExp(`aria-describedby="[^"]*${DECISION_FIELD_IDS.reason}-error`));
    expect(html).toContain('aria-invalid="true"');
    expect(html).toMatch(new RegExp(`<fieldset id="${DECISION_FIELD_IDS.basis}"[^>]*aria-describedby="${DECISION_FIELD_IDS.basis}-error"`));
  });

  it('沒有錯誤時理由只引用說明文字', () => {
    const html = render({ form: form({ decision: 'coexist', reason: '理由' }) });
    expect(html).toContain(`aria-describedby="${DECISION_FIELD_IDS.reason}-hint"`);
    expect(html).not.toContain('aria-invalid');
  });
});
