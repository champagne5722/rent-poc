import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clientSource, forwardedSourceAddress, normalizeSourceAddress } from './client-source';

// 守門：登入驗證碼的累計上限分來源計算（migration 0613）。對外的入口必須帶請求的來源，否則每個 email 自成一個來源，
// 同一個來源對許多 email 的上限就沒有作用。

const APP = join(__dirname, '..', '..', 'app');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('對外的登入入口', () => {
  it('src/app 裡呼叫 requestLoginCode 或 completeLogin 的檔案，一律經 loginDeps(request) 帶來源', () => {
    const callers = sourceFiles(APP).filter((f) => /\b(requestLoginCode|completeLogin)\(/.test(readFileSync(f, 'utf8')));
    expect(callers.map((f) => relative(APP, f).split(sep).join('/')).sort()).toEqual(['api/auth/otp/route.ts', 'api/auth/verify/route.ts']);
    for (const file of callers) expect(readFileSync(file, 'utf8'), file).toMatch(/loginDeps\(request\)/);
  });
});

describe('來源的辨識', () => {
  it('只認 X-Forwarded-For 的最後一段', () => {
    expect(forwardedSourceAddress('10.0.0.1, 203.0.113.9')).toBe('203.0.113.9');
    expect(forwardedSourceAddress(' 203.0.113.9 ')).toBe('203.0.113.9');
    expect(forwardedSourceAddress('')).toBeNull();
    expect(forwardedSourceAddress(null)).toBeNull();
    expect(clientSource('1.1.1.1, 203.0.113.9', 's')).toBe(clientSource('8.8.8.8,203.0.113.9', 's'));
    expect(clientSource('203.0.113.9', 's')).not.toBe(clientSource('203.0.113.10', 's'));
  });

  it('存的是 64 個十六進位字元的雜湊，不是位址；金鑰不同雜湊就不同', () => {
    expect(clientSource('203.0.113.9', 's')).toMatch(/^[0-9a-f]{64}$/);
    expect(clientSource('203.0.113.9', 's')).not.toBe(clientSource('203.0.113.9', 't'));
    expect(clientSource(null, 's')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('IPv6 只取前 64 位元；帶埠號與方括號的寫法算同一個位址', () => {
    expect(normalizeSourceAddress('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(normalizeSourceAddress('2001:DB8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(normalizeSourceAddress('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(normalizeSourceAddress('[2001:db8:1:2::9]:443')).toBe('2001:db8:1:2::/64');
    expect(normalizeSourceAddress('::1')).toBe('0:0:0:0::/64');
    expect(normalizeSourceAddress('203.0.113.9:51234')).toBe('203.0.113.9');
    expect(normalizeSourceAddress('2001:db8:1:3::1')).not.toBe(normalizeSourceAddress('2001:db8:1:2::1'));
  });
});
