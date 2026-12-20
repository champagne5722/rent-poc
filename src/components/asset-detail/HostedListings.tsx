import Image from 'next/image';
import { Badge } from '@/components/reui/ui/badge';
import type { HostedListing } from '@/lib/listings/hosted-read';
import { unlistReasonText } from '@/lib/listings/display';
import { frontPhotoUrl } from '@/lib/listings/photo-request';
import type { UnlistReason } from '@/lib/listings/repository';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { statusPresentation } from '@/lib/status-presentation';
import { money, Section } from './shared';

// 資產詳情的「業者的刊登」區（#1024）：屋主唯讀業者憑包租或委託租賃案件刊登在自己租賃單位上的內容。
// 刊登屬於業者，屋主不能改，所以這裡沒有任何按鈕、輸入欄與連結。照片唯讀：公開中的刊登顯示前台同一批照片，已下架的不顯示照片區（#1111）。沒有業者的刊登時整區不顯示。

const CASE_KIND_LABEL: Record<HostedListing['sourceCaseKind'], string> = { master_lease: '包租', letting_mandate: '委託租賃' };

function Photos({ listing }: { listing: HostedListing }) {
  // 已下架的刊登不顯示照片區：下架後的照片由屋主的讀取函式另外處理（#1024 決定，接在 #1151）
  if (listing.status !== 'published') return null;
  if (listing.photoIds.length === 0) return <p className="text-xs text-muted-foreground">這筆刊登還沒有照片</p>;
  return (
    <section aria-label="照片" className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium">照片（{listing.photoIds.length}）</h3>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {listing.photoIds.map((id, i) => {
          const label = `第 ${i + 1} 張照片`;
          return (
            <li key={id}>
              <Image className="aspect-[4/3] w-full rounded-md border object-cover" src={frontPhotoUrl(id, 'card')} alt={i === 0 ? `${label}，封面` : label} width={240} height={180} unoptimized />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Row({ listing }: { listing: HostedListing }) {
  const status = statusPresentation('listing', listing.status);
  const reason = unlistReasonText({ status: listing.status, unlisted_reason: listing.unlistedReason as UnlistReason | null });
  const rows: [string, string][] = [
    ['租金', money(listing.rent)],
    ['押金', money(listing.deposit)],
    ['管理費', money(listing.managementFee)],
    ['公開地址', listing.publicAddress],
    ...(listing.publishedAt ? ([['發布時間', formatTaipeiDateTime(listing.publishedAt)]] as [string, string][]) : []),
    ...(listing.unlistedAt ? ([['下架時間', formatTaipeiDateTime(listing.unlistedAt)]] as [string, string][]) : []),
  ];
  return (
    <li className="flex flex-col gap-1.5 border-b px-1 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium">{listing.title}</span>
        <Badge variant="outline">{status.label}</Badge>
        {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
      </div>
      <p className="text-xs text-muted-foreground">
        {listing.listerLabel}・{CASE_KIND_LABEL[listing.sourceCaseKind]}
      </p>
      <Photos listing={listing} />
      <dl className="grid grid-cols-[7em_1fr] gap-x-3 gap-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

export default function HostedListings({ listings }: { listings: HostedListing[] }) {
  if (listings.length === 0) return null;
  return (
    <Section title="業者的刊登" count={`${listings.length} 筆`}>
      <p className="pb-1 text-xs text-muted-foreground">只能查看，內容由刊登的業者管理</p>
      <ul className="border-t">
        {listings.map((l) => (
          <Row key={l.id} listing={l} />
        ))}
      </ul>
    </Section>
  );
}
