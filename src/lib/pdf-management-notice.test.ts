import { describe, expect, it } from 'vitest';
import { contractPdfRenderer } from './contract-pdf';
import type { MandateItem } from './mandate-schedule';
import { NOTICE_FIELDS, NOTICE_FIELDS_CO_OWNED, NOTICE_FIELDS_V5, NOTICE_ITEMS, NOTICE_PRACTITIONERS, NOTICE_REVIEW_DELIVERED_ON } from './management-notice-fixtures';
import { MANAGEMENT_NOTICE_POINTS } from './management-notice';
import { clauseNumeral } from './contract-clauses';
import goldenV1 from './pdf-management-v1.golden.json';
import goldenV2 from './pdf-management-v2.golden.json';
import goldenV3Sole from './pdf-management-v3-sole.golden.json';
import goldenV3CoOwned from './pdf-management-v3-co-owned.golden.json';
import goldenV4Sole from './pdf-management-v4-sole.golden.json';
import goldenV4CoOwned from './pdf-management-v4-co-owned.golden.json';
import { STATUS_ANNEX_NOTE_MAX, defaultManagementStatusAnnex, statusAnnexOf } from './status-annex';
import type { ManagementContractFields } from './types';

// 委託管理契約書的 PDF（MIL-238）。
// 黃金檔是逐字位置：v1、v2 的黃金檔在改版前的 dev 上產出，證明舊版範本的 PDF 不動。
// v3 的黃金檔是單獨所有與共有各一份，改條文或版面時必須有意識地更新。

interface TextItem {
  str: string;
  x: number;
  y: number;
}

const LEGACY_FIELDS: ManagementContractFields = {
  mandatorName: '陳屋主',
  mandatorEmail: 'owner@example.com',
  mandataryName: '王建國',
  mandataryEmail: 'wang@beichen.example.com',
  termStart: '2027-01-01',
  termEnd: '2027-12-31',
  feeMode: 'monthly_fixed',
  feeValue: 3000,
  extra: '',
  templateId: 'management-agreement',
  templateVersion: 1,
  clauses: [],
};

const LEGACY_ITEMS: MandateItem[] = [
  { propertyId: '7', propertyName: '信義小宅', propertyAddress: '台北市信義區松仁路 1 號', scopes: ['rent_collection', 'repair'] },
  { propertyId: '9', propertyName: '大安套房', propertyAddress: '台北市大安區和平東路 2 號', scopes: ['deposit_management', 'handover'] },
];

async function readPages(
  fields: ManagementContractFields,
  items: readonly MandateItem[],
  statusAnnex = statusAnnexOf('draft', 'management', fields),
): Promise<TextItem[][]> {
  const bytes = await contractPdfRenderer('management')!.render(fields, NOTICE_PRACTITIONERS, { mandateItems: items, statusAnnex, reviewDeliveredOn: NOTICE_REVIEW_DELIVERED_ON });
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const pages: TextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(
      (content.items as { str: string; transform: number[] }[])
        .filter((item) => item.str !== '')
        .map((item) => ({
          str: item.str,
          x: Math.round(item.transform[4] * 100) / 100,
          y: Math.round(item.transform[5] * 100) / 100,
        })),
    );
  }
  return pages;
}

// pdfjs 把全形空白讀成半形，比對前一律去掉空白
const squash = (text: string) => text.replace(/\s/g, '');
const textOf = (page: TextItem[]) => squash(page.map((i) => i.str).join(''));

describe('舊版範本的 PDF 不變（黃金檔）', () => {
  it('v1：逐字位置與改版前一致，沒有現況確認書', async () => {
    const pages = await readPages({ ...LEGACY_FIELDS, templateVersion: 1 }, LEGACY_ITEMS);
    expect(pages).toEqual(goldenV1);
    expect(pages.map(textOf).join('')).not.toContain(squash('現況確認'));
  });

  it('v2：逐字位置與改版前一致，沒有現況確認書', async () => {
    const pages = await readPages({ ...LEGACY_FIELDS, templateVersion: 2 }, LEGACY_ITEMS);
    expect(pages).toEqual(goldenV2);
    expect(pages.map(textOf).join('')).not.toContain(squash('現況確認'));
  });

  it('v2 即使傳了現況確認書也不印，欄位有 v3 的值也不印', async () => {
    const annex = defaultManagementStatusAnnex();
    const pages = await readPages({ ...NOTICE_FIELDS, templateVersion: 2 }, LEGACY_ITEMS, annex);
    expect(pages.map(textOf).join('')).not.toContain(squash('現況確認'));
    expect(pages.map(textOf).join('')).not.toContain(squash('契約審閱期間'));
  });
});

