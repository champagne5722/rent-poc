'use client';

import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PublishedListing } from '@/lib/listings/public';
import { ListingCard } from '../ListingCard';
import { cn } from '../ui/cn';
import { ListingMap, type ListingMapHandle } from './ListingMap';
import { toMapListings } from './map-listing';
import { PreviewCard } from './PreviewCard';

// 找租屋的列表與地圖（#821）。桌機是左列表、右地圖，列表自己捲動，地圖固定。
// 列表在伺服器就畫好，沒有 JavaScript 或地圖載入失敗時照常可用。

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
  const map = useRef<ListingMapHandle>(null);

  const mapListings = useMemo(() => toMapListings(listings), [listings]);
  const missing = listings.length - mapListings.length;
  const selected = selection ? selection.ids.flatMap((id) => listings.find((l) => l.id === id) ?? []) : [];
  const selectedId = selection?.ids[selection.index] ?? null;

  function close() {
    if (selectedId) map.current?.focusPin(selectedId);
    setSelection(null);
  }

  return (
    <div className="lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-2">
      <section aria-label="租屋列表" className="px-5 py-8 lg:overflow-y-auto lg:py-6 lg:pr-6 lg:pl-10">
        <h1 className="font-heading text-2xl text-foreground sm:text-3xl lg:text-2xl">{heading}</h1>
        {note ? <p className="mt-1 text-sm text-muted-foreground">{note}</p> : null}
        {missing > 0 ? <p className="mt-1 hidden text-sm text-muted-foreground lg:block">另有 {missing} 間沒有標在地圖上</p> : null}
        <ul className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fill,minmax(240px,1fr))] lg:gap-4">
          {listings.map((l) => (
            <li key={l.id} className={cn('rounded-card', selectedId === l.id && 'ring-2 ring-primary')}>
              <ListingCard listing={l} as="h2" onHighlight={(on) => setHovered(on ? l.id : null)} />
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="租屋地圖" className="relative hidden lg:block">
        {desktop ? (
          <ListingMap ref={map} listings={mapListings} highlightedId={hovered} selectedId={selectedId} onSelect={(ids) => setSelection({ ids, index: 0 })} onBackground={() => setSelection(null)} />
        ) : null}
        <p className="pointer-events-none absolute top-3 left-3 rounded-control border border-border bg-background px-3 py-1.5 text-sm text-foreground shadow-card">圓圈是大概位置，不是門牌</p>
        {selection && selected.length > 0 ? (
          <div className="absolute bottom-10 left-3 z-30 w-[360px] max-w-[calc(100%-24px)]">
            <PreviewCard key={selection.ids.join()} listings={selected} index={selection.index} onIndex={(index) => setSelection({ ...selection, index })} onClose={close} />
          </div>
        ) : null}
      </section>
    </div>
  );
}
