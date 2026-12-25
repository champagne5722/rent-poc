'use client';

import { useCallback, useEffect, useState } from 'react';
import { pageMapFromTexts, type PdfPageMap } from '@/lib/pdf-layout';

// 在瀏覽器把 PDF 逐頁畫成圖，並從文字找出簽名頁與附件頁。簽名框編輯器用。

const RENDER_WIDTH = 680;

export interface RenderedPage {
  index: number;
  dataUrl: string;
  cssWidth: number;
  cssHeight: number;
}

export interface PdfPages {
  /** 最近一次讀完的頁面。換來源時先留著舊的，新的讀完才換，預覽不閃爍。還沒讀完過是 null。 */
  pages: RenderedPage[] | null;
  pageMap: PdfPageMap | null;
  /** 上面兩項是不是目前這個來源的。重新讀取中與讀取失敗時是 false：舊的頁數不能拿來判斷框在不在頁上。 */
  current: boolean;
  /** 目前這個來源讀取失敗的原因。 */
  error: string | null;
  /** 重新讀取同一份合約。只重讀 PDF：呼叫端的簽名框與其他狀態不動，元件不重新掛載。 */
  reload: () => void;
  /** 重新讀取還沒有結果。 */
  reloading: boolean;
}

/** @param onPageMap 讀完回報頁面地圖。必須是穩定的函式，否則每次渲染都會重讀。 */
export function usePdfPages(source: string | null, onPageMap?: (pages: PdfPageMap) => void): PdfPages {
  // 結果連同它的來源一起存，才知道是不是目前這一份
  const [loaded, setLoaded] = useState<{ source: string; pages: RenderedPage[]; pageMap: PdfPageMap } | null>(null);
  const [failed, setFailed] = useState<{ source: string; message: string } | null>(null);
  // 按重新讀取就加一，重跑下面的讀取；reloading 到有結果（成功或失敗）為止
  const [attempt, setAttempt] = useState(0);
  const [reloading, setReloading] = useState(false);
  const reload = useCallback(() => {
    setReloading(true);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (source === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const doc = await pdfjs.getDocument({ url: source }).promise;
        const rendered: RenderedPage[] = [];
        const texts: string[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          texts.push(((await page.getTextContent()).items as { str?: string }[]).map((item) => item.str ?? '').join(''));
          const base = page.getViewport({ scale: 1 });
          const scale = RENDER_WIDTH / base.width;
          const viewport = page.getViewport({ scale: scale * 2 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
          rendered.push({ index: i - 1, dataUrl: canvas.toDataURL('image/png'), cssWidth: RENDER_WIDTH, cssHeight: (base.height / base.width) * RENDER_WIDTH });
          if (cancelled) return;
        }
        if (cancelled) return;
        const map = pageMapFromTexts(texts);
        setFailed(null);
        setReloading(false);
        setLoaded({ source, pages: rendered, pageMap: map });
        onPageMap?.(map);
      } catch (e) {
        if (!cancelled) {
          setFailed({ source, message: e instanceof Error ? e.message : 'PDF 載入失敗' });
          setReloading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [source, onPageMap, attempt]);

  return { pages: loaded?.pages ?? null, pageMap: loaded?.pageMap ?? null, current: loaded !== null && loaded.source === source, error: failed !== null && failed.source === source ? failed.message : null, reload, reloading };
}
