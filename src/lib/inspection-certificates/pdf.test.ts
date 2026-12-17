import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { signatureBlockLayout } from '../pdf-layout';
import {
  certificateSignatureFields,
  CERTIFICATE_SIGNATURE_HEADING,
  generateCertificatePdf,
  MAX_SIGNATURE_SEATS,
  type CertificatePdfInput,
  type CertificatePdfSeat,
} from './pdf';
import { certificateContent, SHA_A } from './test-fixtures';

// 點交證明的 PDF（MIL-138 段二決定 9）：內容、簽署欄、法定稱謂，加黃金檔（逐字位置）。
// 黃金檔改動時，用 UPDATE_GOLDEN=1 重新產出：UPDATE_GOLDEN=1 npm test -- src/lib/inspection-certificates/pdf.test.ts

interface TextItem {
  str: string;
  x: number;
  y: number;
}

async function readPages(bytes: Uint8Array): Promise<TextItem[][]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const pages: TextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push((content.items as { str: string; transform: number[] }[]).map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5] })));
  }
  return pages;
}

// pdfjs 把全形空白讀成半形，比對前一律去掉空白
const squash = (text: string) => text.replace(/\s/g, '');
const textOf = (page: TextItem[]) => squash(page.map((i) => i.str).join(''));

const MANAGED_SEATS: CertificatePdfSeat[] = [
  { slot: 'handover_certificate.managed.party_b', role: 'party_b', name: '王租客', lines: ['承租人：王租客', 'Email：tenant@example.com'] },
  { slot: 'handover_certificate.managed.party_b#2', role: 'party_b', name: '李共同', lines: ['承租人：李共同', 'Email：co@example.com'] },
  { slot: 'handover_certificate.managed.party_a', role: 'party_a', name: '林屋主', lines: ['出租人：林屋主', 'Email：owner@example.com'] },
  {
    slot: 'handover_certificate.managed.practitioner',
    role: 'practitioner',
    lines: ['執業人員：陳怡君（租賃住宅管理人員）', '執業主體：北辰租賃住宅管理股份有限公司'],
  },
];

const INPUT: CertificatePdfInput = {
  content: certificateContent('lease'),
  partyLines: ['出租人：林屋主', '承租人：王租客、李共同'],
  seats: MANAGED_SEATS,
};

