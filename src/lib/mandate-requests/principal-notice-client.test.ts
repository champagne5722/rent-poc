import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTICE_STALE_TEXT } from '../labels/consent-notice-labels';
import { decideNotice, loadNotice } from './principal-notice-client';
import { NOTICE_SAVE_FAILED_TEXT } from './principal-notice';

const reply = (status: number, json: unknown) => vi.fn().mockResolvedValue({ status, ok: status >= 200 && status < 300, json: async () => json });
const state = { notice_type: 'principal', version: 4, title: '告知', text: '全文\n第二行', agreed: false };

afterEach(() => vi.unstubAllGlobals());

describe('讀告知', () => {
  it('成功回狀態；形狀不對或網路失敗回 null', async () => {
    const ok = reply(200, { data: state });
    vi.stubGlobal('fetch', ok);
    expect(await loadNotice('r/1')).toEqual(state);
    expect(ok).toHaveBeenCalledWith('/api/mandate-requests/r%2F1/principal-notice');
    vi.stubGlobal('fetch', reply(200, { data: { title: 1 } }));
    expect(await loadNotice('r1')).toBeNull();
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await loadNotice('r1')).toBeNull();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await loadNotice('r1')).toBeNull();
  });
});

describe('對告知表態', () => {
  it('沒有版本不送；成功回新狀態；版本過期要重讀；失敗用伺服端訊息或預設', async () => {
    const none = vi.fn();
    vi.stubGlobal('fetch', none);
    expect(await decideNotice('r1', 'agree', undefined)).toBeNull();
    expect(none).not.toHaveBeenCalled();
    const ok = reply(200, { data: { ...state, agreed: true } });
    vi.stubGlobal('fetch', ok);
    expect(await decideNotice('r1', 'object', 4)).toEqual({ kind: 'ok', state: { ...state, agreed: true } });
    expect(ok).toHaveBeenCalledWith('/api/mandate-requests/r1/principal-notice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'object', version: 4 }) });
    vi.stubGlobal('fetch', reply(409, { code: 'notice_stale' }));
    expect(await decideNotice('r1', 'agree', 4)).toEqual({ kind: 'stale', message: NOTICE_STALE_TEXT });
    vi.stubGlobal('fetch', reply(403, { error: '只有送出者能表態' }));
    expect(await decideNotice('r1', 'agree', 4)).toEqual({ kind: 'failed', message: '只有送出者能表態。' });
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await decideNotice('r1', 'agree', 4)).toEqual({ kind: 'failed', message: '表態失敗。請稍後再按一次。' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await decideNotice('r1', 'agree', 4)).toEqual({ kind: 'failed', message: NOTICE_SAVE_FAILED_TEXT });
  });
});
