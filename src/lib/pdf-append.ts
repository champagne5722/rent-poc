import { PDFDocument } from 'pdf-lib';

/** 把 `extra` 的每一頁接在 `base` 後面。紙本簽署時，兩份文件要一起列印（#855）。 */
export async function appendPdf(base: Uint8Array, extra: Uint8Array): Promise<Uint8Array> {
  const merged = await PDFDocument.load(base);
  const source = await PDFDocument.load(extra);
  for (const page of await merged.copyPages(source, source.getPageIndices())) merged.addPage(page);
  return merged.save();
}
