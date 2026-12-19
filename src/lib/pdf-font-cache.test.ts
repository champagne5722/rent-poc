import fs from 'node:fs';
import { createRequire } from 'node:module';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { createPdfWriter, loadFontBytes } from './pdf';

// 每份 PDF 都內嵌整個 Noto Sans TC（約 7 MB，subset: false，見 docs/dottedsign-integration.md）。
// pdf-lib 存檔時用 pako 壓縮這個字型，本機約 340 毫秒，CI 約 1 秒以上；一個送簽案例要產好幾份 PDF，
// 這是 CI 分片逾時的主因（#845）。字型位元組不會變，壓縮結果必須整個程序只算一次。

const require = createRequire(import.meta.url);
const pako = require('pako') as { deflate: (data: Uint8Array) => Uint8Array; inflate: (data: Uint8Array) => Uint8Array };

async function renderOne(): Promise<Uint8Array> {
  const w = await createPdfWriter();
  w.text('租賃契約書　第一條　測試字：龜鬱', 12);
  return w.doc.save();
}

/** PDF 內最大的資料流，也就是內嵌字型；回傳解壓後的位元組。 */
async function embeddedFontBytes(pdf: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf);
  let best: PDFRawStream | undefined;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && (!best || obj.getContentsSize() > best.getContentsSize())) best = obj;
  }
  expect(best?.dict.get(PDFName.of('Filter'))?.toString()).toBe('/FlateDecode');
  return pako.inflate(best!.getContents());
}

describe('內嵌字型的壓縮結果在程序內共用', () => {
  it('第二份起不再壓縮整個字型，而且每份 PDF 內嵌的字型與原檔逐位元相同', async () => {
    const fontBytes = loadFontBytes();
    const first = await renderOne(); // 暖機：第一份允許付一次壓縮成本

    const spy = vi.spyOn(pako, 'deflate');
    const second = await renderOne();
    const third = await renderOne();
    const sizes = spy.mock.calls.map(([data]) => data.length);
    spy.mockRestore();

    expect(sizes.filter((n) => n >= fontBytes.length)).toEqual([]);
    for (const pdf of [first, second, third]) {
      expect(Buffer.compare(Buffer.from(await embeddedFontBytes(pdf)), fontBytes)).toBe(0);
    }
  });

  it('字型檔本身沒被改動', () => {
    expect(fs.statSync('assets/fonts/NotoSansTC-Regular.ttf').size).toBe(loadFontBytes().length);
  });
});

describe('字寬量測結果在程序內共用', () => {
  it('同一段文字、同一字級只量一次，換一份 PDF 也一樣；結果與字型直接量的相同', async () => {
    const text = '第一條　租賃標的：龜鬱 ABC 123，簽約日';
    const a = await createPdfWriter();
    const direct = a.font.widthOfTextAtSize(text, 12);
    expect(a.textWidth(text, 12)).toBe(direct);

    const b = await createPdfWriter();
    const spy = vi.spyOn(b.font, 'widthOfTextAtSize');
    expect(b.textWidth(text, 12)).toBe(direct);
    expect(spy).not.toHaveBeenCalled();
    expect(b.textWidth(text, 10)).toBeCloseTo((direct * 10) / 12, 6);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
