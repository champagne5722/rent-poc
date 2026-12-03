import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogSmsChannel, SMS_FAILURE_TEST_PHONE } from './log-sms';
import { normalizeTaiwanMobile } from './phone';
import { recentLoggedSms, sendSms, setSmsChannel, smsChannelEnabled } from './index';
import { installTestSmsChannel } from './test-kit';
import { toVerifySource } from '../signing-module/verification';

const PHONE = '+886912345678';
const SECRET_BODY = '請至 https://example.test/c/abc 確認';

afterEach(() => {
  setSmsChannel(undefined);
  vi.restoreAllMocks();
});

describe('簡訊通道：記錄用 adapter', () => {
  it('傳送成功回通道已接受，內容出現在最近清單，新的在前', async () => {
    const ch = createLogSmsChannel();
    const a = await ch.send({ to: PHONE, text: '第一則' });
    const b = await ch.send({ to: PHONE, text: '第二則' });
    expect(a.status).toBe('accepted');
    expect(JSON.stringify(a)).not.toContain('第一則');
    expect(ch.recent().map((s) => s.text)).toEqual(['第二則', '第一則']);
    expect(a.status === 'accepted' && b.status === 'accepted' && a.id !== b.id).toBe(true);
  });

  it('保留的測試號碼回失敗加原因碼，不留紀錄；其餘號碼成功', async () => {
    const ch = createLogSmsChannel();
    expect(await ch.send({ to: SMS_FAILURE_TEST_PHONE, text: 'x' })).toEqual({ status: 'failed', reason: 'rejected' });
    expect(ch.recent()).toEqual([]);
    expect((await ch.send({ to: '+886911111111', text: 'x' })).status).toBe('accepted');
  });

  it('拒絕不合格的輸入，錯誤訊息不帶號碼與內文', async () => {
    const ch = createLogSmsChannel();
    await expect(ch.send({ to: '0912345678', text: SECRET_BODY })).rejects.toThrow(/正規化/);
    await expect(ch.send({ to: PHONE, text: '  ' })).rejects.toThrow(/不得為空/);
    await ch.send({ to: PHONE, text: 'a' }).catch(() => undefined);
    const err = await ch.send({ to: '+85212345678', text: SECRET_BODY }).catch((e: Error) => e);
    expect((err as Error).message).not.toContain('85212345678');
    expect((err as Error).message).not.toContain('example.test');
  });

  it('超過容量時丟掉最舊的', async () => {
    const ch = createLogSmsChannel({ capacity: 2 });
    for (const t of ['1', '2', '3']) await ch.send({ to: PHONE, text: t });
    expect(ch.recent().map((s) => s.text)).toEqual(['3', '2']);
  });

  it('不寫任何日誌', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    await createLogSmsChannel().send({ to: PHONE, text: SECRET_BODY });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

describe('簡訊通道：啟用設定', () => {
  it('非正式環境預設啟用，正式環境預設停用', () => {
    expect(smsChannelEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(smsChannelEnabled({ NODE_ENV: 'test' })).toBe(true);
    expect(smsChannelEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(smsChannelEnabled({ NODE_ENV: 'production', SMS_CHANNEL_ENABLED: 'true' })).toBe(true);
    expect(smsChannelEnabled({ NODE_ENV: 'development', SMS_CHANNEL_ENABLED: 'false' })).toBe(false);
  });

  it('寫錯的值丟例外（失敗封閉）', () => {
    expect(() => smsChannelEnabled({ SMS_CHANNEL_ENABLED: 'yes' })).toThrow(/true 或 false/);
  });

  it('通道停用時回失敗加通道停用，不呼叫 adapter', async () => {
    const { channel, restore } = installTestSmsChannel();
    expect(await sendSms({ to: PHONE, text: 'x' }, { NODE_ENV: 'production' })).toEqual({ status: 'failed', reason: 'channel_disabled' });
    expect(channel.recent()).toEqual([]);
    restore();
  });

  it('通道啟用時經 adapter 傳送', async () => {
    const { channel, restore } = installTestSmsChannel();
    const res = await sendSms({ to: PHONE, text: 'hi' }, { NODE_ENV: 'development' });
    expect(res.status).toBe('accepted');
    expect(channel.recent()).toHaveLength(1);
    restore();
  });
});

describe('示範頁的資料來源', () => {
  it('正式環境沒明確啟用時回 null（頁面回找不到）', () => {
    expect(recentLoggedSms({ NODE_ENV: 'production' })).toBeNull();
  });

  it('非正式環境回清單，包含剛傳的簡訊', async () => {
    const env = { NODE_ENV: 'development' };
    await sendSms({ to: '+886922222222', text: '示範頁可見' }, env);
    expect(recentLoggedSms(env)?.some((s) => s.text === '示範頁可見')).toBe(true);
  });

  it('adapter 被換掉時回 null', () => {
    setSmsChannel({ send: async () => ({ status: 'accepted', id: 'x' }) });
    expect(recentLoggedSms({ NODE_ENV: 'development' })).toBeNull();
  });
});

describe('台灣手機號碼正規化', () => {
  it.each([
    ['0912345678', '+886912345678'],
    ['0912-345-678', '+886912345678'],
    ['0912 345 678', '+886912345678'],
    ['+886912345678', '+886912345678'],
    ['+886 912 345 678', '+886912345678'],
  ])('接受 %s', (input, expected) => {
    expect(normalizeTaiwanMobile(input)).toBe(expected);
  });

  it.each(['', '0212345678', '091234567', '09123456789', '+8860912345678', '+85212345678', '+14155550123', '0812345678', 'abc', '8869123456789'])(
    '拒絕 %s',
    (input) => {
      expect(normalizeTaiwanMobile(input)).toBeNull();
    },
  );

  it('正規化結果能直接轉成點點簽的 verify_source', () => {
    const n = normalizeTaiwanMobile('0912-345-678');
    expect(n && toVerifySource(n)).toBe('+886912345678');
  });
});
