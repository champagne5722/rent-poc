
// 點點簽 HTTP client：認證、token 快取與帶 token 的請求。細節見 docs/dottedsign-integration.md。
// 請求內容的翻譯在 signing-module/dottedsign-adapter.ts。
//
// 模式切換：設好 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET 即為 live，否則為 mock。
// 只有 signing-module/index.ts 用它選 adapter。

const CLIENT_ID = process.env.DOTTEDSIGN_CLIENT_ID;
const CLIENT_SECRET = process.env.DOTTEDSIGN_CLIENT_SECRET;
const SCOPES = 'sign_tasks.general.write sign_tasks.general.read sign_tasks.management.write sign_tasks.download.read';

export function isMockMode(): boolean {
  return !CLIENT_ID || !CLIENT_SECRET;
}

// DOTTEDSIGN_VERIFY_SIGNERS=1 是全域開關：開了才會把簽署人驗證設定（signing-module/verification.ts，ADR-0098）的驗證方式送給點點簽。
// 送哪些方式由設定決定，不是這個開關。Mock 與 sandbox 停用驗證，帶了會被拒絕，所以預設不送。判定不從金鑰字串推斷，由部署明確設定。
export function verifySignersEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.DOTTEDSIGN_VERIFY_SIGNERS === '1';
}

/** 接的是點點簽沙盒還是正式環境（#1445）。 */
export type DottedSignEnvironment = 'sandbox' | 'production';

const SANDBOX_API_BASE = 'https://api.sandbox.dottedsign.com';

// 接的是點點簽沙盒還是正式環境（#1445）：DOTTEDSIGN_API_BASE 沒設或是沙盒的網址時是沙盒，其他是正式環境。
// 沙盒每 24 小時只能建立 20 個任務，正式環境照方案的額度，所以額度查詢與額度用完的訊息依它分開。
export function dottedsignEnvironment(env: Record<string, string | undefined> = process.env): DottedSignEnvironment {
  const base = env.DOTTEDSIGN_API_BASE ?? SANDBOX_API_BASE;
  try {
    return new URL(base).hostname === new URL(SANDBOX_API_BASE).hostname ? 'sandbox' : 'production';
  } catch {
    return 'production';
  }
}

export function dsClientSecret(): string {
  return CLIENT_SECRET ?? '';
}

interface TokenCache {
  accessToken: string;
  expiresAt: number; // epoch ms
}
const globalForToken = globalThis as unknown as { __dsToken?: TokenCache };

type Env = Record<string, string | undefined>;

// 依傳入的 env 建立點點簽請求函式。網站用 process.env 的那一個（dsFetch）；種子（#973）用自己收到的 env，
// 這樣「是不是 live」的判斷與實際連線讀同一份環境變數。token 快取各函式各自一份，網站那一個放在 globalThis 撐過熱更新。
export function createDsFetch(env: Env, fetchImpl: typeof fetch = fetch, cache: { current?: TokenCache } = {}) {
  const apiBase = env.DOTTEDSIGN_API_BASE ?? SANDBOX_API_BASE;
  async function getAccessToken(): Promise<string> {
    const cached = cache.current;
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.accessToken;
    const res = await fetchImpl(`${apiBase}/v1/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: env.DOTTEDSIGN_CLIENT_ID,
        client_secret: env.DOTTEDSIGN_CLIENT_SECRET,
        scope: SCOPES,
      }),
    });
    if (!res.ok) throw new Error(`點點簽 token 取得失敗（${res.status}）：${await res.text()}`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    cache.current = { accessToken: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
    return json.access_token;
  }
  return async function dsRequest(path: string, init: RequestInit = {}): Promise<unknown> {
    const token = await getAccessToken();
    const res = await fetchImpl(`${apiBase}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) throw new Error(`點點簽 API ${path} 失敗（${res.status}）：${await res.text()}`);
    return res.json();
  };
}

// 網站用。token 快取放在 globalThis，與以前相同
const siteCache = {
  get current() {
    return globalForToken.__dsToken;
  },
  set current(value: TokenCache | undefined) {
    globalForToken.__dsToken = value;
  },
};
export const dsFetch = createDsFetch(process.env, (...args) => fetch(...args), siteCache);
