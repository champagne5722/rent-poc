// 點點簽 HTTP client：認證、token 快取與帶 token 的請求。細節見 docs/dottedsign-integration.md。
// 請求內容的翻譯在 signing-module/dottedsign-adapter.ts。
//
// 模式切換：設好 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET 即為 live，否則為 mock。
// 只有 signing-module/index.ts 用它選 adapter。

const API_BASE = process.env.DOTTEDSIGN_API_BASE ?? 'https://api.sandbox.dottedsign.com';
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

export function dsClientSecret(): string {
  return CLIENT_SECRET ?? '';
}

interface TokenCache {
  accessToken: string;
  expiresAt: number; // epoch ms
}
const globalForToken = globalThis as unknown as { __dsToken?: TokenCache };

async function getAccessToken(): Promise<string> {
  const cached = globalForToken.__dsToken;
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.accessToken;

  const res = await fetch(`${API_BASE}/v1/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      scope: SCOPES,
    }),
  });
  if (!res.ok) throw new Error(`點點簽 token 取得失敗（${res.status}）：${await res.text()}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  globalForToken.__dsToken = {
    accessToken: json.access_token,
    expiresAt: Date.now() + json.expires_in * 1000,
  };
  return json.access_token;
}

export async function dsFetch(path: string, init: RequestInit = {}): Promise<unknown> {
  const token = await getAccessToken();
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`點點簽 API ${path} 失敗（${res.status}）：${await res.text()}`);
  return res.json();
}
