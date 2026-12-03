import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONSENT_MATTERS } from './template';
import { ConsentPrefillError, formatRocDate, normalizePrefill, type PrefillConsentInput } from './template-prefill';
import { generatePrefilledConsentPdf } from './template-pdf';

// 預填的電子版同意書（#535）。輸入檢查、三種同意事項各一份、簽章欄只有一個、姓名不進日誌。

const NAME = '王測試';
const input = (over: Partial<PrefillConsentInput> = {}): PrefillConsentInput => ({
  property: { address: '臺北市中正區測試路 1 號 3 樓', buildingNo: '1234-000', rentalUnit: '整戶' },
  matter: 'lease',
  period: { start: '2026-12-01', end: '2027-11-30' },
  coOwner: { fullName: NAME, share: '1/2' },
  ...over,
});

async function pageTexts(pdf: Uint8Array): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push((content.items as { str: string }[]).map((item) => item.str).join(''));
  }
  return pages;
}

describe('formatRocDate', () => {
  it('把西元日期轉成民國年', () => {
    expect(formatRocDate('2026-12-04')).toBe('民國 115 年 12 月 4 日');
  });
  it('不存在的日期與格式不對的字串回 null', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026/12/04', '', '1911-12-31', '26-12-04']) expect(formatRocDate(bad), bad).toBeNull();
  });
});

describe('normalizePrefill', () => {
  it('回傳顯示用的值，前後空白被去掉', () => {
    const values = normalizePrefill(input({ coOwner: { fullName: `  ${NAME} `, share: ' 1/2 ' } }));
    expect(values).toMatchObject({ coOwnerName: NAME, coOwnerShare: '1/2', periodStart: '民國 115 年 12 月 1 日', periodEnd: '民國 116 年 11 月 30 日', matter: 'lease' });
  });

  it('沒有寫的日期保持 null', () => {
    expect(normalizePrefill(input({ period: { start: null, end: null } }))).toMatchObject({ periodStart: null, periodEnd: null });
  });

  const bad: Array<[string, PrefillConsentInput, string]> = [
    ['門牌空白', input({ property: { address: ' ', buildingNo: '1', rentalUnit: '整戶' } }), 'property.address'],
    ['建號太長', input({ property: { address: '甲', buildingNo: 'x'.repeat(41), rentalUnit: '整戶' } }), 'property.buildingNo'],
    ['租賃單位含換行', input({ property: { address: '甲', buildingNo: '1', rentalUnit: '一\n二' } }), 'property.rentalUnit'],
    ['事項不在清單', input({ matter: 'sale' as never }), 'matter'],
    ['開始日格式不對', input({ period: { start: '2026/12/01', end: null } }), 'period.start'],
    ['結束日早於開始日', input({ period: { start: '2027-01-01', end: '2026-01-01' } }), 'period.end'],
    ['姓名空白', input({ coOwner: { fullName: '', share: '1/2' } }), 'coOwner.fullName'],
    ['姓名含控制字元', input({ coOwner: { fullName: '王\u0000明', share: '1/2' } }), 'coOwner.fullName'],
    ['應有部分不是字串', input({ coOwner: { fullName: NAME, share: 5 as never } }), 'coOwner.share'],
  ];
  it.each(bad)('%s：丟 ConsentPrefillError，只帶欄位名稱', (_label, value, field) => {
    let caught: unknown;
    try {
      normalizePrefill(value);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConsentPrefillError);
    expect((caught as ConsentPrefillError).field).toBe(field);
    expect((caught as Error).message).not.toContain(NAME);
  });
});

describe('generatePrefilledConsentPdf', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(CONSENT_MATTERS)('同意事項 %s：產出一份 v2 文件，簽章欄只有一個', async (matter) => {
    const { pdf, signature } = await generatePrefilledConsentPdf(input({ matter }));
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe('%PDF-');
    const pages = await pageTexts(pdf);
    const text = pages.join('');
    expect(text).toContain('範本版本：v2');
    expect(text).toContain('臺北市中正區測試路 1 號 3 樓');
    expect(text).toContain(NAME);
    expect(text).toContain('民國 115 年 12 月 1 日');
    expect(text).toContain('簽署人已閱讀第四項的個人資料告知，並同意採用電子形式');
    // 簽章欄位只有一個，沒有第二個簽名欄。
    expect(text.split('同意人（簽章）：')).toHaveLength(2);
    expect(text).not.toContain('同意個人資料處理簽名或蓋章');
    expect(text).not.toContain('簽署日期　');
    // 只勾選自己的那一項。
    expect(text.split('■')).toHaveLength(2);
    const marker = { lease: '■　租賃', management: '■　委託管理', master_lease: '■　住宅包租' }[matter];
    expect(text).toMatch(new RegExp(marker.replace('　', '\\s*')));
    // 簽章框在版心內，頁碼是 0 起算的有效頁。
    expect(signature.page).toBeGreaterThanOrEqual(0);
    expect(signature.page).toBeLessThan(pages.length);
    expect(signature.x).toBeGreaterThanOrEqual(56);
    expect(signature.x + signature.width).toBeLessThanOrEqual(595.28 - 56);
    expect(signature.y).toBeGreaterThan(0);
    expect(pages[signature.page]).toContain('同意人（簽章）：');
  });

  it('每一頁頁尾印版本 v2', async () => {
    const pages = await pageTexts((await generatePrefilledConsentPdf(input())).pdf);
    for (const [index, text] of pages.entries()) expect(text, `第 ${index + 1} 頁`).toContain('版本 v2');
  });

  it('同一輸入每次產出的位元組相同', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-03-01T09:59:59Z'));
    const first = await generatePrefilledConsentPdf(input());
    vi.setSystemTime(new Date('2027-03-02T10:00:01Z'));
    const second = await generatePrefilledConsentPdf(input());
    vi.useRealTimers();
    expect(Buffer.compare(Buffer.from(first.pdf), Buffer.from(second.pdf))).toBe(0);
    expect(first.signature).toEqual(second.signature);
  });

  it('共有人姓名只出現在文件上，不出現在任何日誌', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await generatePrefilledConsentPdf(input());
    // 輸入有問題時丟出的錯誤也不帶姓名。
    await expect(generatePrefilledConsentPdf(input({ property: { address: '', buildingNo: '1', rentalUnit: '整戶' } }))).rejects.toBeInstanceOf(ConsentPrefillError);
    const written = [...spies, stdout, stderr].flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call)));
    expect(written.filter((line) => line.includes(NAME))).toEqual([]);
  });

  it('輸入有問題時丟 ConsentPrefillError，不產出文件', async () => {
    await expect(generatePrefilledConsentPdf(input({ coOwner: { fullName: '', share: '1/2' } }))).rejects.toMatchObject({ name: 'ConsentPrefillError', field: 'coOwner.fullName' });
  });
});