describe('範本 v3 的 PDF：單獨所有', () => {
  it('黃金檔：逐字位置', async () => {
    expect(await readPages(NOTICE_FIELDS, NOTICE_ITEMS)).toEqual(goldenV3Sole);
  });

  it('標題用法定文件名，十五條條文都在，條號與公告的點次相同', async () => {
    const pages = await readPages(NOTICE_FIELDS, NOTICE_ITEMS);
    const body = pages.slice(0, -3).map(textOf).join('');
    expect(textOf(pages[0])).toContain(squash('委託管理租賃住宅契約書')); // v3 維持改名前的標題（#586）
    expect(textOf(pages[0])).toContain(squash('委託人：陳屋主（以下簡稱委託人）'));
    expect(textOf(pages[0])).toContain(squash('受託人：北辰租賃住宅管理股份有限公司（以下簡稱受託人）'));
    for (const point of MANAGEMENT_NOTICE_POINTS) {
      expect(body, `缺第 ${point.point} 條`).toContain(squash(`第${clauseNumeral(point.point)}條　${point.title}`));
    }
    expect(body).not.toContain('甲方');
    expect(body).not.toContain('乙方');
  });

  it('頁序是條文、簽署欄、委託標的清單、現況確認書，頁面地圖回報附件頁', async () => {
    const renderer = contractPdfRenderer('management')!;
    const { pdf, pages } = await renderer.renderWithPages(NOTICE_FIELDS, NOTICE_PRACTITIONERS, {
      mandateItems: NOTICE_ITEMS,
      statusAnnex: statusAnnexOf('draft', 'management', NOTICE_FIELDS),
    });
    expect(pdf.length).toBeGreaterThan(0);
    const text = await readPages(NOTICE_FIELDS, NOTICE_ITEMS);
    expect(pages.pageCount).toBe(text.length);
    expect(pages.statusAnnexPage).toBe(text.length - 1);
    expect(pages.signaturePage).toBe(text.length - 3);
    expect(textOf(text[pages.signaturePage])).toContain(squash('立契約書人'));
    expect(textOf(text[pages.signaturePage + 1])).toContain(squash('附件　委託標的清單'));
    expect(textOf(text[pages.signaturePage + 1])).toContain(squash('委託管理項目依本契約第五條之約定'));
    expect(textOf(text[pages.statusAnnexPage!])).toContain(squash('附件　現況確認附件'));
  });

  it('現況確認書附在最後：12 項、公告的狀態用字、管理人員簽章欄', async () => {
    const pages = await readPages(NOTICE_FIELDS, NOTICE_ITEMS);
    const annex = textOf(pages[pages.length - 1]);
    expect(annex).toContain(squash('委託管理標的現況確認書'));
    expect(annex).toContain(squash('由委託人填寫，經受託人確認，並由租賃住宅管理人員簽章'));
    for (const label of ['未登記之改建、增建、加建或違建', '建物型態與現況格局', '車位種類、編號與權狀', '住宅用火災警報器與消防設施', '滲漏水', '輻射屋檢測', '海砂屋（氯離子含量）檢測', '非自然死亡之情事', '供水及排水', '公寓大廈規約或住戶應遵行事項', '管理費與停車位管理費', '附屬設備項目']) {
      expect(annex, label).toContain(squash(label));
    }
    expect(annex).toContain(squash('執業人員：陳怡君（租賃住宅管理人員）'));
    expect(annex).toContain(squash('簽章：'));
  });

  it('現況確認書尚未填時，每一項印「未填」', async () => {
    const empty = { ...NOTICE_FIELDS, statusAnnex: undefined };
    const pages = await readPages(empty, NOTICE_ITEMS);
    expect(textOf(pages[pages.length - 1])).toContain(squash('未填'));
  });

  it('現況確認書每項都選有並寫滿備註，仍然放得進一頁', async () => {
    const annex = defaultManagementStatusAnnex();
    const crowded = {
      ...annex,
      rows: annex.rows.map((row) => ({ ...row, status: 'defect' as const, note: '備'.repeat(STATUS_ANNEX_NOTE_MAX) })),
    };
    const base = await readPages(NOTICE_FIELDS, NOTICE_ITEMS);
    const pages = await readPages(NOTICE_FIELDS, NOTICE_ITEMS, crowded);
    expect(pages).toHaveLength(base.length);
    // 簽章欄固定在頁底，表格不會蓋到它
    const last = pages[pages.length - 1];
    const stamp = last.find((item) => item.str.startsWith('簽章：'));
    const tableBottom = Math.min(...last.filter((item) => item.str.includes('備備')).map((item) => item.y));
    expect(stamp).toBeDefined();
    expect(tableBottom).toBeGreaterThan(stamp!.y + 40);
  });

  it('沒有現況確認書的內容時（null）不印附件頁', async () => {
    const pages = await readPages(NOTICE_FIELDS, NOTICE_ITEMS, null);
    expect(pages.map(textOf).join('')).not.toContain(squash('附件　現況確認附件'));
  });
});

