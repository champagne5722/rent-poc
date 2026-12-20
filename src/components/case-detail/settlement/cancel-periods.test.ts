// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelPeriods, getTerminationDate } from './cancel-periods-api';
import { cancelPeriodsErrorText, CANCEL_PERIODS_TEXT, terminationDateOf } from './cancel-periods';
import { CancelPeriodsView, type CancelPeriodsViewProps } from './CaseCancelPeriods';

// 取消終止日之後的應收期別（#1043，R14）：何時出現、確認文字、錯誤、API 形狀。

afterEach(() => vi.unstubAllGlobals());
const mockFetch = (status: number, body: unknown) => {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
};

describe('terminationDateOf', () => {
  it('提前終止：取終止日', () => {
    expect(terminationDateOf([{ type: 'move_out_started', payload: { endReason: 'early_termination', terminationDate: '2026-12-10' } }])).toBe('2026-12-10');
  });
  it('到期、沒填結束原因、沒有事件：null', () => {
    expect(terminationDateOf([{ type: 'move_out_started', payload: { endReason: 'expiry' } }])).toBeNull();
    expect(terminationDateOf([{ type: 'move_out_started', payload: { endReason: null } }])).toBeNull();
    expect(terminationDateOf([])).toBeNull();
  });
  it('發起兩次（取消後重新發起）：取最新的一筆', () => {
    expect(
      terminationDateOf([
        { type: 'move_out_started', occurredAt: '2026-12-01T00:00:00Z', payload: { endReason: 'early_termination', terminationDate: '2026-12-10' } },
        { type: 'move_out_started', occurredAt: '2026-12-05T00:00:00Z', payload: { endReason: 'expiry' } },
      ]),
    ).toBeNull();
  });
});

describe('錯誤文字', () => {
  it('out_of_term：寫出租期起訖', () => {
    expect(cancelPeriodsErrorText('out_of_term', 'x', { termStart: '2026-11-01', termEnd: '2027-01-31' })).toBe('終止日不在租期內。租期是 2026-11-01 至 2027-01-31。');
  });
  it('其他：伺服器訊息，沒有時用通用文字', () => {
    expect(cancelPeriodsErrorText('wrong_state', '案件不在結算中，不能取消應收期別', {})).toBe('案件不在結算中，不能取消應收期別');
    expect(cancelPeriodsErrorText(null, undefined, {})).toBe(CANCEL_PERIODS_TEXT.genericError);
  });
});

describe('API', () => {
  it('POST cancel-periods，本文帶終止日；成功回被取消的期別', async () => {
    const fn = mockFetch(200, { data: { cancelledPeriods: ['2027-01'] } });
    expect(await cancelPeriods('C1', '2026-12-10')).toEqual({ ok: true, cancelledPeriods: ['2027-01'] });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/cases/C1/ledger/cancel-periods');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ terminationDate: '2026-12-10' });
  });
  it('400 out_of_term：訊息帶租期起訖', async () => {
    mockFetch(400, { error: 'x', code: 'out_of_term', termStart: '2026-11-01', termEnd: '2027-01-31' });
    expect(await cancelPeriods('C1', '2030-01-01')).toMatchObject({ ok: false, status: 400, code: 'out_of_term', message: '終止日不在租期內。租期是 2026-11-01 至 2027-01-31。' });
  });
  it('網路失敗：status 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('x'))));
    expect(await cancelPeriods('C1', '2026-12-10')).toMatchObject({ ok: false, status: 0 });
  });
  it('讀終止日：GET /api/cases/[id] 的事件', async () => {
    mockFetch(200, { data: { events: [{ type: 'move_out_started', payload: { endReason: 'early_termination', terminationDate: '2026-12-10' } }] } });
    expect(await getTerminationDate('C1')).toBe('2026-12-10');
    mockFetch(404, { error: 'x' });
    expect(await getTerminationDate('C1')).toBeNull();
  });
});

describe('畫面', () => {
  const view = (over: Partial<CancelPeriodsViewProps> = {}) =>
    renderToStaticMarkup(createElement(CancelPeriodsView, { terminationDate: '2026-12-10', busy: false, notice: null, failure: null, confirmOpen: false, onAsk: () => undefined, onClose: () => undefined, onConfirm: () => undefined, ...over }));

  it('有按鈕與終止日；確認視窗在按下之前不出現', () => {
    const html = view();
    expect(html).toMatch(/<button[^>]*>取消應收期別<\/button>/);
    expect(html).toContain('終止日是 2026-12-10');
    expect(html).not.toContain('role="alertdialog"');
  });
  it('確認視窗寫明取消不能復原（視窗在按下後才掛載，這裡檢查文字）', () => {
    expect(CANCEL_PERIODS_TEXT.confirmBody('2026-12-10')).toContain('取消後不能復原');
    expect(CANCEL_PERIODS_TEXT.confirmBody('2026-12-10')).toContain('2026-12-10');
    expect(CANCEL_PERIODS_TEXT.confirmOk).toBe('確認取消');
  });
  it('失敗與成功的文字', () => {
    expect(view({ failure: '終止日不在租期內。租期是 2026-11-01 至 2027-01-31。' })).toContain('租期是 2026-11-01 至 2027-01-31');
    expect(view({ notice: CANCEL_PERIODS_TEXT.done(['2027-01']) })).toContain('已取消 1 期應收期別：2027-01');
  });
});
