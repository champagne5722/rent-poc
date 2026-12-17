import type { Metadata } from 'next';
import { FRONT_BRAND } from '@/components/front/FrontChrome';
import { ListingCard } from '@/components/front/ListingCard';
import { AreaFields } from '@/components/front/AreaFields';
import { TypeAndRentFields } from '@/components/front/SearchFields';
import { Button } from '@/components/front/ui/button';
import { searchPublishedListings } from '@/lib/listings/public';
import Link from 'next/link';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: { absolute: `${FRONT_BRAND}：找租屋，直接詢問刊登者` } };

const STEPS = [
  { title: '找租屋，送出詢問', body: '填姓名、手機與 Email。不用建立帳號，不用上傳證件。' },
  { title: '刊登者直接與你聯絡', body: '看屋的時間與地點，由你和刊登者約定。平台不排時段、不帶看、不收定金。' },
  { title: '刊登者發起簽約', body: '簽約由刊登者發起，你會收到簽署服務的信。' },
];

// 首頁（page-blocks.md「首頁」）：主視覺與句子式搜尋、剛上架、流程。主視覺不放圖。
export default async function RentHomePage() {
  const latest = (await searchPublishedListings({})).slice(0, 8);
  return (
    <>
      <section aria-labelledby="hero-h" className="mx-auto max-w-6xl px-5 py-10 lg:px-10 lg:py-20">
        <div className="max-w-2xl">
          <h1 id="hero-h" className="font-heading text-3xl leading-tight text-foreground sm:text-5xl">
            找一間租屋，直接問刊登者。
          </h1>
          <p className="mt-4 text-lg text-muted-foreground">每一間租屋都由屋主本人刊登。詢問前不用註冊，填好聯絡資料就能送出。</p>
          <form action="/rent/search" method="get" role="search" aria-label="找租屋" className="mt-8 space-y-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-3 text-lg">
              <span>我想在</span>
              <AreaFields className="inline-block w-auto" />
              <span>找</span>
              <TypeAndRentFields values={{}} className="inline-block w-auto" />
            </div>
            <Button type="submit" size="lg" className="w-full sm:w-auto">
              看租屋
            </Button>
          </form>
        </div>
      </section>

      {latest.length > 0 ? (
        <section aria-labelledby="new-h" className="bg-section py-10 lg:py-14">
          <div className="mx-auto max-w-6xl px-5 lg:px-10">
            <div className="flex items-baseline justify-between gap-4">
              <h2 id="new-h" className="font-heading text-2xl text-foreground">
                剛上架
              </h2>
              <Link href="/rent/search" className="inline-flex min-h-11 items-center text-trust underline underline-offset-4">
                看全部租屋
              </Link>
            </div>
            <ul className="-mx-5 mt-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-5 pb-2 lg:mx-0 lg:grid lg:grid-cols-4 lg:overflow-visible lg:px-0">
              {latest.map((l, i) => (
                <li key={l.id} className="w-[78%] shrink-0 snap-start sm:w-[44%] lg:w-auto">
                  <ListingCard listing={l} priority={i === 0} />
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      <section aria-labelledby="how-h" className="mx-auto grid max-w-6xl gap-8 px-5 py-10 lg:grid-cols-2 lg:px-10 lg:py-16">
        <h2 id="how-h" className="font-heading text-2xl text-foreground sm:text-3xl">
          不用註冊，從詢問到簽約都由刊登者接手。
        </h2>
        <ol className="space-y-5">
          {STEPS.map((s, i) => (
            <li key={s.title} className="flex gap-4">
              <span aria-hidden="true" className="tabular flex size-9 shrink-0 items-center justify-center rounded-full bg-accent font-medium text-primary">
                {i + 1}
              </span>
              <div>
                <h3 className="font-medium text-foreground">{s.title}</h3>
                <p className="text-muted-foreground">{s.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
