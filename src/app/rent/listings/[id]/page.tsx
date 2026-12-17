import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { PhotoGallery } from '@/components/front/PhotoGallery';
import { PhotoPlaceholder } from '@/components/front/PhotoPlaceholder';
import { ListingOpened } from '@/components/front/UsageTracking';
import { Badge } from '@/components/front/ui/badge';
import { buttonVariants } from '@/components/front/ui/button';
import { cn } from '@/components/front/ui/cn';
import { areaAndRoad, formatAvailableFrom, formatBuildingAge, formatDeposit, formatManagementFee, formatRent, formatSize, taipeiToday } from '@/lib/front/format';
import { getPublishedListing, type PublishedListing } from '@/lib/listings/public';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const listing = await getPublishedListing((await params).id);
  return { title: listing ? listing.title : '找不到這間租屋' };
}

const ADDRESS_NOTE = '確切地址與門牌，由刊登者聯絡你之後提供。';
const NO_DEPOSIT_NOTE = '平台不收定金，也不替你約時間。';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 border-t border-border pt-6">
      <h2 className="font-heading text-xl text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Facts({ listing, today }: { listing: PublishedListing; today: string }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
      <dt className="text-muted-foreground">月租</dt>
      <dd className="tabular font-semibold text-foreground">{formatRent(listing.rent)}</dd>
      <dt className="text-muted-foreground">押金</dt>
      <dd className="tabular text-foreground">{formatDeposit(listing.deposit, listing.rent)}</dd>
      <dt className="text-muted-foreground">管理費</dt>
      <dd className="tabular text-foreground">{formatManagementFee(listing.management_fee).replace(/^管理費 /, '')}</dd>
      <dt className="text-muted-foreground">可入住</dt>
      <dd className="text-foreground">{formatAvailableFrom(listing.available_from, today)}</dd>
    </dl>
  );
}

// 租屋頁（page-blocks.md「租屋頁」）。格式錯誤、不存在與已下架的租屋都走 notFound（ADR-0028）。
export default async function RentListingPage({ params }: Props) {
  const listing = await getPublishedListing((await params).id);
  if (!listing) notFound();
  const today = taipeiToday();
  const inquiryHref = `/rent/listings/${listing.id}/inquiry`;
  const conditions = [listing.building_age === null ? null : formatBuildingAge(listing.building_age), listing.legal_use ? `法定用途：${listing.legal_use}` : null].filter(Boolean);
  const subtitle = [areaAndRoad(listing), listing.property_type, listing.size === null ? null : formatSize(listing.size)].filter(Boolean).join('・');
  return (
    <div className="mx-auto max-w-6xl px-5 pb-28 pt-6 lg:px-10 lg:pb-14">
      <ListingOpened id={listing.id} />
      <Link href="/rent/search" className="-ml-2 inline-flex min-h-11 items-center gap-1 px-2 text-trust hover:underline">
        <ArrowLeft aria-hidden="true" className="size-4" />
        回到搜尋結果
      </Link>
      <h1 className="mt-2 font-heading text-2xl text-foreground sm:text-3xl">{listing.title}</h1>
      <p className="mt-1 text-muted-foreground">{subtitle}</p>
      {listing.photo_ids.length > 0 ? (
        <PhotoGallery title={listing.title} photoIds={listing.photo_ids} />
      ) : (
        <PhotoPlaceholder area={`${listing.city}${listing.district}`} className="mt-5 aspect-[16/9] rounded-card sm:aspect-[21/9]" />
      )}

      <div className="mt-8 grid gap-10 lg:grid-cols-[1fr_360px]">
        <div className="space-y-8">
          <Section title="基本資料">
            <Facts listing={listing} today={today} />
          </Section>
          <Section title="這間租屋">
            <p className="whitespace-pre-line text-foreground">{listing.description}</p>
          </Section>
          {listing.equipment.length > 0 ? (
            <Section title="設備">
              <ul className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                {listing.equipment.map((e) => (
                  <li key={e.name} className="text-foreground">
                    {e.name}
                    {e.quantity > 1 ? <span className="tabular text-muted-foreground">　× {e.quantity}</span> : null}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          {conditions.length > 0 ? (
            <Section title="租屋條件">
              <ul className="space-y-1">
                {conditions.map((c) => (
                  <li key={c} className="text-foreground">
                    {c}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          <Section title="位置">
            <p className="text-foreground">{listing.public_address}</p>
            <p className="text-sm text-muted-foreground">{ADDRESS_NOTE}</p>
          </Section>
          <Section title="刊登者">
            <p>
              <Badge variant="trust">
                <ShieldCheck aria-hidden="true" className="size-4" />
                {listing.lister_label}
              </Badge>
            </p>
            <p className="text-sm text-muted-foreground">平台已核對這間租屋的所有權文件。</p>
          </Section>
        </div>

        {/* 桌機：右欄固定的詢問卡 */}
        <aside aria-label="詢問刊登者" className="hidden lg:block">
          <div className="sticky top-6 space-y-4 rounded-card border border-border bg-background p-5 shadow-card">
            <Facts listing={listing} today={today} />
            <Link href={inquiryHref} className={cn(buttonVariants({ size: 'lg' }), 'w-full')}>
              詢問刊登者
            </Link>
            <p className="text-sm text-muted-foreground">{NO_DEPOSIT_NOTE}</p>
          </div>
        </aside>
      </div>

      {/* 手機：底部固定列，左邊月租，右邊「詢問刊登者」 */}
      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-border bg-background lg:hidden">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3">
          <div>
            <p className="tabular text-lg font-semibold text-foreground">{formatRent(listing.rent)}</p>
            <p className="text-xs text-muted-foreground">{NO_DEPOSIT_NOTE}</p>
          </div>
          <Link href={inquiryHref} className={cn(buttonVariants({ size: 'lg' }), 'shrink-0')}>
            詢問刊登者
          </Link>
        </div>
      </div>
    </div>
  );
}
