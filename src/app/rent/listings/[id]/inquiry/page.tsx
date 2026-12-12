import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { InquiryForm } from '@/components/front/InquiryForm';
import { ListingSummary } from '@/components/front/ListingSummary';
import { INQUIRY_NOTICE_TEXT, INQUIRY_NOTICE_VERSION } from '@/lib/inquiries/notice';
import { getPublishedListing } from '@/lib/listings/public';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '詢問刊登者' };

// 詢問（page-blocks.md「詢問」）。手機：摘要在表單上方。桌機：摘要在右欄。
// 個資告知全文來自 src/lib/inquiries/notice.ts，由伺服器端傳給表單。
export default async function RentInquiryPage({ params }: { params: Promise<{ id: string }> }) {
  const listing = await getPublishedListing((await params).id);
  if (!listing) notFound();
  return (
    <div className="mx-auto max-w-6xl px-5 py-6 lg:px-10 lg:pb-14">
      <Link href={`/rent/listings/${listing.id}`} className="-ml-2 inline-flex min-h-11 items-center gap-1 px-2 text-trust hover:underline">
        <ArrowLeft aria-hidden="true" className="size-4" />
        回到這間租屋
      </Link>
      <div className="mt-2 grid gap-8 lg:grid-cols-[1fr_360px]">
        <div className="lg:order-1">
          <h1 className="font-heading text-2xl text-foreground sm:text-3xl">詢問刊登者</h1>
          <p className="mt-2 max-w-prose text-muted-foreground">平台把你的聯絡資料轉交給刊登者，刊登者會直接聯絡你。看屋的時間與地點，由你和刊登者約定。</p>
          <div className="mt-6 lg:hidden">
            <ListingSummary listing={listing} heading="你要詢問的租屋" />
          </div>
          <div className="mt-6 max-w-xl">
            <InquiryForm listingId={listing.id} noticeVersion={INQUIRY_NOTICE_VERSION} noticeText={INQUIRY_NOTICE_TEXT} />
          </div>
        </div>
        <aside className="hidden lg:order-2 lg:block">
          <div className="sticky top-6">
            <ListingSummary listing={listing} heading="你要詢問的租屋" />
          </div>
        </aside>
      </div>
    </div>
  );
}
