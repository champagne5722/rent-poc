'use client';

// 物件詳情的「刊登」區（#763，ADR-0101）：沒有刊登時建立；有刊登時顯示狀態、內容與下架原因，並能修改、發布、下架。
// 被 API 擋下的原因（物件未核對、單位已出租、地址讀不到、禁用字串）原文顯示 API 回的訊息，畫面不預判。
// 按鈕都是 default：物件詳情頁頁首已有一顆 primary（新增分租單位），每個畫面至多一顆（backoffice-ui）。
// 沒有標位置就不能發布，由 API 擋下；卡片先寫出提醒（#823）。
// 建立與修改的欄位有 9 個，放抽屜（K30：6 到 12 個欄位用抽屜）。

import { useState } from 'react';
import { App as AntApp, Button, Card, Descriptions, Drawer, Flex, Form, Input, InputNumber, Popconfirm, Select, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import CardNote from '@/components/page/CardNote';
import EmptyState from '@/components/page/EmptyState';
import StatusTag from '@/components/StatusTag';
import type { ApiCallResult } from '@/lib/api-call';
import { BANNED_PHRASES, type MarkedLocation } from '@/lib/listings/input';
import {
  createListingRequest,
  LISTING_TEXT,
  listingActions,
  listingFormInitial,
  locationReminder,
  markedLocationOf,
  publishListingRequest,
  unlistListingRequest,
  unlistReasonText,
  updateListingRequest,
  type ListingFormValues,
} from '@/lib/listings/display';
import type { Listing } from '@/lib/listings/repository';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import ListingPhotos from './ListingPhotos';
import LocationPicker from './LocationPicker';

/** 標位置時，地圖從哪裡開始看。 */
export interface ListingPlace {
  /** 物件所在的縣市加鄉鎮市區 */
  area: string | null;
  /** 物件資料的座標，只當建議 */
  suggestion: MarkedLocation | null;
}

interface ListingPanelProps {
  propertyId: string;
  place: ListingPlace;
  listing: Listing | null;
  /** 能不能建立、修改、發布與下架。物件已封存或所有權已變更（唯讀）時由呼叫端傳 false。 */
  canManage: boolean;
  /** 能不能移除照片。物件封存或不能刊登時，照片可能還公開著，所以仍然能移除（ADR-0114 決議 4）。預設和 canManage 相同。 */
  canRemovePhotos?: boolean;
  /** 經紀業者發布時要指定的經紀人候選（ADR-0106 決議 10）。不必指定時是 null。 */
  brokers?: { employmentId: string; name: string }[] | null;
  /** 沒有刊登權的原因。有值時不顯示建立、修改、發布與下架，只寫這句原因。 */
  blockedReason?: string | null;
}

const money = (n: number) => `$${n.toLocaleString('en-US')}`;
const dash = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : v);

export function ListingSummary({ listing }: { listing: Listing }) {
  const reason = unlistReasonText(listing);
  return (
    <Flex vertical gap="middle">
      <Flex align="center" gap="small">
        <StatusTag kind="listing" value={listing.status} />
        {reason && <Typography.Text type="secondary">{reason}</Typography.Text>}
      </Flex>
      <Descriptions
        column={1}
        size="small"
        items={[
          { key: 'title', label: '標題', children: listing.title },
          { key: 'rent', label: '租金', children: money(listing.rent) },
          { key: 'deposit', label: '押金', children: money(listing.deposit) },
          { key: 'fee', label: '管理費', children: money(listing.management_fee) },
          { key: 'from', label: '可入住日', children: dash(listing.available_from) },
          { key: 'age', label: '屋齡', children: listing.building_age === null ? '—' : `${listing.building_age} 年` },
          { key: 'use', label: '法定用途', children: dash(listing.legal_use) },
          { key: 'location', label: '位置', children: markedLocationOf(listing) ? LISTING_TEXT.location.summaryMarked : LISTING_TEXT.location.summaryMissing },
          { key: 'description', label: '說明', children: dash(listing.description) },
          { key: 'lister', label: '刊登者標示', children: listing.lister_label },
          ...(listing.published_at ? [{ key: 'published', label: '發布時間', children: formatTaipeiDateTime(listing.published_at) }] : []),
          ...(listing.unlisted_at ? [{ key: 'unlisted', label: '下架時間', children: formatTaipeiDateTime(listing.unlisted_at) }] : []),
        ]}
      />
    </Flex>
  );
}

