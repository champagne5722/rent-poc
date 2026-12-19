import { Badge } from '@/components/reui/ui/badge';
import type { HostedListing } from '@/lib/listings/hosted-read';
import { UNLIST_REASON_LABEL } from '@/lib/listings/display';
import type { UnlistReason } from '@/lib/listings/repository';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { statusPresentation } from '@/lib/status-presentation';

// 資產詳情的「業者的刊登」區（#1024）：屋主唯讀業者憑包租或委託租賃案件刊登在自己租賃單位上的內容。
// 刊登屬於業者，屋主不能改，所以這裡沒有任何按鈕、輸入欄與連結。沒有業者的刊登時整區不顯示。

const money = (n: number) => `$${n.toLocaleString('en-US')}`;
const CASE_KIND_LABEL: Record<HostedListing['sourceCaseKind'], string> = { master_lease: '包租', letting_mandate: '委託租賃' };

function Row({ listing }: { listing: HostedListing }) {
  const status = statusPresentation('listing', listing.status);
  const reason = listing.status === 'unlisted' && listing.unlistedReason ? UNLIST_REASON_LABEL[listing.unlistedReason as UnlistReason] : null;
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
    <section aria-label="業者的刊登">
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">業者的刊登</h2>
        <span className="tabular-nums text-muted-foreground">{listings.length} 筆</span>
        <span className="text-xs text-muted-foreground">只能查看，內容由刊登的業者管理</span>
      </div>
      <ul className="border-t">
        {listings.map((l) => (
          <Row key={l.id} listing={l} />
        ))}
      </ul>
    </section>
  );
}