describe('範本 v4 的 PDF：標題改為「租賃住宅委託管理契約書」（#586），其餘與 v3 相同', () => {
  const V4 = { templateVersion: 4 } as const;

  it('單獨所有：黃金檔（v3 的黃金檔不動，v4 另建）', async () => {
    expect(await readPages({ ...NOTICE_FIELDS, ...V4 }, NOTICE_ITEMS)).toEqual(goldenV4Sole);
  });

  it('共有：黃金檔', async () => {
    expect(await readPages({ ...NOTICE_FIELDS_CO_OWNED, ...V4 }, NOTICE_ITEMS)).toEqual(goldenV4CoOwned);
  });

  it('標題用新名，v3 維持舊名；除標題外兩版的文字相同', async () => {
    const v4 = await readPages({ ...NOTICE_FIELDS, ...V4 }, NOTICE_ITEMS);
    const v3 = await readPages(NOTICE_FIELDS, NOTICE_ITEMS);
    expect(textOf(v4[0])).toContain(squash('租賃住宅委託管理契約書委託人'));
    expect(textOf(v4[0])).not.toContain(squash('委託管理租賃住宅契約書'));
    expect(textOf(v3[0])).toContain(squash('委託管理租賃住宅契約書委託人'));
    const strip = (pages: TextItem[][], title: string) => pages.map(textOf).join('').replace(squash(title), '');
    expect(strip(v4, '租賃住宅委託管理契約書')).toBe(strip(v3, '委託管理租賃住宅契約書'));
  });
});

describe('範本 v3 的 PDF：共有', () => {
  it('黃金檔：逐字位置', async () => {
    expect(await readPages(NOTICE_FIELDS_CO_OWNED, NOTICE_ITEMS)).toEqual(goldenV3CoOwned);
  });

  it('共有的租賃單位印應有部分，並印「依民法第八百二十條第一項經共有人同意」', async () => {
    const pages = await readPages(NOTICE_FIELDS_CO_OWNED, NOTICE_ITEMS);
    const all = pages.map(textOf).join('');
    expect(all).toContain(squash('權利範圍：2分之1'));
    expect(all).toContain(squash('委託人依民法第八百二十條第一項經共有人同意'));
    const sole = (await readPages(NOTICE_FIELDS, NOTICE_ITEMS)).map(textOf).join('');
    expect(sole).not.toContain(squash('民法第八百二十條'));
  });
});

