'use client';

import { useEffect } from 'react';
import { rememberOpen, touchVisit, trackListingOpen, trackSearchView, whenShown } from '@/lib/front-usage/track';

// 前台的匿名使用紀錄（#824）。三個元件都不畫東西，紀錄在頁面真的打開後才送出。

const LISTING_LINK = /^\/rent\/listings\/([0-9A-Z]{26})$/;

/** 放在前台的 layout：記下從列表或地圖按了哪一間，並在有動作時延長造訪。地圖那一區標 data-usage-source="map"。 */
export function UsageActivity() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest('a') : null;
      const id = link ? LISTING_LINK.exec(link.pathname)?.[1] : undefined;
      if (link && id) rememberOpen(id, link.closest('[data-usage-source="map"]') ? 'map' : 'list');
    };
    document.addEventListener('click', onClick, { capture: true });
    for (const type of ['pointerdown', 'keydown', 'scroll'] as const) addEventListener(type, touchVisit, { passive: true, capture: true });
    return () => {
      document.removeEventListener('click', onClick, { capture: true });
      for (const type of ['pointerdown', 'keydown', 'scroll'] as const) removeEventListener(type, touchVisit, { capture: true });
    };
  }, []);
  return null;
}

export function SearchViewed() {
  useEffect(() => whenShown(trackSearchView), []);
  return null;
}

export function ListingOpened({ id }: { id: string }) {
  useEffect(() => whenShown(() => trackListingOpen(id)), [id]);
  return null;
}
