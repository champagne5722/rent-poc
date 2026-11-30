import { describe, expect, it } from 'vitest';
import { reviewSignableOn } from '../review-period';
import { paperHostRoleOf } from './host-role';
import { PAPER_NOTICE_PARAGRAPHS, PAPER_DECLARATION_VERSION } from './texts';
import { hasPdfHeader, PAPER_WARNING_CODES, paperSigningWarnings, validatePaperUpload, type PaperUploadRaw } from './upload';

// 紙本掃描檔上傳的純函式（MIL-249）：請求驗證、審閱期警示、主辦方席位、個資告知的文字。沒有資料庫。

const PDF = new TextEncoder().encode('%PDF-1.7\n內容');
// 固定的現在：2026-11-30 12:00（台北）
const NOW = new Date('2026-11-30T04:00:00Z');

const valid = (overrides: Partial<PaperUploadRaw> = {}): PaperUploadRaw => ({
  signedOn: '2026-11-30',
  declaredScanComplete: 'true',
  declaredCounterpartyInformed: 'true',
  declaredAuthorized: 'true',
  declarationVersion: undefined,
  bytes: PDF,
  ...overrides,
});

describe('validatePaperUpload：請求驗證', () => {
  it('合法的請求通過，簽署日可以是今天（台北）', () => {
    expect(validatePaperUpload(valid(), NOW)).toEqual({ ok: true, signedOn: '2026-11-30', bytes: PDF });
    // 布林 true 與字串 "true" 都收
    expect(validatePaperUpload(valid({ declaredScanComplete: true, declaredCounterpartyInformed: true, declaredAuthorized: true }), NOW).ok).toBe(true);
  });

  it('檔案：沒有、空檔、超過 10 MB、檔頭不是 %PDF- 各有固定的碼', () => {
    expect(validatePaperUpload(valid({ bytes: null }), NOW)).toEqual({ ok: false, code: 'file_required' });
    expect(validatePaperUpload(valid({ bytes: new Uint8Array(0) }), NOW)).toEqual({ ok: false, code: 'file_required' });
    const atLimit = new Uint8Array(10 * 1024 * 1024);
    atLimit.set(PDF);
    expect(validatePaperUpload(valid({ bytes: atLimit }), NOW).ok).toBe(true);
    const over = new Uint8Array(10 * 1024 * 1024 + 1);
    over.set(PDF);
    expect(validatePaperUpload(valid({ bytes: over }), NOW)).toEqual({ ok: false, code: 'file_too_large' });
    expect(validatePaperUpload(valid({ bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }), NOW)).toEqual({ ok: false, code: 'not_pdf' });
    // 檔頭不在開頭（前面有別的位元組）也不收
    expect(validatePaperUpload(valid({ bytes: new TextEncoder().encode(' %PDF-1.7') }), NOW)).toEqual({ ok: false, code: 'not_pdf' });
    // 太短
    expect(validatePaperUpload(valid({ bytes: new TextEncoder().encode('%PDF') }), NOW)).toEqual({ ok: false, code: 'not_pdf' });
  });

  it('簽署日：必填、必須是存在的日曆日、不得晚於台北的今天', () => {
    for (const bad of [undefined, null, '', '2026/11/01', '2026-13-01', '2026-02-30', 20261101, '2026-11-1']) {
      expect(validatePaperUpload(valid({ signedOn: bad }), NOW), String(bad)).toEqual({ ok: false, code: 'signed_on_invalid' });
    }
    expect(validatePaperUpload(valid({ signedOn: '2026-12-01' }), NOW)).toEqual({ ok: false, code: 'signed_on_future' });
    expect(validatePaperUpload(valid({ signedOn: '2020-01-01' }), NOW).ok).toBe(true);
    // 台北已經是 12-01 的 0 點之後，UTC 還是 11-30：以台北為準
    const taipeiNextDay = new Date('2026-11-30T16:30:00Z');
    expect(validatePaperUpload(valid({ signedOn: '2026-12-01' }), taipeiNextDay).ok).toBe(true);
  });

  it('三項聲明必須全部為真：少一項、值是 false、空字串、別的字串都不收', () => {
    const fields = ['declaredScanComplete', 'declaredCounterpartyInformed', 'declaredAuthorized'] as const;
    for (const field of fields) {
      for (const bad of [undefined, null, 'false', '', 'on', '1', 0, false]) {
        expect(validatePaperUpload(valid({ [field]: bad }), NOW), `${field}=${String(bad)}`).toEqual({ ok: false, code: 'declarations_required' });
      }
    }
  });

  it('聲明版本：沒帶視為目前的版本，帶了必須相同，否則 declaration_stale', () => {
    expect(validatePaperUpload(valid({ declarationVersion: PAPER_DECLARATION_VERSION }), NOW).ok).toBe(true);
    expect(validatePaperUpload(valid({ declarationVersion: 'paper-declaration-v0' }), NOW)).toEqual({ ok: false, code: 'declaration_stale' });
    expect(validatePaperUpload(valid({ declarationVersion: '' }), NOW)).toEqual({ ok: false, code: 'declaration_stale' });
  });
});

