'use client';

// 資產詳情的「刊登」區（#965，ADR-0101）：顯示這個租賃單位的刊登狀態，並能建立、修改、管理照片、發布、下架。
// 沒有刊登時建立；有刊登時顯示狀態、內容與下架原因。能做的才有按鈕；不能做的寫原因，不給會失敗的按鈕。
// 被 API 擋下的原因（物件未核對、單位已出租、地址讀不到、禁用字串、沒有標位置）原文顯示 API 回的訊息，畫面不預判。
// 發布與下架都先出確認視窗（#984）：發布讓前台任何人都看得到，視窗列出會公開的標題、租金、位置與指定的經紀人。
// 建立與修改的欄位 9 個，放在側邊抽屜（ListingForm）。動作的結果寫在區塊裡的狀態文字，成功後重新讀取頁面。

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { NativeSelect } from '@/components/reui/ui/native-select';
import type { ApiCallResult } from '@/lib/api-call';
import type { AssetListingView } from '@/lib/asset-detail/listing';
import { LISTING_TEXT, listingActions, locationReminder, markedLocationOf, publishBlockedReason, publishConfirmRows, publishListingRequest, unlistListingRequest, unlistReasonText } from '@/lib/listings/display';
import type { Listing } from '@/lib/listings/repository';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { statusPresentation } from '@/lib/status-presentation';
import ListingForm from './ListingForm';
import ListingPhotos from './ListingPhotos';

const PUBLISH_REASON_ID = 'listing-publish-reason';
const money = (n: number) => `$${n.toLocaleString('en-US')}`;
const dash = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : v);

