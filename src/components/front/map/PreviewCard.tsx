'use client';

import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import type { PublishedListing } from '@/lib/listings/public';
import { formatRent, metaLine } from '@/lib/front/format';

// 租屋小卡（#821）：按了地圖的租金標籤後，出現在地圖底部。租金、標題、類型坪數路段、刊登者標示。按了進租屋頁。
// 同一棟有好幾間時標籤分不開，小卡用前後按鈕一間一間看。

interface Props {
  listings: readonly PublishedListing[];
  index: number;
  onIndex(index: number): void;
  onClose(): void;
}

const iconButton = 'flex size-11 cursor-pointer items-center justify-center rounded-control bg-transparent text-muted-foreground hover:bg-accent disabled:cursor-default disabled:opacity-40';

export function PreviewCard({ listings, index, onIndex, onClose }: Props) {
  const listing = listings[index];
  const link = useRef<HTMLAnchorElement>(null);
  // 小卡出現時焦點移進來，鍵盤才接得下去。換一間時不動焦點
  useEffect(() => link.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <section aria-label="選取的租屋" data-usage-source="map" className="rounded-card border border-border bg-background shadow-md">
      <div className="flex items-start">
        <Link ref={link} href={`/rent/listings/${listing.id}`} className="min-w-0 flex-1 space-y-0.5 rounded-card p-4 pr-0">
          <p className="tabular text-xl font-semibold text-foreground">{formatRent(listing.rent)}</p>
          <p className="line-clamp-2 text-base text-foreground">{listing.title}</p>
          <p className="text-sm text-muted-foreground">{metaLine(listing)}</p>
          <p className="text-sm font-medium text-trust">{listing.lister_label}</p>
        </Link>
        <button type="button" aria-label="關閉租屋小卡" onClick={onClose} className={iconButton}>
          <X aria-hidden className="size-5" />
        </button>
      </div>
      {listings.length > 1 ? (
        <div className="flex items-center justify-between border-t border-border px-2">
          <button type="button" aria-label="上一間" disabled={index === 0} onClick={() => onIndex(index - 1)} className={iconButton}>
            <ChevronLeft aria-hidden className="size-5" />
          </button>
          <p role="status" className="text-sm text-muted-foreground">
            這個位置的第 {index + 1} 間，共 {listings.length} 間
          </p>
          <button type="button" aria-label="下一間" disabled={index === listings.length - 1} onClick={() => onIndex(index + 1)} className={iconButton}>
            <ChevronRight aria-hidden className="size-5" />
          </button>
        </div>
      ) : null}
    </section>
  );
}
