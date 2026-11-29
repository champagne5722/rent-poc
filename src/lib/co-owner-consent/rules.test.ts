import { describe, expect, it } from 'vitest';
import { COVERED_ROWS_CASES, ROSTER_ROWS } from './cases';
import {
  CONSENT_FILE_MAX_BYTES,
  CONSENT_FILE_MESSAGES,
  FORM_REQUIREMENTS_NOTE,
  NO_ID_COPY_NOTE,
  checkConsentFile,
  coveredRowsProblem,
  isConsentKind,
  parseCoveredSelection,
} from './rules';

const camel = (selected: unknown): unknown =>
  Array.isArray(selected)
    ? selected.map((s) => (typeof s === 'object' && s !== null ? { rowNo: (s as { row_no?: unknown }).row_no, holderMasked: (s as { holder_masked?: unknown }).holder_masked } : s))
    : selected;

describe('coveredRowsProblem：共用案例表', () => {
  const rows = ROSTER_ROWS.map((r) => ({ rowNo: r.row_no, holderMasked: r.holder_masked }));
  it.each(COVERED_ROWS_CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(coveredRowsProblem(rows, c.signer, camel(c.selected) as unknown[])).toBe(c.expected);
  });
});

describe('parseCoveredSelection', () => {
  it('接受 snake_case 的 JSON 字串', () => {
    expect(parseCoveredSelection('[{"row_no":2,"holder_masked":"王○華"}]')).toEqual([{ rowNo: 2, holderMasked: '王○華' }]);
  });
  it.each([null, undefined, 5, 'not json', '{"row_no":2}', '[{"row_no":"2","holder_masked":"x"}]', '[null]'])('格式不對回 null：%s', (raw) => {
    expect(parseCoveredSelection(raw)).toBeNull();
  });
});

describe('checkConsentFile', () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  it('PDF、PNG、JPEG 以開頭位元組判斷，不信任宣告的類型', () => {
    expect(checkConsentFile({ fileName: 'a.txt', contentType: 'text/plain', bytes: pdf })).toMatchObject({ ok: true, value: { contentType: 'application/pdf' } });
    expect(checkConsentFile({ fileName: 'a.pdf', contentType: 'application/pdf', bytes: png })).toMatchObject({ ok: true, value: { contentType: 'image/png' } });
    expect(checkConsentFile({ fileName: 'a', contentType: '', bytes: jpeg })).toMatchObject({ ok: true, value: { contentType: 'image/jpeg' } });
  });
  it('沒有檔案、空檔、超過上限、不是 PDF 或圖片', () => {
    expect(checkConsentFile(null)).toEqual({ ok: false, problem: 'empty' });
    expect(checkConsentFile({ fileName: 'a', contentType: '', bytes: new Uint8Array() })).toEqual({ ok: false, problem: 'empty' });
    const big = new Uint8Array(CONSENT_FILE_MAX_BYTES + 1);
    big.set(pdf);
    expect(checkConsentFile({ fileName: 'a', contentType: '', bytes: big })).toEqual({ ok: false, problem: 'too_large' });
    expect(checkConsentFile({ fileName: 'a', contentType: '', bytes: new Uint8Array([1, 2, 3]) })).toEqual({ ok: false, problem: 'bad_type' });
  });
  it('剛好在上限內通過', () => {
    const edge = new Uint8Array(CONSENT_FILE_MAX_BYTES);
    edge.set(pdf);
    expect(checkConsentFile({ fileName: 'a', contentType: '', bytes: edge }).ok).toBe(true);
  });
  it('檔名去掉路徑與控制字元', () => {
    const r = checkConsentFile({ fileName: '../x/同意書\u0000.pdf', contentType: '', bytes: pdf });
    expect(r.ok && r.value.fileName).toBe('同意書.pdf');
  });
  it('錯誤訊息與說明都寫明請勿上傳身分證影本', () => {
    expect(CONSENT_FILE_MESSAGES.bad_type).toContain(NO_ID_COPY_NOTE);
    expect(CONSENT_FILE_MESSAGES.empty).toContain('請勿上傳身分證影本');
    expect(FORM_REQUIREMENTS_NOTE).toContain('請勿上傳身分證影本');
  });
});

describe('isConsentKind', () => {
  it('只收兩種', () => {
    expect(isConsentKind('consent_letter')).toBe(true);
    expect(isConsentKind('management_agreement')).toBe(true);
    expect(isConsentKind('other')).toBe(false);
    expect(isConsentKind(undefined)).toBe(false);
  });
});
