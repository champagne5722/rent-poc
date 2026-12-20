'use client';

import { useCallback, useEffect, useState } from 'react';
import { App as AntApp, Alert, Card, Descriptions, Flex, Typography } from 'antd';
import { formatTaipei } from '@/lib/case-display';
import { NOTICE_METHOD_LABELS, OWNER_NOTICE_RECORD_TEXT, OWNER_NOTICE_TEXT } from '@/lib/labels/lease-family-labels';
import { SUBLEASE_OWNER_NOTICE_ANCHOR } from '@/lib/sublease-owner-notice/anchor';
import type { ExternalNoticeRecord } from '@/lib/sublease-owner-notice/external-record-types';
import type { SubleaseOwnerNoticeRecord, SubleaseOwnerNoticeStatus } from '@/lib/sublease-owner-notice/reads';
import ConfirmButton from '../inspection/ConfirmButton';
import { ownerNoticeView, type OwnerNoticeView } from './owner-notice-view';
import NoticeRecordAction, { type RecordState } from './NoticeRecordAction';
import { getOwnerNoticeStatus, ownerNoticeEvidenceUrl, postOwnerNoticeRecord, postOwnerNoticeResend } from './sublease-notice-api';
import styles from './sublease-notice.module.css';

// 案件詳情的「通知屋主」區塊（MIL-211 畫面段甲，條例第 29 條第 3 項）。只給轉租案件的主辦組織，顯示條件由 CaseDetail 判定。
// 元件自己讀 GET /api/cases/[id]/sublease-owner-notice。回 404（不是主辦組織、沒有權限）或 applicable 是假時什麼都不畫。
// 文案寫「已寄出通知」與日期，不寫「已完成法定通知」：寄出不等於屋主已收到，法律效果由法務判定。
// 通知屋主的節點有兩種完成方式（MIL-259）：系統寄 email，與業者在系統外書面通知屋主再回這裡記錄（NoticeRecordAction）。
// 已記錄時顯示「已記錄書面通知」與日期，備註與憑證只有這個主辦組織的畫面看得到。文字不寫「已送達」。
// 補寄只給有寫入權限的人，附確認視窗。送出中按鈕 loading 防連點。失敗時顯示固定文字，不顯示伺服器的原始訊息。
// 區塊外框的 id 是待辦連結的錨點（#1086，SUBLEASE_OWNER_NOTICE_ANCHOR），載入中、失敗與就緒三種畫面都帶。
// 信件原文含次承租人的姓名與通訊地址，預設收合，不寫進網址與 console。

export interface SubleaseOwnerNoticePanelProps {
  caseId: string;
  /** 呼叫者有補寄的權限（案件詳情載入的 `canSendOwnerNotice`）。補寄的 route 另有授權與限流。 */
  canSend: boolean;
  /** 呼叫者有記錄書面通知的權限（案件詳情載入的 `canRecordOwnerNotice`）。記錄的 route 另有授權。 */
  canRecord: boolean;
}

export type NoticeLoad =
  | { status: 'loading' }
  /** 不是主辦組織或沒有權限（4xx）。畫面完全不顯示。 */
  | { status: 'hidden' }
  /** 網路失敗或 5xx。顯示固定說明。 */
  | { status: 'error' }
  | { status: 'ready'; data: SubleaseOwnerNoticeStatus };

export interface ResendState {
  busy: boolean;
  /** 上一次補寄失敗的固定文字。沒有失敗是 null。 */
  failure: string | null;
  /** 回 false 代表失敗，確認視窗維持開啟並顯示 failure。 */
  onResend: () => Promise<boolean>;
}

