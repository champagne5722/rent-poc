'use client';

// 詢問列表（#763）：刊登者看前台租屋頁送來的詢問。詢問只由前台送入，後台不能新增，所以頁首沒有建立動作。
// 聯絡資料已刪除的詢問（#765）姓名與手機顯示「已刪除」，狀態與時間照舊。

import { useState } from 'react';
import { Button } from 'antd';
import type { TableProps } from 'antd';
import Link from 'next/link';
import ListPage from '@/components/page/ListPage';
import StatusTag from '@/components/StatusTag';
import { INQUIRY_TEXT, isPurged, PURGED_TEXT } from '@/lib/inquiries/display';
import type { Inquiry, InquiryStatus } from '@/lib/inquiries/repository';
import { viewingTimeShort } from '@/lib/inquiries/viewing-input';
import { NAV_LABEL } from '@/lib/nav/labels';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { statusPresentation } from '@/lib/status-presentation';

type Filter = 'all' | InquiryStatus;

const STATUSES: readonly InquiryStatus[] = ['new', 'contacted', 'drafted', 'closed'];

const columns: TableProps<Inquiry>['columns'] = [
  { title: '收到時間', width: 160, render: (_, r) => formatTaipeiDateTime(r.created_at) },
  { title: '租屋刊登', render: (_, r) => <Link href={`/properties/${r.property_id}`}>{r.listing_title}</Link> },
  { title: '詢問的人', width: 120, render: (_, r) => (isPurged(r) ? PURGED_TEXT : r.name) },
  { title: '手機', width: 140, render: (_, r) => (isPurged(r) ? PURGED_TEXT : r.phone) },
  { title: '看屋時間', width: 190, render: (_, r) => (r.viewing_at ? viewingTimeShort(r.viewing_at) : '—') },
  { title: '狀態', width: 110, render: (_, r) => <StatusTag kind="inquiry" value={r.status} /> },
  {
    title: '操作',
    key: 'action',
    width: 80,
    render: (_, r) => (
      <Link href={`/inquiries/${r.id}`}>
        <Button type="link" size="small">
          查看
        </Button>
      </Link>
    ),
  },
];

export default function InquiryList({ inquiries }: { inquiries: Inquiry[] }) {
  const [filter, setFilter] = useState<Filter>('all');
  const count = (s: InquiryStatus) => inquiries.filter((i) => i.status === s).length;
  const rows = filter === 'all' ? inquiries : inquiries.filter((i) => i.status === filter);

  return (
    <ListPage<Inquiry, Filter>
      header={{ title: NAV_LABEL.inquiries }}
      filter={{
        status: {
          value: filter,
          onChange: setFilter,
          options: [
            { value: 'all', label: '全部', count: inquiries.length },
            ...STATUSES.map((s) => ({ value: s, label: statusPresentation('inquiry', s).label, count: count(s) })),
          ],
        },
        active: filter !== 'all',
        onClear: () => setFilter('all'),
      }}
      table={{ rowKey: 'id', columns, dataSource: rows }}
      empty={{
        description: INQUIRY_TEXT.emptyList,
        action: (
          <Link href="/properties">
            <Button>{INQUIRY_TEXT.emptyListAction}</Button>
          </Link>
        ),
      }}
    />
  );
}
