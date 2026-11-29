import { describe, expect, it } from 'vitest';
import { safeEvidenceName, sniffEvidenceType } from './evidence-file';

describe('sniffEvidenceType', () => {
  it('認得 PDF、JPEG、PNG 的檔頭', () => {
    expect(sniffEvidenceType(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]))).toBe('application/pdf');
    expect(sniffEvidenceType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffEvidenceType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toBe('image/png');
  });

  it('其他檔案、空檔與只有部分檔頭的檔案回 null', () => {
    expect(sniffEvidenceType(new TextEncoder().encode('<html></html>'))).toBeNull();
    expect(sniffEvidenceType(new Uint8Array([]))).toBeNull();
    expect(sniffEvidenceType(new Uint8Array([0x25, 0x50, 0x44]))).toBeNull();
  });
});

describe('safeEvidenceName', () => {
  it.each([
    ['匯款單.pdf', '匯款單.pdf'],
    ['C:\\Users\\a\\匯款單.pdf', '匯款單.pdf'],
    ['../../etc/passwd', 'passwd'],
    ['a\u0000b\nc.png', 'abc.png'],
    ['   ', 'fallback.pdf'],
    ['/', 'fallback.pdf'],
  ])('%j → %j', (input, expected) => {
    expect(safeEvidenceName(input, 'fallback.pdf')).toBe(expected);
  });

  it('超過 200 字時截斷', () => {
    expect([...safeEvidenceName('字'.repeat(300), 'x')]).toHaveLength(200);
  });
});
