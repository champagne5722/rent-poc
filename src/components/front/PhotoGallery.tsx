'use client';

import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { ListingPhoto } from './ListingPhoto';
import { cn } from './ui/cn';

// 租屋頁的照片（#866），照 Airbnb 的做法。
// 手機：左右滑動，右下角寫第幾張。桌機：一大四小，按任何一張或「看全部照片」放大。
// 滑動用瀏覽器內建的捲動與對齊，沒有 JavaScript 也能滑。照片都是按鈕，鍵盤按 Tab 就會捲到那一張。

/** 左右滑動的列現在停在第幾張。 */
const slideOf = (row: HTMLUListElement) => (row.clientWidth > 0 ? Math.round(row.scrollLeft / row.clientWidth) : 0);

const ROW = 'flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none]';
const COUNTER = 'tabular rounded-full bg-foreground px-3 py-1 text-sm text-background';
const VIEWER_BUTTON = 'flex size-11 cursor-pointer items-center justify-center rounded-full bg-background text-foreground disabled:cursor-default disabled:opacity-40';

/** 桌機的排法：露出幾張、欄數、第一張佔多大。 */
function desktopLayout(count: number): { shown: number; grid: string; first: string; firstSize: string; restSize: string } {
  if (count === 1) return { shown: 1, grid: 'lg:grid-cols-1', first: '', firstSize: '1072px', restSize: '' };
  if (count === 2) return { shown: 2, grid: 'lg:grid-cols-2', first: '', firstSize: '536px', restSize: '536px' };
  if (count < 5) return { shown: 3, grid: 'lg:grid-cols-3 lg:grid-rows-2', first: 'lg:col-span-2 lg:row-span-2', firstSize: '712px', restSize: '356px' };
  return { shown: 5, grid: 'lg:grid-cols-4 lg:grid-rows-2', first: 'lg:col-span-2 lg:row-span-2', firstSize: '536px', restSize: '268px' };
}

export function PhotoGallery({ title, photoIds }: { title: string; photoIds: readonly string[] }) {
  const [pageIndex, setPageIndex] = useState(0);
  const [viewerIndex, setViewerIndex] = useState(0);
  const viewer = useRef<HTMLUListElement>(null);
  const frame = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const count = photoIds.length;
  const layout = desktopLayout(count);
  const name = (i: number) => `${title}的照片，第 ${i + 1} 張，共 ${count} 張`;

  /** 捲動時更新第幾張，每個畫格最多算一次。 */
  function track(row: HTMLUListElement, set: (i: number) => void) {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      set(slideOf(row));
    });
  }
  function show(i: number, behavior: ScrollBehavior) {
    viewer.current?.scrollTo({ left: i * viewer.current.clientWidth, behavior });
  }
  function open(i: number) {
    dialog.current?.showModal();
    show(i, 'instant');
    setViewerIndex(i); // 位置沒有變時不會有捲動事件
  }
  function step(by: number) {
    show(viewerIndex + by, matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');
  }

  return (
    <section aria-label="租屋照片" className="relative mt-5">
      <ul
        onScroll={(e) => track(e.currentTarget, setPageIndex)}
        className={cn(ROW, 'aspect-[4/3] rounded-card sm:aspect-[16/9] lg:grid lg:aspect-[21/9] lg:gap-2 lg:overflow-hidden', layout.grid)}
      >
        {photoIds.map((id, i) => (
          <li key={id} className={cn('h-full w-full shrink-0 snap-center lg:min-h-0 lg:min-w-0', i === 0 && layout.first, i >= layout.shown && 'lg:hidden')}>
            <button type="button" aria-label={`放大${name(i)}`} onClick={() => open(i)} className="block size-full cursor-pointer bg-transparent focus-visible:-outline-offset-4">
              <ListingPhoto
                photoId={id}
                alt=""
                priority={i === 0}
                // 手機寫一半寬度，瀏覽器才會挑 800 像素的那一張：夠清楚，而且快很多。放大時才載入 1600 像素的
                sizes={`(min-width: 1024px) ${i === 0 ? layout.firstSize : layout.restSize}, 50vw`}
                className="h-full"
              />
            </button>
          </li>
        ))}
      </ul>
      {count > 1 ? (
        <>
          <p aria-hidden className={cn(COUNTER, 'pointer-events-none absolute right-3 bottom-3 lg:hidden')}>
            {pageIndex + 1} / {count}
          </p>
          <button
            type="button"
            onClick={() => open(0)}
            className="absolute right-4 bottom-4 min-h-11 cursor-pointer rounded-control border border-border bg-background px-4 font-medium text-foreground shadow-card hover:bg-accent max-lg:hidden"
          >
            看全部 {count} 張照片
          </button>
        </>
      ) : null}

      <dialog ref={dialog} aria-label={`${title}的照片`} className="m-0 h-dvh max-h-none w-screen max-w-none bg-foreground p-0 text-background">
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between p-3">
            <p role="status" className="tabular px-2">
              {viewerIndex + 1} / {count}
            </p>
            <button type="button" aria-label="關閉照片" onClick={() => dialog.current?.close()} className={VIEWER_BUTTON}>
              <X aria-hidden className="size-5" />
            </button>
          </div>
          <ul ref={viewer} onScroll={(e) => track(e.currentTarget, setViewerIndex)} aria-label="左右滑動看照片" className={cn(ROW, 'min-h-0 flex-1')}>
            {photoIds.map((id, i) => (
              <li key={id} className="h-full w-full shrink-0 snap-center px-2">
                <ListingPhoto photoId={id} alt={name(i)} sizes="100vw" className="h-full bg-transparent object-contain" />
              </li>
            ))}
          </ul>
          {count > 1 ? (
            <div className="flex justify-center gap-4 p-3">
              <button type="button" aria-label="上一張" disabled={viewerIndex === 0} onClick={() => step(-1)} className={VIEWER_BUTTON}>
                <ChevronLeft aria-hidden className="size-5" />
              </button>
              <button type="button" aria-label="下一張" disabled={viewerIndex === count - 1} onClick={() => step(1)} className={VIEWER_BUTTON}>
                <ChevronRight aria-hidden className="size-5" />
              </button>
            </div>
          ) : null}
        </div>
      </dialog>
    </section>
  );
}
