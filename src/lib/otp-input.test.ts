import { describe, expect, it } from 'vitest';
import { normalizeOtpInput } from './otp-input';

describe('normalizeOtpInput', () => {
  it('只留數字', () => {
    expect(normalizeOtpInput('123456', 6)).toBe('123456');
    expect(normalizeOtpInput('12a3b', 6)).toBe('123');
  });

  it('貼上帶分隔的內容：先去掉非數字', () => {
    expect(normalizeOtpInput('123 456', 6)).toBe('123456');
    expect(normalizeOtpInput('123-456', 6)).toBe('123456');
    expect(normalizeOtpInput(' 123456\n', 6)).toBe('123456');
  });

  it('清理之後才截斷，不是之前：分隔符不佔名額', () => {
    expect(normalizeOtpInput('1-2-3-4-5-6-7-8', 6)).toBe('123456');
    expect(normalizeOtpInput('1234567', 6)).toBe('123456');
  });

  it('全形數字轉成半形', () => {
    expect(normalizeOtpInput('１２３４５６', 6)).toBe('123456');
    expect(normalizeOtpInput('１２３ 456', 6)).toBe('123456');
  });

  it('空字串與沒有數字的內容回空字串', () => {
    expect(normalizeOtpInput('', 6)).toBe('');
    expect(normalizeOtpInput('abc-', 6)).toBe('');
  });
});
