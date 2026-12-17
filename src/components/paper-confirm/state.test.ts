// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseView, type ConfirmationView } from './api';
import type { ScreenState } from './ConfirmScreen';
import { confirmReducer, initialState, type ConfirmAction } from './state';

// 確認頁的狀態轉移（MIL-250 畫面段乙）。

const VIEW = parseView({
  practice_name: '北辰租賃',
  document_name: '住宅租賃契約書',
  party_a: { title: '出租人', name: '林屋主' },
  party_b: { title: '承租人', name: '王小明' },
  property_address: '',
  signed_on: '2026-11-01',
  seat_title: '承租人',
  notice: { version: 'paper-notice-v1', paragraphs: ['告知'] },
  statement: { version: 'paper-statement-v1', text: '確認文字' },
}) as ConfirmationView;

const run = (actions: ConfirmAction[], from: ScreenState = initialState) => actions.reduce(confirmReducer, from);
const loaded: ConfirmAction = { type: 'loaded', load: { kind: 'ready', view: VIEW } };

describe('載入', () => {
  it('一開始是載入中', () => {
    expect(initialState).toEqual({ phase: 'loading' });
  });

  it('有效、無效、失敗各進對應的畫面', () => {
    expect(run([loaded])).toEqual({ phase: 'ready', view: VIEW, acknowledged: false, review: null });
    expect(run([{ type: 'loaded', load: { kind: 'invalid', message: '連結無效' } }])).toEqual({ phase: 'invalid', message: '連結無效' });
    expect(run([{ type: 'loaded', load: { kind: 'failed' } }])).toEqual({ phase: 'failed' });
  });
});

describe('勾選個資告知', () => {
  it('沒勾選時，按下兩個按鈕都沒有效果', () => {
    const state = run([loaded]);
    expect(run([{ type: 'start', answer: 'confirmed' }], state)).toBe(state);
    expect(run([{ type: 'start', answer: 'declined' }], state)).toBe(state);
  });

  it('勾選後能進入再確認一次，原因一開始是空的', () => {
    const state = run([loaded, { type: 'acknowledge', checked: true }, { type: 'start', answer: 'declined' }]);
    expect(state).toMatchObject({ phase: 'ready', acknowledged: true, review: { answer: 'declined', reason: '', submitting: false, error: null } });
  });

  it('取消勾選時，離開再確認一次的步驟', () => {
    const state = run([loaded, { type: 'acknowledge', checked: true }, { type: 'start', answer: 'confirmed' }, { type: 'acknowledge', checked: false }]);
    expect(state).toMatchObject({ acknowledged: false, review: null });
  });

  it('送出中不能取消勾選', () => {
    const state = run([loaded, { type: 'acknowledge', checked: true }, { type: 'start', answer: 'confirmed' }, { type: 'submitting' }]);
    expect(run([{ type: 'acknowledge', checked: false }], state)).toBe(state);
  });
});

describe('再確認一次', () => {
  const asking = run([loaded, { type: 'acknowledge', checked: true }, { type: 'start', answer: 'declined' }]);

  it('能填原因，返回後回到兩個按鈕，再進來時原因是空的', () => {
    const typed = run([{ type: 'reason', reason: '我沒簽' }], asking);
    expect(typed).toMatchObject({ review: { reason: '我沒簽' } });
    const back = run([{ type: 'back' }], typed);
    expect(back).toMatchObject({ acknowledged: true, review: null });
    expect(run([{ type: 'start', answer: 'declined' }], back)).toMatchObject({ review: { reason: '' } });
  });

  it('送出中不能返回，也不能改原因，也不能重複送出', () => {
    const sending = run([{ type: 'submitting' }], asking);
    expect(sending).toMatchObject({ review: { submitting: true } });
    expect(run([{ type: 'back' }], sending)).toBe(sending);
    expect(run([{ type: 'reason', reason: 'x' }], sending)).toBe(sending);
    expect(run([{ type: 'submitting' }], sending)).toBe(sending);
  });
});

describe('送出的結果', () => {
  const sending = run([loaded, { type: 'acknowledge', checked: true }, { type: 'start', answer: 'confirmed' }, { type: 'submitting' }]);

  it('成功：進入送出後的畫面，只有自己的結果', () => {
    expect(run([{ type: 'answered', result: { kind: 'done', outcome: 'confirmed' } }], sending)).toEqual({ phase: 'done', outcome: 'confirmed' });
  });

  it('連結已失效：進入無效連結的畫面', () => {
    expect(run([{ type: 'answered', result: { kind: 'invalid', message: '連結無效' } }], sending)).toEqual({ phase: 'invalid', message: '連結無效' });
  });

  it('500 與網路錯誤：留在再確認一次，顯示錯誤，能再按一次', () => {
    const failed = run([{ type: 'answered', result: { kind: 'retry', message: '稍後再按' } }], sending);
    expect(failed).toMatchObject({ phase: 'ready', review: { submitting: false, error: { kind: 'retry', message: '稍後再按' } } });
    const again = run([{ type: 'submitting' }], failed);
    expect(again).toMatchObject({ review: { submitting: true, error: null } });
  });

  it('409：留在再確認一次，顯示請重新整理', () => {
    const stale = run([{ type: 'answered', result: { kind: 'stale', message: '請重新整理' } }], sending);
    expect(stale).toMatchObject({ review: { submitting: false, error: { kind: 'stale', message: '請重新整理' } } });
  });
});

describe('不在有效畫面時，操作沒有效果', () => {
  it('載入中、無效、送出後都不處理操作', () => {
    const states: ScreenState[] = [initialState, { phase: 'invalid', message: 'x' }, { phase: 'done', outcome: 'declined' }];
    for (const state of states) {
      expect(run([{ type: 'acknowledge', checked: true }, { type: 'start', answer: 'confirmed' }, { type: 'submitting' }], state)).toEqual(state);
    }
  });
});
