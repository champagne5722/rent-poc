// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseContactView, parseView, type ProxyConfirmView } from './api';
import { apiData, contactApiData } from './fixtures';
import type { ScreenState } from './ProxyConfirmScreen';
import { confirmReducer, contactIssues, initialState, trimmedContact, type ConfirmAction } from './state';

// 代辦申請確認頁的狀態轉移（MIL-258 畫面段乙）。

const VIEW = parseView(apiData()) as ProxyConfirmView;

const run = (actions: ConfirmAction[], from: ScreenState = initialState) => actions.reduce(confirmReducer, from);
const loaded: ConfirmAction = { type: 'loaded', load: { kind: 'ready', view: VIEW } };
const FRESH: ScreenState = {
  phase: 'ready',
  view: VIEW,
  consented: false,
  step: 'choose',
  submitting: false,
  error: null,
  updated: false,
  contact: { registeredAddress: '', mailingAddress: '', phone: '' },
  contactErrors: {},
};

describe('載入', () => {
  it('一開始是載入中', () => {
    expect(initialState).toEqual({ phase: 'loading' });
  });

  it('有效、無效、失敗各進對應的畫面', () => {
    expect(run([loaded])).toEqual(FRESH);
    expect(run([{ type: 'loaded', load: { kind: 'invalid', message: '連結無效' } }])).toEqual({ phase: 'invalid', message: '連結無效' });
    expect(run([{ type: 'loaded', load: { kind: 'failed' } }])).toEqual({ phase: 'failed' });
  });
});

describe('勾選同意句', () => {
  it('沒勾選時，不能送出確認', () => {
    const state = run([loaded]);
    expect(run([{ type: 'submitting', answer: 'confirmed' }], state)).toBe(state);
  });

  it('勾選後能送出確認，取消勾選後又不能', () => {
    const checked = run([loaded, { type: 'consent', checked: true }]);
    expect(checked).toMatchObject({ consented: true });
    expect(run([{ type: 'submitting', answer: 'confirmed' }], checked)).toMatchObject({ submitting: true });
    const unchecked = run([{ type: 'consent', checked: false }], checked);
    expect(run([{ type: 'submitting', answer: 'confirmed' }], unchecked)).toBe(unchecked);
  });

  it('送出中不能改勾選', () => {
    const sending = run([loaded, { type: 'consent', checked: true }, { type: 'submitting', answer: 'confirmed' }]);
    expect(run([{ type: 'consent', checked: false }], sending)).toBe(sending);
  });

  it('連按兩下不會送出兩次', () => {
    const sending = run([loaded, { type: 'consent', checked: true }, { type: 'submitting', answer: 'confirmed' }]);
    expect(run([{ type: 'submitting', answer: 'confirmed' }], sending)).toBe(sending);
  });
});

describe('否認：頁面內的第二步', () => {
  it('不需要勾選就能進第二步', () => {
    expect(run([loaded, { type: 'startDecline' }])).toMatchObject({ step: 'decline', consented: false });
  });

  it('還沒進第二步就不能送出否認', () => {
    const state = run([loaded]);
    expect(run([{ type: 'submitting', answer: 'declined' }], state)).toBe(state);
  });

  it('第二步能送出否認，也能回上一步', () => {
    const second = run([loaded, { type: 'startDecline' }]);
    expect(run([{ type: 'submitting', answer: 'declined' }], second)).toMatchObject({ submitting: true, step: 'decline' });
    expect(run([{ type: 'back' }], second)).toEqual(FRESH);
  });

  it('第二步不能送出確認', () => {
    const second = run([loaded, { type: 'consent', checked: true }, { type: 'startDecline' }]);
    expect(run([{ type: 'submitting', answer: 'confirmed' }], second)).toBe(second);
  });

  it('送出中不能返回，也不能重複進第二步', () => {
    const sending = run([loaded, { type: 'startDecline' }, { type: 'submitting', answer: 'declined' }]);
    expect(run([{ type: 'back' }], sending)).toBe(sending);
    expect(run([{ type: 'startDecline' }], sending)).toBe(sending);
  });
});