export function useOwnerNotice(caseId: string) {
  const { message } = AntApp.useApp();
  const [load, setLoad] = useState<NoticeLoad>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [recordBusy, setRecordBusy] = useState(false);
  const [recordFailure, setRecordFailure] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const result = await getOwnerNoticeStatus(caseId);
    if (result.ok) return setLoad({ status: 'ready', data: result.data });
    setLoad(result.status === 0 || result.status >= 500 ? { status: 'error' } : { status: 'hidden' });
  }, [caseId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const resend: ResendState = {
    busy,
    failure,
    onResend: async () => {
      setBusy(true);
      setFailure(null);
      try {
        const result = await postOwnerNoticeResend(caseId);
        if (!result.ok) {
          setFailure(result.message);
          return false;
        }
        message.success(OWNER_NOTICE_TEXT.resendDone);
        await reload();
        return true;
      } finally {
        setBusy(false);
      }
    },
  };
  const record: RecordState = {
    busy: recordBusy,
    failure: recordFailure,
    onDismissFailure: () => setRecordFailure(null),
    onSubmit: async (data) => {
      setRecordBusy(true);
      setRecordFailure(null);
      try {
        const result = await postOwnerNoticeRecord(caseId, data);
        if (!result.ok) {
          setRecordFailure(result.message);
          return false;
        }
        message.success(OWNER_NOTICE_RECORD_TEXT.recorded);
        await reload();
        return true;
      } finally {
        setRecordBusy(false);
      }
    },
  };
  return { load, resend, record };
}

export default function SubleaseOwnerNoticePanel({ caseId, canSend, canRecord }: SubleaseOwnerNoticePanelProps) {
  const { load, resend, record } = useOwnerNotice(caseId);
  return <SubleaseOwnerNoticePanelBody caseId={caseId} load={load} canSend={canSend} canRecord={canRecord} resend={resend} record={record} />;
}

/** 區塊的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function SubleaseOwnerNoticePanelBody({
  caseId,
  load,
  canSend,
  canRecord,
  resend,
  record,
  today,
}: {
  caseId: string;
  load: NoticeLoad;
  canSend: boolean;
  canRecord: boolean;
  resend: ResendState;
  record: RecordState;
  /** 測試用：指定台北時間的今天。 */
  today?: string;
}) {
  if (load.status === 'hidden') return null;
  if (load.status === 'loading') return <Card id={SUBLEASE_OWNER_NOTICE_ANCHOR} size="small" title={OWNER_NOTICE_TEXT.title} loading />;
  if (load.status === 'error') {
    return (
      <Card id={SUBLEASE_OWNER_NOTICE_ANCHOR} size="small" title={OWNER_NOTICE_TEXT.title}>
        <Alert type="error" showIcon title={OWNER_NOTICE_TEXT.loadFailed} />
      </Card>
    );
  }
  const { data } = load;
  const view = ownerNoticeView(data, canSend, today, canRecord);
  if (view.kind === 'hidden') return null;

  return (
    <Card id={SUBLEASE_OWNER_NOTICE_ANCHOR} size="small" title={OWNER_NOTICE_TEXT.title}>
      <Flex vertical gap="middle" className={styles.body}>
        <NoticeStatus view={view} data={data} />
        {!data.ownerCanReceiveEmail && view.kind !== 'no_owner' && view.kind !== 'recorded' && <Alert type="warning" showIcon title={OWNER_NOTICE_TEXT.noOwner} />}
        {data.externalRecord && <ExternalRecordView caseId={caseId} record={data.externalRecord} />}
        <dl className={styles.dates}>
          <div>
            <dt>{OWNER_NOTICE_TEXT.completedOn}</dt>
            <dd>{data.completedOn ?? '—'}</dd>
          </div>
          <div>
            <dt>{OWNER_NOTICE_TEXT.dueOn}</dt>
            <dd>{data.dueOn ?? '—'}</dd>
          </div>
        </dl>
        {(canSend || view.canRecord) && (
          <div className={styles.actions}>
            {view.canRecord && <NoticeRecordAction record={record} primary={view.kind !== 'notified'} />}
            {canSend && (
            <ConfirmButton
              label={OWNER_NOTICE_TEXT.resendButton}
              title={OWNER_NOTICE_TEXT.resendConfirmTitle}
              body={OWNER_NOTICE_TEXT.resendConfirmBody}
              okText={OWNER_NOTICE_TEXT.resendConfirmOk}
              cancelText={OWNER_NOTICE_TEXT.resendConfirmCancel}
              disabled={!view.canResend}
              loading={resend.busy}
              error={resend.failure}
              onConfirm={resend.onResend}
            />
            )}
          </div>
        )}
        {data.notices.length > 0 && <NoticeHistory notices={data.notices} />}
        {/* 原本在標題下的說明，移到內容之後的註記（#260）：通知期限與依據，原文不改 */}
        <Typography.Text type="secondary">{OWNER_NOTICE_TEXT.intro}</Typography.Text>
      </Flex>
    </Card>
  );
}

