import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CircleCheck } from 'lucide-react';
import { ListingSummary } from '@/components/front/ListingSummary';
import { buttonVariants } from '@/components/front/ui/button';
import { getPublishedListing } from '@/lib/listings/public';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '詢問已送出' };

const NEXT_STEPS = ['刊登者收到你的聯絡資料，直接與你聯絡。', '你和刊登者約定看屋的時間與地點。', '簽約由刊登者發起，你會收到簽署服務的信。'];

// 送出完成（page-blocks.md「送出完成」）。不顯示填寫的聯絡資料，網址也不帶任何個資。
export default async function RentInquiryDonePage({ params }: { params: Promise<{ id: string }> }) {
  const listing = await getPublishedListing((await params).id);
  if (!listing) notFound();
  return (
    <div className="mx-auto max-w-2xl px-5 py-10 lg:py-16">
      <CircleCheck aria-hidden="true" className="size-12 text-primary" strokeWidth={1.5} />
      <h1 className="mt-4 font-heading text-2xl text-foreground sm:text-3xl">詢問已送出，刊登者會直接與你聯絡。</h1>
      <p className="mt-2 text-muted-foreground">平台已轉交你的聯絡資料，確認信會寄到你填的 Email。看屋由你和刊登者約定，平台不排時段、不帶看、不收定金。</p>
      <div className="mt-8">
        <ListingSummary listing={listing} heading="這次詢問的租屋" />
      </div>
      <section aria-labelledby="next-h" className="mt-8">
        <h2 id="next-h" className="font-heading text-xl text-foreground">
          接下來會發生什麼事
        </h2>
        <ol className="mt-3 list-decimal space-y-2 pl-6 text-foreground marker:text-muted-foreground">
          {NEXT_STEPS.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </section>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <Link href="/rent/search" className={buttonVariants({ size: 'lg' })}>
          繼續看其他租屋
        </Link>
        <Link href={`/rent/listings/${listing.id}`} className={buttonVariants({ variant: 'outline', size: 'lg' })}>
          回到這間租屋
        </Link>
      </div>
    </div>
  );
}
