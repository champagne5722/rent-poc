import { frontPhotoUrl, LISTING_PHOTO_EDGES } from '@/lib/listings/photo-request';
import { cn } from './ui/cn';

interface Props {
  photoId: string;
  /** 照片說明。旁邊已經有標題時給空字串，螢幕報讀才不會重複唸 */
  alt: string;
  /** 這張照片在畫面上的寬度，瀏覽器用它挑尺寸。不給時一律用小的那一張 */
  sizes?: string;
  /** 一個畫面只給最大的那一張：馬上載入，其餘捲到附近才載入 */
  priority?: boolean;
  className?: string;
}

// 租屋照片（#866）。伺服器已存好兩種尺寸的 WebP，所以不經 next/image 的最佳化服務。
// 寬高只給瀏覽器預留比例，實際大小由 className 決定，載入時版面不跳動。
// 其他照片標成低優先：手機網路慢時，不和首屏最大的那一張搶頻寬（#866 量過，不標時 LCP 超過 2.5 秒）。
export function ListingPhoto({ photoId, alt, sizes, priority = false, className }: Props) {
  const { card, full } = LISTING_PHOTO_EDGES;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={frontPhotoUrl(photoId, 'card')}
      srcSet={sizes ? `${frontPhotoUrl(photoId, 'card')} ${card}w, ${frontPhotoUrl(photoId, 'full')} ${full}w` : undefined}
      sizes={sizes}
      alt={alt}
      width={card}
      height={(card * 3) / 4}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'low'}
      decoding="async"
      className={cn('block h-auto w-full bg-section object-cover', className)}
    />
  );
}