function NoticeStatus({ view, data }: { view: OwnerNoticeView; data: SubleaseOwnerNoticeStatus }) {
  switch (view.kind) {
    case 'recorded':
      return data.externalRecord ? <Alert type="success" showIcon title={OWNER_NOTICE_RECORD_TEXT.recordedTitle(data.externalRecord.notifiedOn)} description={OWNER_NOTICE_RECORD_TEXT.recordedHelp} /> : null;
    case 'notified':
      return <Alert type="success" showIcon title={OWNER_NOTICE_TEXT.notified(view.lastSentAt ? formatTaipei(view.lastSentAt) : '—')} />;
    case 'no_owner':
      return <Alert type="warning" showIcon title={OWNER_NOTICE_TEXT.noOwner} />;
    case 'queued':
      return <Alert type="info" showIcon title={OWNER_NOTICE_TEXT.queuedOnly} />;
    case 'overdue':
      return <Alert type="error" showIcon title={OWNER_NOTICE_TEXT.overdue(data.dueOn ?? '—')} />;
    case 'pending':
      return <Alert type="info" showIcon title={OWNER_NOTICE_TEXT.notYet(data.dueOn ?? '—')} />;
    default:
      return null;
  }
}

/** 已記錄的系統外書面通知：通知日期、方式、備註、憑證與記錄時間。只有主辦組織的畫面看得到。 */
function ExternalRecordView({ caseId, record }: { caseId: string; record: ExternalNoticeRecord }) {
  return (
    <Descriptions
      column={1}
      size="small"
      items={[
        { key: 'notifiedOn', label: OWNER_NOTICE_RECORD_TEXT.recordNotifiedOn, children: record.notifiedOn },
        { key: 'method', label: OWNER_NOTICE_RECORD_TEXT.recordMethod, children: NOTICE_METHOD_LABELS[record.method] },
        { key: 'note', label: OWNER_NOTICE_RECORD_TEXT.recordNote, children: record.note ? <span className={styles.recordNote}>{record.note}</span> : OWNER_NOTICE_RECORD_TEXT.recordNoNote },
        {
          key: 'evidence',
          label: OWNER_NOTICE_RECORD_TEXT.recordEvidence,
          children: record.hasEvidence ? (
            <a href={ownerNoticeEvidenceUrl(caseId)} download>
              {record.evidenceName ? OWNER_NOTICE_RECORD_TEXT.evidenceDownload(record.evidenceName) : OWNER_NOTICE_RECORD_TEXT.evidenceDownloadFallback}
            </a>
          ) : (
            OWNER_NOTICE_RECORD_TEXT.recordNoEvidence
          ),
        },
        { key: 'recordedAt', label: OWNER_NOTICE_RECORD_TEXT.recordRecordedAt, children: formatTaipei(record.recordedAt) },
      ]}
    />
  );
}

function NoticeHistory({ notices }: { notices: readonly SubleaseOwnerNoticeRecord[] }) {
  return (
    <Flex vertical gap="small">
      <Typography.Text strong>{OWNER_NOTICE_TEXT.historyTitle}</Typography.Text>
      <ul className={styles.history}>
        {notices.map((n) => (
          <li key={n.id} className={styles.historyItem}>
            <div className={styles.historyMeta}>
              <span className={styles.origin}>{OWNER_NOTICE_TEXT.originLabel[n.origin]}</span>
              <span>{n.sentAt ? OWNER_NOTICE_TEXT.sentLabel(formatTaipei(n.sentAt)) : OWNER_NOTICE_TEXT.queuedLabel(formatTaipei(n.queuedAt))}</span>
              <span>{OWNER_NOTICE_TEXT.recipient(n.recipientEmail)}</span>
            </div>
            <details className={styles.bodyToggle}>
              <summary>{OWNER_NOTICE_TEXT.bodyToggle}</summary>
              <p className="type-caption">{n.subject}</p>
              <pre className={styles.mailText}>{n.bodyText}</pre>
            </details>
          </li>
        ))}
      </ul>
    </Flex>
  );
}
