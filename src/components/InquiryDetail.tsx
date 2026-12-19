'use client';

// 詢問詳情（#763，#569 定案）：頁首、下一步、看屋（#869）、詢問內容與屬性。
// 下一步區放「用這筆詢問擬約」（primary）、標記已聯絡與已結束。已擬約時放合約連結。
// 擬約成功後進合約的編輯頁。被 API 擋下的原因（刊登已不能擬約、物件未核對等）原文顯示 API 的訊息。
// 聯絡資料已刪除（#765）：欄位顯示「已刪除」，頁首上方用一個 Alert 說明原因，不放擬約動作。

import { useState } from 'react';
import { App as AntApp, Alert, Button, Card, Descriptions, Typography } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import DetailPage from '@/components/page/DetailPage';
import NextStep from '@/components/page/NextStep';
import InquiryViewingCard from '@/components/InquiryViewingCard';
import StatusTag from '@/components/StatusTag';
import {
  draftEditHref,
  draftFromInquiryRequest,
  INQUIRY_TEXT,
  inquiryNextStep,
  inquiryTitle,
  isPurged,
  MANUAL_STATUS_MESSAGE,
  PURGED_TEXT,
  setInquiryStatusRequest,
} from '@/lib/inquiries/display';
import type { Inquiry, ManualStatus } from '@/lib/inquiries/repository';
import { DRAFT_ENTRY_AVAILABLE } from '@/lib/contract-draft-entry';
import { backTo, NAV_LABEL } from '@/lib/nav/labels';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { shortUlid } from '@/lib/pg/ulid';

interface InquiryDetailProps {
  inquiry: Inquiry;
  /** 能不能改狀態與擬約（property.manage）。 */
  canManage: boolean;
}

function InquiryDetailInner({ inquiry, canManage }: InquiryDetailProps) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const purged = isPurged(inquiry);
  const next = inquiryNextStep(inquiry, canManage);
  const contact = (value: string | null) => (purged ? PURGED_TEXT : value || '—');

  const fail = (text: string) => message.error({ content: text, duration: 6 });

  const draft = async () => {
    setBusy(true);
    try {
      const result = await draftFromInquiryRequest(inquiry);
      if (!result.ok) return fail(result.message);
      message.success('已擬好合約草稿');
      router.push(draftEditHref(result.data.id));
    } finally {
      setBusy(false);
    }
  };

  const mark = async (status: ManualStatus) => {
    setBusy(true);
    try {
      const result = await setInquiryStatusRequest(inquiry.id, status);
      if (!result.ok) return fail(result.message);
      message.success(MANUAL_STATUS_MESSAGE[status]);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  const actions =
    (DRAFT_ENTRY_AVAILABLE && next.actions.draft) || next.actions.contacted || next.actions.closed || next.actions.contract ? (
      <>
        {DRAFT_ENTRY_AVAILABLE && next.actions.draft && (
          <Button type="primary" loading={busy} onClick={() => void draft()}>
            {INQUIRY_TEXT.draftButton}
          </Button>
        )}
        {next.actions.contract && inquiry.contract_id && (
          <Link href={`/contracts/${inquiry.contract_id}`}>
            <Button type="primary">{INQUIRY_TEXT.contractLink}</Button>
          </Link>
        )}
        {next.actions.contacted && (
          <Button disabled={busy} onClick={() => void mark('contacted')}>
            {INQUIRY_TEXT.contactedButton}
          </Button>
        )}
        {next.actions.closed && (
          <Button disabled={busy} onClick={() => void mark('closed')}>
            {INQUIRY_TEXT.closedButton}
          </Button>
        )}
      </>
    ) : undefined;

  return (
    <DetailPage
      header={{
        title: inquiryTitle(inquiry),
        tag: <StatusTag kind="inquiry" value={inquiry.status} />,
        back: { href: '/inquiries', label: backTo(NAV_LABEL.inquiries) },
      }}
      notices={purged ? <Alert type="info" showIcon title={INQUIRY_TEXT.purgedNotice} /> : undefined}
      nextStep={<NextStep headline={next.headline} owner={next.owner} detail={next.detail} tone={next.tone} actions={actions} />}
      aside={
        <Card size="small" title="詢問屬性">
          <Descriptions
            column={1}
            size="small"
            items={[
              { key: 'listing', label: '租屋刊登', children: <Link href={`/properties/${inquiry.property_id}`}>{inquiry.listing_title}</Link> },
              { key: 'id', label: '詢問編號末碼', children: <Typography.Text type="secondary" code title={inquiry.id}>{shortUlid(inquiry.id)}</Typography.Text> },
            ]}
          />
        </Card>
      }
    >
      <InquiryViewingCard inquiry={inquiry} canManage={canManage} />
      <Card size="small" title="詢問內容">
        <Descriptions
          column={1}
          size="small"
          items={[
            { key: 'name', label: '姓名', children: contact(inquiry.name) },
            { key: 'phone', label: '手機', children: contact(inquiry.phone) },
            { key: 'email', label: 'Email', children: contact(inquiry.email) },
            { key: 'viewing', label: '方便看屋的時間', children: contact(inquiry.viewing_note) },
            { key: 'message', label: '留言', children: contact(inquiry.message) },
            { key: 'created', label: '收到時間', children: formatTaipeiDateTime(inquiry.created_at) },
          ]}
        />
      </Card>
    </DetailPage>
  );
}

export default function InquiryDetail(props: InquiryDetailProps) {
  return (
    <AntApp>
      <InquiryDetailInner {...props} />
    </AntApp>
  );
}