describe('送出的結果', () => {
  const confirming = run([loaded, { type: 'consent', checked: true }, { type: 'submitting', answer: 'confirmed' }]);
  const declining = run([loaded, { type: 'startDecline' }, { type: 'submitting', answer: 'declined' }]);

  it('成功：進送出後的畫面，確認與否認各一個', () => {
    expect(run([{ type: 'answered', result: { kind: 'done', outcome: 'confirmed' } }], confirming)).toEqual({ phase: 'done', outcome: 'confirmed' });
    expect(run([{ type: 'answered', result: { kind: 'done', outcome: 'declined' } }], declining)).toEqual({ phase: 'done', outcome: 'declined' });
  });

  it('連結失效：進無效畫面，與載入時發現的畫面相同', () => {
    expect(run([{ type: 'answered', result: { kind: 'invalid', message: '連結無效' } }], confirming)).toEqual({ phase: 'invalid', message: '連結無效' });
  });

  it('422 與 503：留在原畫面，顯示訊息，能再按一次，勾選保留', () => {
    const failed = run([{ type: 'answered', result: { kind: 'retry', message: '暫時無法完成確認' } }], confirming);
    expect(failed).toMatchObject({ phase: 'ready', submitting: false, consented: true, step: 'choose', error: { message: '暫時無法完成確認' } });
    expect(run([{ type: 'submitting', answer: 'confirmed' }], failed)).toMatchObject({ submitting: true, error: null });
  });

  it('否認時的暫時失敗：留在第二步', () => {
    const failed = run([{ type: 'answered', result: { kind: 'retry', message: '稍後再按' } }], declining);
    expect(failed).toMatchObject({ step: 'decline', submitting: false, error: { message: '稍後再按' } });
  });

  it('409：先留在送出中，等重新讀取', () => {
    expect(run([{ type: 'answered', result: { kind: 'stale' } }], confirming)).toBe(confirming);
  });

  it('409 之後重新讀取：勾選清空，顯示請對方再讀的提示', () => {
    const next = run([{ type: 'reloaded', load: { kind: 'ready', view: VIEW } }], confirming);
    expect(next).toEqual({ ...FRESH, updated: true });
  });

  it('409 之後重新讀到無效或失敗：進對應的畫面', () => {
    expect(run([{ type: 'reloaded', load: { kind: 'invalid', message: '連結無效' } }], confirming)).toEqual({ phase: 'invalid', message: '連結無效' });
    expect(run([{ type: 'reloaded', load: { kind: 'failed' } }], confirming)).toEqual({ phase: 'failed' });
  });

  it('不在送出中時，收到結果不會改變畫面', () => {
    const idle = run([loaded]);
    expect(run([{ type: 'answered', result: { kind: 'done', outcome: 'confirmed' } }], idle)).toBe(idle);
    expect(run([{ type: 'reloaded', load: { kind: 'failed' } }], idle)).toBe(idle);
  });

  it('重新讀取後再送出，提示會清掉', () => {
    const next = run([{ type: 'reloaded', load: { kind: 'ready', view: VIEW } }, { type: 'consent', checked: true }, { type: 'submitting', answer: 'confirmed' }], confirming);
    expect(next).toMatchObject({ updated: false, submitting: true });
  });
});

describe('其他畫面', () => {
  it('不是有效畫面時，動作都沒有效果', () => {
    for (const state of [initialState, { phase: 'invalid', message: 'x' }, { phase: 'failed' }, { phase: 'done', outcome: 'confirmed' }] as ScreenState[]) {
      expect(run([{ type: 'consent', checked: true }, { type: 'startDecline' }, { type: 'back' }, { type: 'submitting', answer: 'confirmed' }], state)).toBe(state);
    }
  });
});

