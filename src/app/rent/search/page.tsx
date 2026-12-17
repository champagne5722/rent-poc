import type { Metadata } from 'next';
import { FilterBar } from '@/components/front/SearchFields';
import { ListingCard } from '@/components/front/ListingCard';
import { SearchResults } from '@/components/front/map/SearchResults';
import { toMapListings } from '@/components/front/map/map-listing';
import { buttonVariants } from '@/components/front/ui/button';
import { emptyHint, parseFrontSearch, searchHeading, type RawSearchParams } from '@/lib/front/search';
import { SEARCH_LIMIT, searchPublishedListings } from '@/lib/listings/public';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '找租屋' };

// 搜尋結果（page-blocks.md「搜尋結果」）。條件在網址：?city=&district=&type=&rent_max=。
// 有租屋標了位置時是列表加地圖（#821）。沒有結果或全部沒有位置時只有列表，不放空地圖。
export default async function RentSearchPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const search = parseFrontSearch(await searchParams);
  const { count, ...conditions } = search;
  const listings = await searchPublishedListings(conditions);
  const heading = searchHeading(conditions, listings.length);
  const limitNote = listings.length >= SEARCH_LIMIT ? `只顯示最新的 ${SEARCH_LIMIT} 間，加上條件能縮小範圍。` : undefined;

  if (toMapListings(listings).length > 0) {
    return (
      // 桌機的列表與地圖剛好佔滿標頭（64px 加 1px 邊線）以下的畫面
      <div data-wide className="lg:flex lg:h-[calc(100dvh-65px)] lg:flex-col">
        <div className="px-5 pt-8 lg:border-b lg:border-border lg:px-10 lg:py-4">
          <div className="lg:max-w-4xl">
            <FilterBar values={conditions} hasFilter={count > 0} />
          </div>
        </div>
        <SearchResults heading={heading} note={limitNote} listings={listings} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 lg:px-10 lg:py-10">
      <FilterBar values={conditions} hasFilter={count > 0} />
      <h1 className="mt-8 font-heading text-2xl text-foreground sm:text-3xl">{heading}</h1>
      {listings.length > 0 ? (
        <>
          <p className="mt-1 text-sm text-muted-foreground">這些租屋都還沒有標位置</p>
          {limitNote ? <p className="mt-1 text-sm text-muted-foreground">{limitNote}</p> : null}
          <ul className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {listings.map((l) => (
              <li key={l.id}>
                <ListingCard listing={l} as="h2" />
              </li>
            ))}
          </ul>
        </>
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
