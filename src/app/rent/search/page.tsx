import type { Metadata } from 'next';
import { FilterBar } from '@/components/front/SearchFields';
import { ListingCard } from '@/components/front/ListingCard';
import { buttonVariants } from '@/components/front/ui/button';
import { emptyHint, parseFrontSearch, searchHeading, type RawSearchParams } from '@/lib/front/search';
import { SEARCH_LIMIT, searchPublishedListings } from '@/lib/listings/public';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '找租屋' };

// 搜尋結果（page-blocks.md「搜尋結果」）。條件在網址：?city=&district=&type=&rent_max=。Phase 1 不做地圖與排序。
export default async function RentSearchPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const search = parseFrontSearch(await searchParams);
  const { count, ...conditions } = search;
  const listings = await searchPublishedListings(conditions);
  return (
    <div className="mx-auto max-w-6xl px-5 py-8 lg:px-10 lg:py-10">
      <FilterBar values={conditions} hasFilter={count > 0} />
      <h1 className="mt-8 font-heading text-2xl text-foreground sm:text-3xl">{searchHeading(conditions, listings.length)}</h1>
      {listings.length >= SEARCH_LIMIT ? <p className="mt-1 text-sm text-muted-foreground">只顯示最新的 {SEARCH_LIMIT} 間，加上條件能縮小範圍。</p> : null}
      {listings.length > 0 ? (
        <ul className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {listings.map((l) => (
            <li key={l.id}>
              <ListingCard listing={l} as="h2" />
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-8 max-w-prose space-y-4 rounded-card bg-section p-6">
          <p className="text-foreground">{emptyHint(conditions)}</p>
          {count > 0 ? (
            <a href="/rent/search" className={buttonVariants({ variant: 'outline' })}>
              清除篩選
            </a>
          ) : null}
        </div>
      )}
    </div>
  );
}