describe('hasPdfHeader', () => {
  it('只看開頭的 %PDF-', () => {
    expect(hasPdfHeader(PDF)).toBe(true);
    expect(hasPdfHeader(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(true);
    expect(hasPdfHeader(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2e]))).toBe(false);
    expect(hasPdfHeader(new Uint8Array(0))).toBe(false);
  });
});

describe('paperSigningWarnings：簽署日與審閱期，只警示不擋（消費者保護法第 11 條之 1）', () => {
  const lease = (delivered: string | null) => ({ contract_type: 'lease' as const, review_delivered_on: delivered });

  it('簽署日早於可簽日：警示並帶可簽日（交付日加 4 日）', () => {
    expect(reviewSignableOn('2026-11-10')).toBe('2026-11-14');
    expect(paperSigningWarnings(lease('2026-11-10'), '2026-11-13')).toEqual([
      expect.objectContaining({ code: PAPER_WARNING_CODES.signedBeforeSignable, signableOn: '2026-11-14' }),
    ]);
    // 交付當天就簽
    expect(paperSigningWarnings(lease('2026-11-10'), '2026-11-10')[0].code).toBe(PAPER_WARNING_CODES.signedBeforeSignable);
  });

  it('簽署日等於或晚於可簽日：沒有警示', () => {
    expect(paperSigningWarnings(lease('2026-11-10'), '2026-11-14')).toEqual([]);
    expect(paperSigningWarnings(lease('2026-11-10'), '2026-11-30')).toEqual([]);
  });

  it('租賃、轉租、委託管理沒有交付日：另一個警示。包租不適用審閱期，沒有警示', () => {
    for (const contract_type of ['lease', 'sublease', 'management'] as const) {
      expect(paperSigningWarnings({ contract_type, review_delivered_on: null }, '2026-11-30')).toEqual([
        expect.objectContaining({ code: PAPER_WARNING_CODES.reviewDeliveryMissing }),
      ]);
    }
    expect(paperSigningWarnings({ contract_type: 'master_lease', review_delivered_on: null }, '2026-11-30')).toEqual([]);
    expect(paperSigningWarnings({ contract_type: 'master_lease', review_delivered_on: '2026-11-29' }, '2026-11-29')).toEqual([]);
  });

  it('警示的訊息說明紙本已經簽署、平台不擋', () => {
    const [early] = paperSigningWarnings(lease('2026-11-10'), '2026-11-11');
    expect(early.message).toContain('2026-11-14');
    expect(early.message).toContain('不擋');
    const [missing] = paperSigningWarnings(lease(null), '2026-11-11');
    expect(missing.message).toContain('不擋');
  });
});

describe('paperHostRoleOf：主辦方席位取自規則表，請求沒有欄位能指定', () => {
  const routing = (caseKind: string, businessType?: string) => ({ routing: { caseKind, ...(businessType ? { businessType } : {}), brokerMediated: false } });

  it('租賃自管：出租人是主辦方，對方是承租人', () => {
    expect(paperHostRoleOf('lease', routing('lease', 'self_managed'))).toEqual({ ok: true, hostRole: 'party_a' });
  });
  it('租賃代管：主辦方不是當事人，承租人與屋主都是對方', () => {
    expect(paperHostRoleOf('lease', routing('lease', 'managed'))).toEqual({ ok: true, hostRole: null });
  });
  it('轉租：包租業是出租人，主辦方是甲方', () => {
    expect(paperHostRoleOf('sublease', routing('sublease'))).toEqual({ ok: true, hostRole: 'party_a' });
  });
  it('包租：包租業是承租人，主辦方是乙方，對方是屋主', () => {
    expect(paperHostRoleOf('master_lease', routing('master_lease'))).toEqual({ ok: true, hostRole: 'party_b' });
  });
  it('委託管理：受託人是乙方，對方是委託人', () => {
    expect(paperHostRoleOf('management', {})).toEqual({ ok: true, hostRole: 'party_b' });
  });
  it('分流條件有問題時不給席位', () => {
    expect(paperHostRoleOf('lease', { routing: { caseKind: 'lease', businessType: 'nonsense', brokerMediated: false } }).ok).toBe(false);
    expect(paperHostRoleOf('lease', { routing: 'garbage' }).ok).toBe(false);
  });
});

describe('個資告知的文字與事實相符（MIL-249）', () => {
  const all = PAPER_NOTICE_PARAGRAPHS.join('');
  it('不寫沒有做到的事：主機的存取紀錄有 IP，系統也沒有限制業者檢視的機制', () => {
    expect(all).not.toContain('本平台不記錄你的 IP 位址');
    expect(all).toContain('確認紀錄不含你的 IP 位址');
    expect(all).not.toContain('限制檢視');
    expect(all).toContain('檔案仍會保留，供{業者}作為爭議的證據。');
  });
  it('版本號是 v2（MIL-262），v1 的文字留在版本對照表', async () => {
    const { PAPER_NOTICE_VERSION, findPaperNoticeParagraphs } = await import('./texts');
    expect(PAPER_NOTICE_VERSION).toBe('paper-notice-v2');
    expect(findPaperNoticeParagraphs('paper-notice-v1')?.join('')).toContain('檔案仍會保留，供{業者}作為爭議的證據。');
  });
});
