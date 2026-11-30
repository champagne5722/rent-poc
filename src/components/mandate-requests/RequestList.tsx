'use client';

import { NAV_LABEL } from '@/lib/nav/labels';
import { Button, Flex, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import ListPage from '@/components/page/ListPage';
import StatusTag from '@/components/StatusTag';
import ProxyStageTag from '@/components/proxy-requests/ProxyStageTag';
import { PROXY_NEW_HREF, proxyDetailHref, type ProxyRequestView } from '@/components/proxy-requests/proxy-request-view';
import styles from '@/components/proxy-requests/proxy-requests.module.css';
import { PROXY_REQUEST_TEXT as PROXY_TEXT } from '@/lib/labels/proxy-request-labels';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { draftSummaryText, practiceDeadlineText, practiceMayShowUnits } from '@/lib/mandate-requests/view';
import type { OwnerMandateRequest, PracticeMandateRequest } from '@/lib/types';

// 申請列表（MIL-206 畫面段）。業者與屋主共用 /requests，依組織的種類顯示各自的欄位。
// 業者端只有種類、狀態、建立時間、期限（待業者接受是「M月D日前回覆」，已接受是「M月D日前送出合約」）、代填的摘要，屋主送出後多一欄租賃單位的數量。不得有任何暗示連結有沒有被打開的欄位。
// 屋主端列出已綁定自己組織的申請。屋主沒送出就離開的申請，業者端沒有任何紀錄，屋主端仍看得到自己的。
// 代辦申請（MIL-258）與一般申請列在同一份清單，用「代辦申請」標記區分。代辦申請的狀態欄顯示階段，查看連到代辦申請的進度頁。
// 已送出之後，代辦申請的查看連到一般申請的詳情頁（接受、建案件）。清單不顯示屋主有沒有開過連結。

const COUNT_UNKNOWN = '—';

const detailLink = (id: string) => (
  <Link href={`/requests/${id}`}>
    <Button type="link" size="small">
      查看
    </Button>
  </Link>
);

interface PracticeRequestListProps {
  requests: PracticeMandateRequest[];
  canCreate: boolean;
  /** 業者自己的代辦申請（GET /api/proxy-requests 的資料）。不給時，清單沒有代辦申請的標記與入口。 */
  proxyRequests?: ProxyRequestView[];
}

export function PracticeRequestList({ requests, canCreate, proxyRequests }: PracticeRequestListProps) {
  const router = useRouter();
  const proxyById = new Map((proxyRequests ?? []).map((p) => [p.id, p]));
  const createProxy = proxyRequests ? (
    <Link href={PROXY_NEW_HREF}>
      <Button>{PROXY_TEXT.listCreateButton}</Button>
    </Link>
  ) : null;
  // 頁首那顆是 primary。空狀態的同一個動作用 default，每個畫面至多一顆 primary（backoffice-ui）。
  const createButton = (primary: boolean) => (
    <Button type={primary ? 'primary' : 'default'} onClick={() => router.push('/requests/new')}>
      產生申請連結
    </Button>
  );
  const columns: TableProps<PracticeMandateRequest>['columns'] = [
    {
      title: '申請的種類',
      width: 160,
      render: (_, r) => {
        const proxy = proxyById.get(r.id);
        if (!proxy) return r.kind_label;
        return (
          <Flex vertical gap="small">
            <Flex gap="small" align="center" wrap>
              <span>{r.kind_label}</span>
              <Tag>{PROXY_TEXT.proxyTag}</Tag>
            </Flex>
            <Typography.Text type="secondary" className={styles.subLine}>
              {PROXY_TEXT.ownerNameInList(proxy.owner_name)}
            </Typography.Text>
          </Flex>
        );
      },
    },
    {
      title: '狀態',
      width: 130,
      render: (_, r) => {
        const proxy = proxyById.get(r.id);
        return proxy ? <ProxyStageTag request={proxy} /> : <StatusTag kind="mandateRequest" value={r.status} />;
      },
    },
    { title: '代填的物件資料', render: (_, r) => draftSummaryText(r.draft, r.status === 'pending_owner' ? '未代填' : COUNT_UNKNOWN) },
    { title: '租賃單位', width: 100, render: (_, r) => (r.unit_count === null || !practiceMayShowUnits(r) ? COUNT_UNKNOWN : `${r.unit_count} 個`) },
    { title: '建立時間', width: 160, render: (_, r) => formatTaipeiDateTime(r.created_at) },
    { title: '期限', width: 160, render: (_, r) => practiceDeadlineText(r) ?? COUNT_UNKNOWN },
    {
      title: '操作',
      key: 'action',
      width: 160,
      fixed: 'right',
      render: (_, r) => {
        const proxy = proxyById.get(r.id);
        if (!proxy) return detailLink(r.id);
        return (
          <>
            <Link href={proxyDetailHref(proxy)}>
              <Button type="link" size="small" aria-label={PROXY_TEXT.viewProxyAria(proxy.owner_name)}>
                {PROXY_TEXT.viewButton}
              </Button>
            </Link>
            {/* 已送出的代辦申請，進度頁是請屋主補填戶籍地址、通訊地址與聯絡電話的入口（MIL-265） */}
            {proxy.stage === 'submitted' && proxy.kind === 'management' && (
              <Link href={`/requests/proxy/${proxy.id}`}>
                <Button type="link" size="small" aria-label={PROXY_TEXT.contactListLinkAria(proxy.owner_name)}>
                  {PROXY_TEXT.contactListLink}
                </Button>
              </Link>
            )}
          </>
        );
      },
    },
  ];
  return (
    <ListPage<PracticeMandateRequest>
      header={{
        title: NAV_LABEL.requests,
        extra: (
          <>
            {createProxy}
            {createButton(true)}
          </>
        ),
      }}
      table={{ rowKey: 'id', dataSource: requests, columns, scroll: { x: 'max-content' } }}
      empty={{
        description: canCreate ? '還沒有申請。產生申請連結，交給屋主。' : '還沒有申請。貴公司需要先通過代管業或包租業的核對，才能產生申請連結。',
        // 還沒通過核對的業者不能產生連結，空狀態只說明原因，不放動作
        action: canCreate ? createButton(false) : undefined,
      }}
    />
  );
}

export function OwnerRequestList({ requests }: { requests: OwnerMandateRequest[] }) {
  const columns: TableProps<OwnerMandateRequest>['columns'] = [
    { title: '業者', render: (_, r) => r.practice.name },
    { title: '申請的種類', dataIndex: 'kind_label', width: 140 },
    { title: '狀態', width: 130, render: (_, r) => <StatusTag kind="mandateRequest" value={r.status} /> },
    { title: '租賃單位', width: 100, render: (_, r) => (r.unit_ids.length > 0 ? `${r.unit_ids.length} 個` : COUNT_UNKNOWN) },
    { title: '建立時間', width: 160, render: (_, r) => formatTaipeiDateTime(r.created_at) },
    { title: '操作', key: 'action', width: 80, fixed: 'right', render: (_, r) => detailLink(r.id) },
  ];
  return (
    <ListPage<OwnerMandateRequest>
      header={{ title: NAV_LABEL.requests }}
      table={{ rowKey: 'id', dataSource: requests, columns, scroll: { x: 'max-content' } }}
      empty={{ description: '還沒有申請。業者給你連結後，用連結登入，申請會出現在這裡。業者不會因為你打開連結而收到通知，送出申請後才會。' }}
    />
  );
}
