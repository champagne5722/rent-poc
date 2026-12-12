import Link from 'next/link';
import type { PublishedListing } from '@/lib/listings/public';
import { formatRent, metaLine } from '@/lib/front/format';
import { PhotoPlaceholder } from './PhotoPlaceholder';

// 租屋卡片（page-blocks.md「租屋卡片」）：照片區、租金、標題、類型坪數路段、刊登者標示。整張卡片是一個連結。
export function ListingCard({ listing, as: Heading = 'h3' }: { listing: PublishedListing; as?: 'h2' | 'h3' }) {
  return (
    <Link
      href={`/rent/listings/${listing.id}`}
      className="group block overflow-hidden rounded-card border border-border bg-background shadow-card transition-shadow hover:shadow-md"
    >
      <div className="overflow-hidden">
        <PhotoPlaceholder
          area={`${listing.city}${listing.district}`}
          className="transition-transform duration-300 ease-out motion-safe:group-hover:scale-[1.02]"
        />
      </div>
      <div className="space-y-1 p-4">
        <p className="tabular text-2xl font-semibold text-foreground">{formatRent(listing.rent)}</p>
        <Heading className="line-clamp-2 text-base text-foreground">{listing.title}</Heading>
        <p className="text-sm text-muted-foreground">{metaLine(listing)}</p>
        <p className="pt-1 text-sm font-medium text-trust">{listing.lister_label}</p>
      </div>
    </Link>
  );
}
