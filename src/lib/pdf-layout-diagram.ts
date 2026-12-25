// 位置格局示意圖頁的畫法（#1337）。放在整份契約書的最後，所以簽名頁與各附件頁的頁碼都不變。
// 版面：另起一頁，標題、一行門牌與租賃範圍，其餘空間放圖，等比例縮放、置中。

import { ANNEX_TITLE_GAP_AFTER, ANNEX_TITLE_SIZE, BODY_SIZE, MARGIN, PAGE_W } from './pdf-layout';
import type { Writer } from './pdf';
import { LAYOUT_DIAGRAM_PAGE_TITLE, LayoutDiagramMissingError, layoutDiagramCaption, type LayoutDiagramPrint } from './lease-premises/layout-diagram-page';
import type { PremisesClauseFields } from './lease-notice/premises-clause';

/** 圖與說明之間留的空白。 */
const IMAGE_GAP = 10;

export async function drawLayoutDiagramPage(w: Writer, fields: PremisesClauseFields, diagram: LayoutDiagramPrint | undefined): Promise<void> {
  // 沒有圖就停止：寧可讓預覽與送簽失敗，也不印出沒有圖的一頁
  if (diagram === undefined) throw new LayoutDiagramMissingError();
  w.addPage();
  w.center(LAYOUT_DIAGRAM_PAGE_TITLE, ANNEX_TITLE_SIZE, ANNEX_TITLE_GAP_AFTER);
  w.text(layoutDiagramCaption(fields), BODY_SIZE, { gapAfter: IMAGE_GAP });
  if (diagram === 'measure') return;
  const image = await w.doc.embedJpg(diagram.jpeg);
  const maxWidth = PAGE_W - MARGIN * 2;
  const maxHeight = w.y - MARGIN;
  const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  w.page.drawImage(image, { x: (PAGE_W - width) / 2, y: w.y - height, width, height });
  w.y -= height;
}