export function ListingForm({ form, initial, place }: { form: ReturnType<typeof Form.useForm<ListingFormValues>>[0]; initial: ListingFormValues; place: ListingPlace }) {
  return (
    <Form<ListingFormValues> form={form} layout="vertical" initialValues={initial}>
      <Form.Item name="title" label="標題" rules={[{ required: true, whitespace: true, message: '請輸入標題' }, { max: 60, message: '標題 60 字以內' }]}>
        <Input maxLength={60} />
      </Form.Item>
      <Form.Item name="rent" label="租金" rules={[{ required: true, message: '請輸入租金' }]}>
        <InputNumber min={1} max={10_000_000} precision={0} prefix="$" />
      </Form.Item>
      <Form.Item name="deposit" label="押金" extra="押金不得超過兩個月租金。" rules={[{ required: true, message: '請輸入押金' }]}>
        <InputNumber min={0} precision={0} prefix="$" />
      </Form.Item>
      <Form.Item name="management_fee" label="管理費">
        <InputNumber min={0} precision={0} prefix="$" />
      </Form.Item>
      <Form.Item name="available_from" label="可入住日">
        <Input type="date" />
      </Form.Item>
      <Form.Item name="building_age" label="屋齡（年）">
        <InputNumber min={0} max={200} precision={0} />
      </Form.Item>
      <Form.Item name="legal_use" label="法定用途" rules={[{ max: 40, message: '法定用途 40 字以內' }]}>
        <Input maxLength={40} />
      </Form.Item>
      <Form.Item name="location" label={LISTING_TEXT.location.label} extra={LISTING_TEXT.location.extra}>
        <LocationPicker area={place.area} suggestion={place.suggestion} />
      </Form.Item>
      <Form.Item
        name="description"
        label="說明"
        extra={`刊登不得含「${BANNED_PHRASES.join('」「')}」（租賃住宅市場發展及管理條例第 13 條）。`}
        rules={[{ max: 2000, message: '說明 2000 字以內' }]}
      >
        <Input.TextArea rows={6} maxLength={2000} />
      </Form.Item>
    </Form>
  );
}

export default function ListingPanel({ propertyId, place, listing, canManage: canManageRaw, canRemovePhotos = canManageRaw, blockedReason = null, brokers = null }: ListingPanelProps) {
  const canManage = canManageRaw && blockedReason === null;
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [form] = Form.useForm<ListingFormValues>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [broker, setBroker] = useState<string | undefined>(undefined);

  // 每個動作的結果：成功顯示訊息並重新載入，失敗顯示 API 的訊息（原文）
  const settle = (result: ApiCallResult<unknown>, success: string): boolean => {
    if (!result.ok) {
      message.error({ content: result.message, duration: 6 });
      return false;
    }
    message.success(success);
    router.refresh();
    return true;
  };

  const run = async (action: () => Promise<ApiCallResult<unknown>>, success: string) => {
    setBusy(true);
    try {
      settle(await action(), success);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    const values = await form.validateFields();
    setBusy(true);
    try {
      const result = listing ? await updateListingRequest(listing.id, values) : await createListingRequest(propertyId, values);
      if (settle(result, LISTING_TEXT.saved)) setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const actions = listing ? listingActions(listing.status) : null;
  const reminder = listing ? locationReminder(listing) : null;
  const extra =
    canManage && listing && actions ? (
      <Flex align="center" gap="small">
        <Button onClick={() => setOpen(true)}>{LISTING_TEXT.editButton}</Button>
        {actions.publish && (
          <Button loading={busy} onClick={() => void run(() => publishListingRequest(listing.id, broker), LISTING_TEXT.published)}>
            {LISTING_TEXT.publishButton}
          </Button>
        )}
        {actions.unlist && (
          <Popconfirm
            title={LISTING_TEXT.unlistConfirm.title}
            description={LISTING_TEXT.unlistConfirm.description}
            okText={LISTING_TEXT.unlistConfirm.ok}
            cancelText={LISTING_TEXT.unlistConfirm.cancel}
            onConfirm={() => void run(() => unlistListingRequest(listing.id), LISTING_TEXT.unlisted)}
          >
            <Button loading={busy}>{LISTING_TEXT.unlistButton}</Button>
          </Popconfirm>
        )}
      </Flex>
    ) : null;

  return (
    <>
      <Card size="small" title={LISTING_TEXT.cardTitle} extra={extra}>
        {listing ? (
          <Flex vertical gap="middle">
            <ListingSummary listing={listing} />
            <ListingPhotos listingId={listing.id} photoIds={listing.photo_ids} canManage={canManage} canRemove={canRemovePhotos} />
            {canManage && actions?.publish && brokers && (
              <Form layout="vertical" component="div">
                <Form.Item label="廣告稿的經紀人" required extra={brokers.length === 0 ? '目前沒有可簽章的經紀人，請先到執業主體頁完成人員的核對。' : '發布前必須指定，平台會記下這位經紀人與確認的時間。'}>
                  <Select aria-label="廣告稿的經紀人" placeholder="請選自家的經紀人" value={broker} onChange={setBroker} options={brokers.map((b) => ({ value: b.employmentId, label: b.name }))} />
                </Form.Item>
              </Form>
            )}
            {blockedReason ? <CardNote>{blockedReason}</CardNote> : reminder && <CardNote>{reminder}</CardNote>}
          </Flex>
        ) : (
          <EmptyState
            description={blockedReason ?? (canManage ? LISTING_TEXT.empty : LISTING_TEXT.emptyReadOnly)}
            action={canManage ? <Button onClick={() => setOpen(true)}>{LISTING_TEXT.createButton}</Button> : undefined}
          />
        )}
      </Card>
      <Drawer
        title={listing ? LISTING_TEXT.drawerTitleEdit : LISTING_TEXT.drawerTitleCreate}
        open={open}
        onClose={() => setOpen(false)}
        size="large"
        destroyOnHidden
        footer={
          <Flex gap="small">
            <Button type="primary" loading={busy} onClick={() => void save()}>
              {LISTING_TEXT.save}
            </Button>
            <Button onClick={() => setOpen(false)}>{LISTING_TEXT.cancel}</Button>
          </Flex>
        }
      >
        <ListingForm form={form} initial={listingFormInitial(listing)} place={place} />
      </Drawer>
    </>
  );
}