describe('屋主填三項（MIL-265）', () => {
  const FILLED = { registeredAddress: '台北市某路 1 號', mailingAddress: '台北市某路 2 號', phone: '0912-345-678' };

  it('輸入欄位會更新值，並清掉那一欄的錯誤', () => {
    const state = run([loaded, { type: 'contactInvalid', errors: { phone: '聯絡電話格式有誤' } }, { type: 'contact', key: 'phone', value: '0912' }]);
    expect(state).toMatchObject({ contact: { phone: '0912' } });
    expect((state as { contactErrors: Record<string, unknown> }).contactErrors.phone).toBeUndefined();
  });

  it('離開欄位時檢查這一欄：不合格顯示錯誤，合格清掉錯誤，不影響其他欄', () => {
    const typed = run([loaded, { type: 'contact', key: 'phone', value: 'abc' }, { type: 'contactBlur', key: 'phone' }]);
    expect((typed as { contactErrors: Record<string, unknown> }).contactErrors).toEqual({ phone: '聯絡電話格式有誤' });
    const fixed = run([{ type: 'contact', key: 'phone', value: '0912-345-678' }, { type: 'contactBlur', key: 'phone' }], typed);
    expect((fixed as { contactErrors: Record<string, unknown> }).contactErrors.phone).toBeUndefined();
    expect(Object.keys((fixed as { contactErrors: object }).contactErrors).filter((k) => (fixed as { contactErrors: Record<string, unknown> }).contactErrors[k])).toEqual([]);
  });

  it('送出中不能改欄位', () => {
    const sending = run([loaded, { type: 'consent', checked: true }, { type: 'submitting', answer: 'confirmed' }]);
    expect(run([{ type: 'contact', key: 'phone', value: '1' }], sending)).toBe(sending);
  });

  it('檢查規則與委託人本人登入填寫相同：空白、電話格式、地址過長', () => {
    expect(contactIssues(FILLED)).toEqual({});
    expect(Object.keys(contactIssues({ registeredAddress: ' ', mailingAddress: '', phone: '' })).sort()).toEqual(['mailingAddress', 'phone', 'registeredAddress']);
    expect(contactIssues({ ...FILLED, phone: 'abc' })).toHaveProperty('phone');
    expect(contactIssues({ ...FILLED, registeredAddress: '路'.repeat(201) })).toHaveProperty('registeredAddress');
  });

  it('送出的值前後空白去掉', () => {
    expect(trimmedContact({ registeredAddress: ' a ', mailingAddress: ' b', phone: 'c ' })).toEqual({ registeredAddress: 'a', mailingAddress: 'b', phone: 'c' });
  });
});

describe('補填頁（MIL-265）', () => {
  const contactView = parseContactView(contactApiData())!;
  const contactLoaded: ConfirmAction = { type: 'loaded', load: { kind: 'contact', view: contactView } };

  const consented: ConfirmAction[] = [contactLoaded, { type: 'consent', checked: true }];

  it('讀到補填連結進補填頁，還沒勾選同意句', () => {
    expect(run([contactLoaded])).toMatchObject({ phase: 'contact', submitting: false, error: null, consented: false });
  });

  it('沒勾選同意句時不能送出，勾選後能送出，取消勾選後又不能', () => {
    const fresh = run([contactLoaded]);
    expect(run([{ type: 'submittingContact' }], fresh)).toBe(fresh);
    const checked = run(consented);
    expect(run([{ type: 'submittingContact' }], checked)).toMatchObject({ submitting: true });
    const unchecked = run([{ type: 'consent', checked: false }], checked);
    expect(run([{ type: 'submittingContact' }], unchecked)).toBe(unchecked);
  });

  it('告知版本過期（409）：重新讀取後勾選清空，顯示提示', () => {
    const sending = run([...consented, { type: 'submittingContact' }]);
    expect(run([{ type: 'answeredContact', result: { kind: 'stale' } }], sending)).toBe(sending);
    expect(run([{ type: 'reloaded', load: { kind: 'contact', view: contactView } }], sending)).toMatchObject({ phase: 'contact', consented: false, updated: true, submitting: false });
  });

  it('送出成功進完成畫面，連結無效進無效畫面，暫時失敗留在頁面並保留輸入', () => {
    const typed = run([...consented, { type: 'contact', key: 'phone', value: '0912-345-678' }, { type: 'submittingContact' }]);
    expect(typed).toMatchObject({ submitting: true });
    expect(run([{ type: 'answeredContact', result: { kind: 'done' } }], typed)).toEqual({ phase: 'done', outcome: 'filled' });
    expect(run([{ type: 'answeredContact', result: { kind: 'invalid', message: '連結無效' } }], typed)).toEqual({ phase: 'invalid', message: '連結無效' });
    expect(run([{ type: 'answeredContact', result: { kind: 'retry', message: '稍後再按' } }], typed)).toMatchObject({
      phase: 'contact',
      submitting: false,
      contact: { phone: '0912-345-678' },
      error: { message: '稍後再按' },
    });
  });

  it('連按兩下不會送出兩次', () => {
    const sending = run([...consented, { type: 'submittingContact' }]);
    expect(run([{ type: 'submittingContact' }], sending)).toBe(sending);
  });
});