describe('點交證明 PDF：內容', () => {
  it('標題是點交證明，副標是條例的文件名稱與點交種類', async () => {
    const { pdf } = await generateCertificatePdf(INPUT);
    const first = textOf((await readPages(pdf))[0]);
    expect(first).toContain(squash('點交證明'));
    expect(first).toContain(squash('屋況與附屬設備點交證明文件（入住點交）'));
    expect(first).toContain(squash('物件：信義路三段 3 樓'));
    expect(first).toContain(squash('點交日期：2026-12-01'));
    expect(first).toContain(squash('出租人送出時間：2026-12-01 10:00'));
    expect(first).toContain(squash('承租人確認完成時間：2026-12-01 11:30'));
  });

  it('視為完成的退租點交：印出標記時間與「平台只記錄」，沒有承租人確認時間', async () => {
    const content = certificateContent('lease');
    content.inspection = { ...content.inspection, kind: 'move_out', state: 'deemed_completed', confirmedAt: null, deemedCompletedAt: '2026-12-05T02:00:00.000Z' };
    const first = textOf((await readPages((await generateCertificatePdf({ ...INPUT, content })).pdf))[0]);
    expect(first).toContain(squash('出租人標記視為完成點交的時間：2026-12-05 10:00（依催告，平台只記錄，不判定法律效果）'));
    expect(first).not.toContain(squash('承租人確認完成時間'));
  });

  it('退租點交的副標是退租點交', async () => {
    const content = certificateContent('lease');
    content.inspection.kind = 'move_out';
    const { pdf } = await generateCertificatePdf({ ...INPUT, content });
    expect(textOf((await readPages(pdf))[0])).toContain(squash('屋況與附屬設備點交證明文件（退租點交）'));
  });

  it('度數、設備逐列狀態、照片雜湊清單、補充紀錄都印出', async () => {
    const { pdf } = await generateCertificatePdf(INPUT);
    const all = (await readPages(pdf)).map(textOf).join('');
    // 度數：沒記錄的水表印「未記錄」
    expect(all).toContain(squash('電表1234.5'));
    expect(all).toContain(squash('瓦斯表88'));
    expect(all).toContain(squash('水表未記錄'));
    // 設備逐列：序號、名稱、數量、修繕責任、狀態、備註
    expect(all).toContain(squash('冷氣'));
    expect(all).toContain(squash('出租人'));
    expect(all).toContain(squash('門把鬆動'));
    expect(all).toContain(squash('二手'));
    // 照片：完整的 SHA-256，補充紀錄的照片有標示
    expect(all).toContain(SHA_A);
    expect(all).toContain('b'.repeat(64));
    expect(all).toContain(squash('（補充紀錄）'));
    expect(all).toContain(squash('冷氣外觀'));
    expect(all).toContain(squash('ac.jpg'));
    // 補充紀錄與說明
    expect(all).toContain(squash('交屋時雙方都在場'));
    expect(all).toContain(squash('承租人表示不同意點交內容'));
    expect(all).toContain(squash('牆面有一處水漬'));
  });

  it('照片雜湊含數字時，數字也印出來（真實的 SHA-256 有 0 到 9）', async () => {
    const content = certificateContent('lease');
    const sha = '0123456789abcdef'.repeat(4);
    content.photos[0].sha256 = sha;
    const { pdf } = await generateCertificatePdf({ ...INPUT, content });
    const all = (await readPages(pdf)).map(textOf).join('');
    expect(all).toContain(sha);
    expect(all).toContain(squash('雜湊值：') + sha);
    // 檔名含數字時也要抽得出來
    const named = certificateContent('lease');
    named.photos[0].fileName = 'IMG_1234.jpg';
    named.photos[0].caption = '';
    const second = (await readPages((await generateCertificatePdf({ ...INPUT, content: named })).pdf)).map(textOf).join('');
    expect(second).toContain(squash('檔名：IMG_1234.jpg'));
  });

  it('沒有照片、沒有設備、沒有補充紀錄時印說明文字', async () => {
    const content = certificateContent('lease');
    content.photos = [];
    content.rows = [];
    content.supplements = [];
    const { pdf } = await generateCertificatePdf({ ...INPUT, content });
    const all = (await readPages(pdf)).map(textOf).join('');
    expect(all).toContain(squash('本次點交沒有附屬設備'));
    expect(all).toContain(squash('本次點交沒有照片'));
    expect(all).toContain(squash('產出時沒有補充紀錄'));
  });

  it('文件上用法定稱謂，不印甲方乙方', async () => {
    const { pdf } = await generateCertificatePdf(INPUT);
    const all = (await readPages(pdf)).map(textOf).join('');
    expect(all).not.toContain('甲方');
    expect(all).not.toContain('乙方');
    expect(all).toContain(squash('出租人：林屋主'));
    expect(all).toContain(squash('承租人：王租客、李共同'));
  });

  it('照片與設備很多時續頁，每頁重畫表頭，簽署欄仍在最後一頁', async () => {
    const content = certificateContent('lease');
    content.rows = Array.from({ length: 60 }, (_, i) => ({ rowNo: i, movableId: `MV${i}`, provider: 'host' as const, name: `設備${i + 1}`, quantity: 1, repair: 'landlord' as const, condition: '正常', note: '' }));
    content.photos = Array.from({ length: 40 }, (_, i) => ({
      id: `photo-${i}`,
      supplementId: null,
      rowNo: i,
      caption: `照片${i + 1}`,
      fileName: `p${i}.jpg`,
      contentType: 'image/jpeg',
      byteSize: 10,
      sha256: SHA_A,
    }));
    const { pdf, pages } = await generateCertificatePdf({ ...INPUT, content });
    const read = await readPages(pdf);
    expect(read.length).toBeGreaterThan(3);
    expect(pages).toEqual({ pageCount: read.length, signaturePage: read.length - 1 });
    expect(textOf(read[read.length - 1])).toContain(squash(CERTIFICATE_SIGNATURE_HEADING));
    // 設備表跨頁時，每一頁都重畫表頭
    expect(read.filter((p) => textOf(p).includes(squash('點交時的狀態'))).length).toBeGreaterThanOrEqual(2);
  });
});

