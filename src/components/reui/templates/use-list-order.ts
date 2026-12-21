import { useEffect } from 'react';
import { markOpenedFromList, rememberListOrder } from '@/lib/record-order';

// 列表版型：把列的順序存在這個瀏覽器分頁，詳情頁據此顯示「第 n／共 m」與上一筆、下一筆（#1131，G18）。
// hrefs 是目前條件下的全部列，不只這一頁。
export function useListOrder(hrefs: readonly string[]): void {
  const orderKey = hrefs.join('\n');
  // 只存網址，不存名稱或其他資料。換分頁或資料變了就重存
  useEffect(() => {
    if (!orderKey) return;
    const listPath = window.location.pathname;
    const order = orderKey.split('\n');
    rememberListOrder(listPath, order);
    // 點一列時記下「從列表打開」這一筆；直接打網址的不算（G18）
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('[data-template="list"] a[href]') : null;
      const href = link?.getAttribute('href');
      if (href && order.includes(href)) markOpenedFromList(listPath, href);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [orderKey]);
}
