import type { PublishedListing } from '@/lib/listings/public';
import { areaAndRoad, formatRent } from '@/lib/front/format';
import { ListingPhoto } from './ListingPhoto';
import { PhotoPlaceholder } from './PhotoPlaceholder';

// 詢問頁與送出完成頁的租屋摘要：封面、標題、租金、刊登者標示。
export function ListingSummary({ listing, heading }: { listing: PublishedListing; heading: string }) {
  return (
    <section aria-label={heading} className="overflow-hidden rounded-card border border-border bg-background">
      {listing.cover_photo_id ? (
        // 首屏最大的圖，所以馬上載入。詢問頁的手機版與桌機版各放一份摘要，網址相同，只會下載一次
        <ListingPhoto photoId={listing.cover_photo_id} alt="" priority className="aspect-[16/7]" />
      ) : (
        <PhotoPlaceholder area={`${listing.city}${listing.district}`} className="aspect-[16/7]" />
      )}
      <div className="space-y-1 p-4">
        <p className="text-sm text-muted-foreground">{heading}</p>
        <p className="font-medium text-foreground">{listing.title}</p>
        <p className="tabular text-xl font-semibold text-foreground">{formatRent(listing.rent)}</p>
        <p className="text-sm text-muted-foreground">{areaAndRoad(listing)}</p>
        <p className="text-sm font-medium text-trust">{listing.lister_label}</p>
      </div>
    </section>
  );
}