describe('點交證明 PDF：簽署欄', () => {
  it('簽署欄另起一頁排在最後，標題是簽章人，印列順序是出租人、承租人、專任管理人員', async () => {
    const { pdf, pages } = await generateCertificatePdf(INPUT);
    const read = await readPages(pdf);
    expect(pages.signaturePage).toBe(read.length - 1);
    const sign = textOf(read[pages.signaturePage]);
    expect(sign.startsWith(squash(CERTIFICATE_SIGNATURE_HEADING))).toBe(true);
    const order = ['出租人：林屋主', '承租人：王租客', '承租人：李共同', '執業人員：陳怡君（租賃住宅管理人員）'].map((s) => sign.indexOf(squash(s)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(sign).toContain(squash('執業主體：北辰租賃住宅管理股份有限公司'));
    // 「簽章：」每個席位一個，不印證號
    expect(sign.split(squash('簽章：')).length - 1).toBe(4);
    expect(sign).not.toMatch(/證號|證書字號/);
  });

  it('簽名框落在每個「簽章：」旁：y 座標對得上簽署欄的版面常數', async () => {
    const { pdf, pages } = await generateCertificatePdf(INPUT);
    const sign = (await readPages(pdf))[pages.signaturePage];
    const stamps = sign.filter((i) => i.str.includes('簽章：'));
    const layout = signatureBlockLayout(INPUT.seats.map((s) => ({ role: s.role, slot: s.slot })));
    // 版面的「簽章：」baseline 與實際印出的位置逐一相同（容許浮點誤差）
    expect(stamps.map((s) => Math.round(s.y * 100) / 100)).toEqual(layout.map((l) => Math.round(l.stampBaseline * 100) / 100));
  });

  it('每個席位一個簽名框，帶 slot 與角色，都在簽署欄那一頁，座標是 0 到 1 的比例', () => {
    const fields = certificateSignatureFields(MANAGED_SEATS, 5);
    expect(fields.map((f) => [f.slot, f.signer, f.page])).toEqual(MANAGED_SEATS.map((s) => [s.slot, s.role, 5]));
    for (const f of fields) {
      for (const v of [f.x, f.y, f.w, f.h]) expect(v).toBeGreaterThanOrEqual(0);
      expect(f.x + f.w).toBeLessThanOrEqual(1);
      expect(f.y + f.h).toBeLessThanOrEqual(1);
    }
    // 同頁的框彼此不重疊
    for (let i = 0; i < fields.length; i++) {
      for (let j = i + 1; j < fields.length; j++) {
        const a = fields[i];
        const b = fields[j];
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap, `${a.slot} 與 ${b.slot}`).toBe(false);
      }
    }
  });

  it('席位超過一頁放得下的上限時拒絕，不產出溢出的簽署欄', async () => {
    const many = Array.from({ length: MAX_SIGNATURE_SEATS + 1 }, (_, i): CertificatePdfSeat => ({ slot: `s${i}`, role: 'party_b', lines: [`承租人：人${i}`, 'Email：x@example.com'] }));
    await expect(generateCertificatePdf({ ...INPUT, seats: many })).rejects.toThrow(RangeError);
    const max = Array.from({ length: MAX_SIGNATURE_SEATS }, (_, i): CertificatePdfSeat => ({ slot: `s${i}`, role: 'party_b', lines: [`承租人：人${i}`, 'Email：x@example.com'] }));
    const { pdf, pages } = await generateCertificatePdf({ ...INPUT, seats: max });
    const read = await readPages(pdf);
    // 最多席位時，簽署欄仍在一頁內
    expect(pages.signaturePage).toBe(read.length - 1);
    expect(textOf(read[pages.signaturePage]).split(squash('簽章：')).length - 1).toBe(MAX_SIGNATURE_SEATS);
  });
});

describe('點交證明 PDF：黃金檔', () => {
  const GOLDEN = path.join(__dirname, 'pdf.golden.json');

  it('固定內容的逐字位置與黃金檔相同（改版面時用 UPDATE_GOLDEN=1 更新，並在 PR 說明改了什麼）', async () => {
    const { pdf } = await generateCertificatePdf(INPUT);
    const actual = await readPages(pdf);
    if (process.env.UPDATE_GOLDEN === '1') fs.writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 1)}\n`);
    expect(actual).toEqual(JSON.parse(fs.readFileSync(GOLDEN, 'utf8')));
  });
});
