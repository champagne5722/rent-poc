'use client';

import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PublishedListing } from '@/lib/listings/public';
import { trackMapUse } from '@/lib/front-usage/track';
import { ListingCard } from '../ListingCard';
import { cn } from '../ui/cn';
import { ListingMap, type ListingMapHandle } from './ListingMap';
import { toMapListings } from './map-listing';
import { PreviewCard } from './PreviewCard';
import { SheetHandle } from './SheetHandle';
import type { SheetSize } from './sheet';

// 找租屋的列表與地圖（#821、#822）。
// 桌機：左列表、右地圖，列表自己捲動，地圖固定。
// 手機：地圖在下面一層，列表是蓋在上面的面板，有三種高度。按標籤後面板收起來，底部換成租屋小卡。
// 列表在伺服器就畫好，一開始就是一半高度，所以沒有 JavaScript 或地圖載入失敗時照常可用。

const DESKTOP = '(min-width: 1024px)';

function useDesktop(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = matchMedia(DESKTOP);
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => matchMedia(DESKTOP).matches,
    () => false,
  );
}

/** 面板的位置。Tailwind 只認得寫死的 class，所以數字在這裡再寫一次，sheet.test.ts 檢查和 sheet.ts 相同。 */
export const SHEET_AT: Record<SheetSize | 'hidden', string> = {
  list: 'translate-y-0',
  half: 'translate-y-[47%]',
  map: 'translate-y-[calc(100%-84px)]',
  hidden: 'translate-y-full',
};

/**
 * 地圖只畫到面板的上緣（多 16px 墊在圓角底下），圖資來源才不會被面板蓋住。
 * 變小時等面板的動畫結束才變，中間才不會露出空白。
 */
const MAP_TO: Record<SheetSize | 'hidden', string> = {
  list: 'bottom-[68px]',
  half: 'bottom-[calc(53%-16px)] transition-[bottom] delay-250 duration-0',
  map: 'bottom-[68px]',
  hidden: 'bottom-0',
};

interface Props {
  heading: string;
  /** 標題下的補充，例如「只顯示最新的 60 間」 */
  note?: string;
  listings: readonly PublishedListing[];
}

export function SearchResults({ heading, note, listings }: Props) {
  const desktop = useDesktop();
  const [hovered, setHovered] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ ids: string[]; index: number } | null>(null);
  const [size, setSize] = useState<SheetSize>('half');
  const map = useRef<ListingMapHandle>(null);
  const sheet = useRef<HTMLElement>(null);
  const used = useRef(false);

  const mapListings = useMemo(() => toMapListings(listings), [listings]);
  const missing = listings.length - mapListings.length;
  const selected = selection ? selection.ids.flatMap((id) => listings.find((l) => l.id === id) ?? []) : [];
  const selectedId = selection?.ids[selection.index] ?? null;
  const panel = selection ? 'hidden' : size;

  // 拖動時直接改面板的位置，不經過 React，才跟得上手指。放開後交回給 class
  function moveSheet(top: number | null) {
    const style = sheet.current?.style;
    if (!style) return;
    style.transition = top === null ? '' : 'none';
    style.translate = top === null ? '' : `0 ${top}px`;
  }
  // 只要知道這次有沒有操作地圖，所以同一頁只記一次（#824）
  function reportUse() {
    if (used.current) return;
    used.current = true;
    trackMapUse();
  }
  function dismiss() {
    setSelection(null);
    setSize('map');
  }
  function close() {
    if (selectedId) map.current?.focusPin(selectedId);
    dismiss();
  }

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden lg:grid lg:grid-cols-2">
      <section
        ref={sheet}
        aria-label="租屋列表"
        inert={!desktop && panel === 'hidden'}
        className={cn(
          'absolute inset-0 z-10 flex flex-col rounded-t-card bg-background shadow-sheet transition-[translate] duration-250 ease-out',
          'lg:static lg:block lg:translate-none lg:overflow-y-auto lg:rounded-none lg:px-10 lg:py-6 lg:pr-6 lg:shadow-none',
          SHEET_AT[panel],
        )}
      >
        {/* 手機看得到的標題是把手上的「N 間租屋可以詢問」，完整的標題留給螢幕報讀 */}
        <h1 className="font-heading text-2xl text-foreground max-lg:sr-only">{heading}</h1>
        <div className="lg:hidden">
          <SheetHandle size={size} heightOf={() => sheet.current?.offsetHeight ?? 0} onDrag={moveSheet} onSize={setSize} count={listings.length} />
        </div>
        <div
          inert={!desktop && panel === 'map'}
          className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 lg:overflow-visible lg:p-0', size === 'list' ? 'pb-24' : 'pb-[50dvh]')}
        >
          {note ? <p className="mb-1 text-sm text-muted-foreground lg:mt-1">{note}</p> : null}
          {missing > 0 ? <p className="text-sm text-muted-foreground lg:mt-1">另有 {missing} 間沒有標在地圖上</p> : null}
          <ul className={cn('grid gap-4 sm:grid-cols-2 lg:mt-6 lg:grid-cols-[repeat(auto-fill,minmax(240px,1fr))]', (note || missing > 0) && 'mt-3')}>
            {listings.map((l, i) => (
              <li key={l.id} className={cn('rounded-card', selectedId === l.id && 'ring-2 ring-primary')}>
                <ListingCard listing={l} as="h2" priority={i === 0} onHighlight={(on) => setHovered(on ? l.id : null)} />
              </li>
            ))}
          </ul>
        </div>
        {panel === 'list' ? (
          <button
            type="button"
            onClick={() => setSize('map')}
            className="absolute bottom-6 left-1/2 min-h-12 -translate-x-1/2 cursor-pointer rounded-full bg-foreground px-6 text-base font-medium text-background shadow-md lg:hidden"
          >
            看地圖
          </button>
        ) : null}
      </section>
      <section
        aria-label="租屋地圖"
        inert={!desktop && panel === 'list'}
        // isolate：標籤與按鈕的疊放順序只在地圖內算，不會蓋到面板上面
        className={cn('absolute inset-x-0 top-0 isolate lg:relative lg:inset-auto lg:transition-none', MAP_TO[panel])}
      >
        <ListingMap
          ref={map}
          listings={mapListings}
          highlightedId={hovered}
          selectedId={selectedId}
          compact={!desktop}
          onSelect={(ids) => setSelection({ ids, index: 0 })}
          onBackground={dismiss}
          onUse={reportUse}
        />
        <p
          className={cn(
            'pointer-events-none absolute top-3 left-3 rounded-control border border-border bg-background px-3 py-1.5 text-sm text-foreground shadow-card',
            // 手機的這句話寫在面板上，面板收起來時才換到地圖上
            !selection && 'max-lg:hidden',
          )}
        >
          圓圈是大概位置，不是門牌
        </p>
        {selection && selected.length > 0 ? (
          <div className="absolute inset-x-3 bottom-10 z-30 lg:right-auto lg:w-[360px] lg:max-w-[calc(100%-24px)]">
            <PreviewCard key={selection.ids.join()} listings={selected} index={selection.index} onIndex={(index) => setSelection({ ...selection, index })} onClose={close} />
          </div>
        ) : null}
      </section>
    </div>
  );
}