// #1313：範本 v5 的現況確認書備註放寬到 200 字，附件表格排不下時接到下一頁，簽章欄固定在最後一頁的頁底。
describe('範本 v5 的 PDF：現況確認書的長備註完整印出（#1313）', () => {
  const LONG = '管理費每月新臺幣一千八百元，停車位管理費每月新臺幣五百元，積欠時由委託人於交屋前結清。';
  const longNote = (text: string) => text.repeat(3).slice(0, 200);

  async function crowded() {
    const annex = statusAnnexOf('draft', 'management', NOTICE_FIELDS_V5)!;
    const full = { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'defect' as const, note: longNote(`${row.label}${LONG}`) })) };
    // 備註只選有「有瑕疵」用字的項目；選項不能選 defect 的項目改選已記載，仍然寫滿備註
    const rows = full.rows.map((row) => (['layout', 'parking', 'bylaws', 'equipment'].includes(row.id) ? { ...row, status: 'normal' as const } : row));
    return { ...full, rows };
  }

  it('每項備註寫滿 200 字：全文都印出來，不截斷', async () => {
    const annex = await crowded();
    const base = await readPages(NOTICE_FIELDS_V5, NOTICE_ITEMS);
    const pages = await readPages(NOTICE_FIELDS_V5, NOTICE_ITEMS, annex);
    const printed = textOf(pages.slice(base.length - 1).flat());
    for (const row of annex.rows) {
      // 表格是逐行換行，取每份備註的頭與尾比對
      expect(printed, row.id).toContain(squash(row.note.slice(0, 8)));
      expect(printed, row.id).toContain(squash(row.note.slice(-8)));
    }
  });

  it('表格接到下一頁、每頁重畫表頭，簽章欄只在最後一頁，位置與一頁的版面相同', async () => {
    const annex = await crowded();
    const base = await readPages(NOTICE_FIELDS_V5, NOTICE_ITEMS);
    const pages = await readPages(NOTICE_FIELDS_V5, NOTICE_ITEMS, annex);
    expect(pages.length).toBeGreaterThan(base.length);
    const annexPages = pages.slice(base.length - 1);
    expect(annexPages.length).toBeGreaterThanOrEqual(2);
    for (const page of annexPages) expect(textOf(page)).toContain(squash('項目狀態備註'));
    const stamps = annexPages.map((page) => page.find((item) => item.str.startsWith('簽章：')));
    expect(stamps.slice(0, -1).every((stamp) => stamp === undefined)).toBe(true);
    const lastStamp = stamps[stamps.length - 1];
    const baseStamp = base[base.length - 1].find((item) => item.str.startsWith('簽章：'));
    expect(lastStamp?.y).toBeCloseTo(baseStamp!.y, 3);
    // 每一頁的表格都停在簽章欄的上方
    for (const page of annexPages) {
      const bottom = Math.min(...page.filter((item) => !item.str.startsWith('簽章：') && !item.str.startsWith('執業人員') && !item.str.startsWith('執業主體')).map((item) => item.y));
      expect(bottom).toBeGreaterThan(baseStamp!.y + 40);
    }
  });

  it('頁面地圖：現況確認書所在頁是最後一頁', async () => {
    const annex = await crowded();
    const text = await readPages(NOTICE_FIELDS_V5, NOTICE_ITEMS, annex);
    const bytes = await contractPdfRenderer('management')!.renderWithPages!(NOTICE_FIELDS_V5, NOTICE_PRACTITIONERS, { mandateItems: NOTICE_ITEMS, statusAnnex: annex, reviewDeliveredOn: NOTICE_REVIEW_DELIVERED_ON });
    expect(bytes.pages.pageCount).toBe(text.length);
    expect(bytes.pages.statusAnnexPage).toBe(text.length - 1);
  });

  it('v4 以下的合約版面不變：備註長度仍照原本一頁排', async () => {
    const annex = defaultManagementStatusAnnex();
    const crowded30 = { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'defect' as const, note: '備'.repeat(STATUS_ANNEX_NOTE_MAX) })) };
    const base = await readPages({ ...NOTICE_FIELDS, templateVersion: 4 }, NOTICE_ITEMS);
    const pages = await readPages({ ...NOTICE_FIELDS, templateVersion: 4 }, NOTICE_ITEMS, crowded30);
    expect(pages).toHaveLength(base.length);
  });
});
