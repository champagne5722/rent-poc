import { describe, expect, it } from 'vitest';
import { createDsFetch, verifySignersEnabled } from './dottedsign';

// 是否替簽署人送 email 驗證由環境變數決定，不從金鑰推斷（MIL-65）
describe('verifySignersEnabled', () => {
  it('DOTTEDSIGN_VERIFY_SIGNERS 設為 1 時啟用', () => {
    expect(verifySignersEnabled({ DOTTEDSIGN_VERIFY_SIGNERS: '1' })).toBe(true);
  });

  it('未設定時不啟用，即使有點點簽金鑰', () => {
    expect(verifySignersEnabled({ DOTTEDSIGN_CLIENT_ID: 'id', DOTTEDSIGN_CLIENT_SECRET: 'secret' })).toBe(false);
  });

  it.each(['', '0', 'true', 'yes'])('設為 %j 時不啟用，只認 1', (value) => {
    expect(verifySignersEnabled({ DOTTEDSIGN_VERIFY_SIGNERS: value })).toBe(false);
  });
});

// 種子的連線與「是不是 live」讀同一份 env（#973 審查）：createDsFetch 只讀傳入的 env，不讀 process.env
describe('createDsFetch', () => {
  it('用傳入的 env 取 token 與組請求，不讀 process.env', async () => {
    const calls: { url: string; body?: string; auth?: string }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      return new Response(JSON.stringify(url.endsWith('/v1/oauth/token') ? { access_token: 'tok', expires_in: 3600 } : { data: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    const request = createDsFetch({ DOTTEDSIGN_CLIENT_ID: 'env-id', DOTTEDSIGN_CLIENT_SECRET: 'env-secret', DOTTEDSIGN_API_BASE: 'https://ds.example' }, fakeFetch);
    await request('/v1/sign_tasks');
    await request('/v1/sign_tasks');
    expect(calls[0].url).toBe('https://ds.example/v1/oauth/token');
    expect(JSON.parse(calls[0].body!)).toMatchObject({ client_id: 'env-id', client_secret: 'env-secret' });
    expect(calls.filter((c) => c.url.endsWith('/oauth/token'))).toHaveLength(1);
    expect(calls[1]).toMatchObject({ url: 'https://ds.example/v1/sign_tasks', auth: 'Bearer tok' });
  });
});
