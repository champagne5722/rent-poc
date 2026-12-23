import { describe, expect, it } from 'vitest';
import { maskEmail } from './mask-email';

describe('maskEmail', () => {
  it('保留第一個字元與網域', () => {
    expect(maskEmail('chen.yijun@example.com')).toBe('c***@example.com');
  });
  it('沒有網域的字串只留第一個字元；空字串不丟例外', () => {
    expect(maskEmail('abc')).toBe('a***');
    expect(maskEmail('')).toBe('***');
  });
});
