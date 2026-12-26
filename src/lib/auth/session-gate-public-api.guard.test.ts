import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideSessionGate, isSessionExemptPath } from './session-gate';

// 守門測試（#1687）：公開連結底下的每一支 API 都必須在免登入規則內。
// 從 src/app/api 的檔案清單讀出，不手寫路徑，所以新增 API 漏列在 session-gate.ts 時這條會失敗。
// 公開連結的對方沒有帳號，漏列會讓沒有登入的人得到 401（#1687 的補填連結就是這樣壞掉）。

const API_ROOT = path.join(process.cwd(), 'src/app/api');
const PUBLIC_LINK_ROOTS = ['paper-confirm/[code]', 'proxy-confirm/[code]', 'sublease-consent/[code]', 'mandate-requests/link/[code]'];

// 唯一的例外：綁定要登入（業者帳號把申請綁到自己的組織），所以不免登入，而且必須仍被擋下。
const REQUIRES_SESSION = new Set(['mandate-requests/link/[code]/claim']);

function routeDirs(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    const entries = readdirSync(path.join(API_ROOT, dir), { withFileTypes: true });
    if (entries.some((e) => e.isFile() && e.name === 'route.ts')) out.push(dir);
    for (const e of entries) if (e.isDirectory()) walk(path.join(dir, e.name));
  };
  walk(rel);
  return out;
}

const ALL = PUBLIC_LINK_ROOTS.flatMap(routeDirs);
const toUrl = (dir: string) => `/api/${dir.replace('[code]', 'A'.repeat(43))}`;

describe('公開連結的 API 都在免登入規則內', () => {
  it('讀得到檔案清單（避免清單是空的而白白通過）', () => {
    expect(ALL.length).toBeGreaterThanOrEqual(12);
    expect(ALL).toContain('proxy-confirm/[code]/contact');
  });

  it.each(ALL.filter((d) => !REQUIRES_SESSION.has(d)))('%s 沒有登入也放行', (dir) => {
    expect(isSessionExemptPath(toUrl(dir))).toBe(true);
    expect(decideSessionGate({ pathname: toUrl(dir), hasSessionCookie: false })).toBe('allow');
  });

  it.each([...REQUIRES_SESSION])('%s 要登入，沒有登入仍被擋', (dir) => {
    expect(ALL).toContain(dir);
    expect(decideSessionGate({ pathname: toUrl(dir), hasSessionCookie: false })).toBe('unauthorized');
  });
});
