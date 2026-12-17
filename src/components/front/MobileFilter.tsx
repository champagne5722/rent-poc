import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { FilterBar, type SearchValues } from './SearchFields';
import { cn } from './ui/cn';

// 手機的篩選（#822）：收成一列，寫目前的條件，按下後展開同一份表單。用 <details>，沒有 JavaScript 也能展開。
// 有地圖時標頭不顯示，所以這一列左邊放回首頁的箭頭，展開的表單蓋在地圖上面。

interface Props {
  values: SearchValues;
  hasFilter: boolean;
  /** 找租屋頁有地圖：版面佔滿整個畫面 */
  overMap: boolean;
  /** 一開始就展開。沒有結果時用，小林馬上就能改條件 */
  open?: boolean;
}

export function MobileFilter({ values, hasFilter, overMap, open = false }: Props) {
  const area = `${values.city ?? ''}${values.district ?? ''}` || '雙北各縣市';
  const rent = values.rentMax === undefined ? '月租不限' : `月租 NT$ ${values.rentMax.toLocaleString('en-US')} 以下`;
  return (
    <div className={cn('flex gap-1 bg-background lg:hidden', overMap && 'relative z-40 border-b border-border py-3 pr-5 pl-1')}>
      {overMap ? (
        <Link href="/rent" aria-label="回首頁" className="flex size-12 shrink-0 items-center justify-center rounded-control text-foreground hover:bg-accent">
          <ArrowLeft aria-hidden className="size-5" />
        </Link>
      ) : null}
      <details open={open} className="group min-w-0 flex-1">
        <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-full [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1 rounded-full border border-border px-5 py-1">
            <span className="block truncate text-base leading-5 font-medium text-foreground">{area}</span>
            <span className="block truncate text-xs leading-4 text-muted-foreground">
              {values.propertyType ?? '類型不限'}・{rent}
            </span>
          </span>
          <span className="flex min-h-11 shrink-0 items-center rounded-full border border-border px-4 text-base font-medium text-foreground">
            <span className="group-open:hidden">篩選</span>
            <span className="hidden group-open:inline">收起</span>
          </span>
        </summary>
        <div className={cn('mt-3', overMap && 'absolute inset-x-0 top-full mt-0 border-b border-border bg-background px-5 pt-1 pb-5 shadow-md')}>
          <FilterBar values={values} hasFilter={hasFilter} idPrefix="m" />
        </div>
      </details>
    </div>
  );
}
