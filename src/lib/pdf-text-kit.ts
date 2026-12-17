// 測試用：把產出的 PDF 讀回逐字位置或純文字。對照檔（黃金檔）比對與文件內容的測試共用。

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
}

/** 每頁的文字與位置（PDF 座標，取到小數第二位）。對照檔存的就是這個形狀。 */
export async function readPdfItems(bytes: Uint8Array): Promise<PdfTextItem[][]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const pages: PdfTextItem[][] = [];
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

/** 去掉空白。pdfjs 把全形空白讀成半形，斷行也會切開句子，比對前一律去掉。 */
export function squash(text: string): string {
  return text.replace(/\s/g, '');
}

/** 一頁的純文字，已去掉空白。 */
export function pageText(page: readonly PdfTextItem[]): string {
  return squash(page.map((item) => item.str).join(''));
}