function Summary({ listing }: { listing: Listing }) {
  const rows: [string, string | number][] = [
    ['標題', listing.title],
    ['租金', money(listing.rent)],
    ['押金', money(listing.deposit)],
    ['管理費', money(listing.management_fee)],
    ['可入住日', dash(listing.available_from)],
    ['屋齡', listing.building_age === null ? '—' : `${listing.building_age} 年`],
    ['法定用途', dash(listing.legal_use)],
    ['位置', markedLocationOf(listing) ? LISTING_TEXT.location.summaryMarked : LISTING_TEXT.location.summaryMissing],
    ['說明', dash(listing.description)],
    ['刊登者標示', listing.lister_label],
    ...(listing.published_at ? ([['發布時間', formatTaipeiDateTime(listing.published_at)]] as [string, string][]) : []),
    ...(listing.unlisted_at ? ([['下架時間', formatTaipeiDateTime(listing.unlisted_at)]] as [string, string][]) : []),
  ];
  return (
    <dl className="grid grid-cols-[7em_1fr] gap-x-3 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 whitespace-pre-line break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function ListingSection({ view }: { view: AssetListingView }) {
  const { listing, canEdit, canPublish, canRemovePhotos, blockedReason, brokers, place, propertyId } = view;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [broker, setBroker] = useState('');
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const working = busy || refreshing;

  const done = (message: string) => {
    setFeedback({ ok: true, message });
    startRefresh(() => router.refresh());
  };
  const run = async (action: () => Promise<ApiCallResult<unknown>>, success: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      const result = await action();
      if (result.ok) done(success);
      else setFeedback({ ok: false, message: result.message });
    } finally {
      setBusy(false);
    }
  };

  const actions = listing ? listingActions(listing.status) : null;
  const reminder = listing ? locationReminder(listing) : null;
  const status = listing ? statusPresentation('listing', listing.status) : null;
  const unlistReason = listing ? unlistReasonText(listing) : null;
  const needBroker = Boolean(listing && canPublish && actions?.publish && brokers);
  // 條件不齊時停用發布並在按鈕旁寫原因（#985）。伺服端的 409 還在，畫面只是第一道
  const publishReason = listing && canPublish && actions?.publish ? publishBlockedReason(listing, place.area) : null;
  const publishDisabled = working || (needBroker && broker === '') || publishReason !== null;

  return (
    <section aria-label={LISTING_TEXT.cardTitle}>
      <div className="flex min-h-9 flex-wrap items-center gap-2 text-sm">
        <h2 className="font-medium">{LISTING_TEXT.cardTitle}</h2>
        {status && <Badge variant="outline">{status.label}</Badge>}
        {unlistReason && <span className="text-muted-foreground">{unlistReason}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {canEdit && listing && (
            <Button size="sm" variant="outline" disabled={working} onClick={() => setOpen(true)}>
              {LISTING_TEXT.editButton}
            </Button>
          )}
          {publishReason && (
            <span id={PUBLISH_REASON_ID} className="text-xs text-muted-foreground">
              {publishReason}
            </span>
          )}
          {listing && canPublish && actions?.publish && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="sm" variant="outline" disabled={publishDisabled} aria-busy={working} aria-describedby={publishReason ? PUBLISH_REASON_ID : undefined}>
                  {LISTING_TEXT.publishButton}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{LISTING_TEXT.publishConfirm.title}</AlertDialogTitle>
                  <AlertDialogDescription>{LISTING_TEXT.publishConfirm.description}</AlertDialogDescription>
                </AlertDialogHeader>
                <dl className="grid grid-cols-[7em_1fr] gap-x-3 gap-y-1.5 text-sm">
                  {publishConfirmRows(listing, brokers?.find((b) => b.employmentId === broker)?.name ?? null).map(([label, value]) => (
                    <div key={label} className="contents">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 break-words">{value}</dd>
                    </div>
                  ))}
                </dl>
                <AlertDialogFooter>
                  <AlertDialogCancel>{LISTING_TEXT.publishConfirm.cancel}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void run(() => publishListingRequest(listing.id, broker || undefined), LISTING_TEXT.published)}>{LISTING_TEXT.publishConfirm.ok}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {listing && canEdit && actions?.unlist && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="sm" variant="outline" disabled={working}>
                  {LISTING_TEXT.unlistButton}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{LISTING_TEXT.unlistConfirm.title}</AlertDialogTitle>
                  <AlertDialogDescription>{LISTING_TEXT.unlistConfirm.description}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{LISTING_TEXT.unlistConfirm.cancel}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void run(() => unlistListingRequest(listing.id), LISTING_TEXT.unlisted)}>{LISTING_TEXT.unlistConfirm.ok}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-4 border-t pt-3">
        {listing ? (
          <>
            <Summary listing={listing} />
            <ListingPhotos listingId={listing.id} photoIds={listing.photo_ids} canManage={canEdit} canRemove={canRemovePhotos} onNotice={(message) => setFeedback(message ? { ok: true, message } : null)} />
            {needBroker && brokers && (
              <div className="flex max-w-sm flex-col gap-1.5 text-sm">
                <label htmlFor="listing-broker" className="font-medium">
                  廣告稿的經紀人
                </label>
                <NativeSelect id="listing-broker" size="sm" className="w-full" value={broker} disabled={brokers.length === 0} onChange={(e) => setBroker(e.target.value)}>
                  <option value="">請選自家的經紀人</option>
                  {brokers.map((b) => (
                    <option key={b.employmentId} value={b.employmentId}>
                      {b.name}
                    </option>
                  ))}
                </NativeSelect>
                <p className="text-xs text-muted-foreground">{brokers.length === 0 ? '目前沒有可簽章的經紀人，請先到執業主體頁完成人員的核對。' : '發布前必須指定，平台會記下這位經紀人與確認的時間。'}</p>
              </div>
            )}
            {blockedReason ? <p className="text-sm text-muted-foreground">{blockedReason}</p> : reminder && !publishReason && <p className="text-sm text-muted-foreground">{reminder}</p>}
          </>
        ) : (
          <div className="flex flex-col items-start gap-2 text-sm">
            <p className={blockedReason ? undefined : 'text-muted-foreground'}>{blockedReason ?? LISTING_TEXT.empty}</p>
            {canEdit && (
              <Button size="sm" variant="outline" disabled={working} onClick={() => setOpen(true)}>
                {LISTING_TEXT.createButton}
              </Button>
            )}
          </div>
        )}
        <p role="status" className={feedback && !feedback.ok ? 'text-sm text-destructive' : 'text-sm text-muted-foreground empty:hidden'}>
          {working ? '處理中…' : (feedback?.message ?? '')}
        </p>
      </div>

      {canEdit && <ListingForm open={open} onOpenChange={setOpen} propertyId={propertyId} listing={listing} place={place} onSaved={done} />}
    </section>
  );
}
