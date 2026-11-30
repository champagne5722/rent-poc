'use client';

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { Alert, App as AntApp, Card, Descriptions, Flex, Typography } from 'antd';
import DetailPage from '@/components/page/DetailPage';
import NextStep from '@/components/page/NextStep';
import StatusTag from '@/components/StatusTag';
import { KIND_LABELS, closedReasonText, consentStatusOf, recheckText } from '@/lib/co-owner-consent/desk-view';
import type { CoOwnerPreview, CoOwnerReviewHeader } from '@/lib/ownership/co-owner-desk';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { shortUlid } from '@/lib/pg/ulid';
import { queueTypeLabel } from '@/lib/practice-entities/display';
import { statusPresentation } from '@/lib/status-presentation';
import type { CoOwnerConsentStatus } from '@/lib/types';
import EndPanel from './co-owner-consent/EndPanel';
import EntriesTable from './co-owner-consent/EntriesTable';
import ReviewForm from './co-owner-consent/ReviewForm';

// 審核台的共有人同意書核對面板（MIL-227 畫面段甲，資料段二甲的四個 route）。
// 營運者開啟原檔（新分頁，每次開啟都寫稽核事件），對照下方涵蓋的共有人（遮罩姓名、登記次序、應有部分）後通過或退回。
// 重驗的問題不是 null 時（所有權部已換新等）只能退回。已通過而且還沒失效的同意書，營運者能記錄共有人撤回同意。
// 頁面沒有身分證字號的輸入欄。範圍備註的提示寫明不得含身分證字號。畫面不內嵌原檔，也不把備註放進網址或錯誤訊息。
// 同意書綁的目標有兩種：合約（屋主自己的租賃合約），或申請加租賃單位（業者主辦的合約，屋主補同意書，畫面段丙）。
// 申請目標時，同意書資訊標明「委託申請的同意書」，地址顯示租賃單位的地址，沒有合約連結。
// 平台範本 PDF 與「依當事人請求清除檔案」不在這一段。

interface Step {
  headline: string;
  owner: string;
  detail: string;
}

const STEPS: Record<CoOwnerConsentStatus, Step> = {
  pending_review: { headline: '核對同意書原檔並判定', owner: '平台營運者', detail: '開啟原檔，對照下方涵蓋的共有人，逐項確認後通過或退回。' },
  verified: { headline: '已通過核對，不需要處理', owner: '平台營運者', detail: '共有人通知撤回同意時，在下方記錄。' },
  rejected: { headline: '已退回，等待屋主重新上傳', owner: '屋主', detail: '退回的同意書不計入門檻。' },
  ended: { headline: '已記錄撤回同意，不需要處理', owner: '平台營運者', detail: '這份同意書不再計入門檻。' },
  withdrawn: { headline: '屋主已撤下，不需要處理', owner: '屋主', detail: '撤下的同意書不計入門檻，原檔不能開啟。' },
};

function FileLink({ preview, status }: { preview: CoOwnerPreview; status: CoOwnerConsentStatus }) {
  if (status === 'withdrawn') return <span>屋主已撤下，原檔不能開啟</span>;
  return (
    <a href={preview.fileUrl} target="_blank" rel="noreferrer">
      在新分頁開啟原檔
    </a>
  );
}

function Inner({ header, preview, today }: { header: CoOwnerReviewHeader; preview: CoOwnerPreview; today: string }) {
  const status = consentStatusOf(preview);
  const step = STEPS[status];
  const tone = statusPresentation('coOwnerConsent', status).tone;
  const pending = status === 'pending_review';
  // 已結案的退回原因與失效原因：只顯示固定文字，不顯示備註
  const closedReason = closedReasonText(status, preview);
  // 待核對而且重驗有問題：只能退回
  const problem = pending ? preview.problem : null;
  const forRequest = preview.contractId === null && preview.requestId !== null;

  return (
    <DetailPage
      header={{
        title: '共有人同意書核對',
        tag: <StatusTag kind="coOwnerConsent" value={status} />,
        back: { href: '/desk', label: backTo(NAV_LABEL.desk) },
      }}
      notices={
        problem !== null ? (
          <Alert type="warning" showIcon title="現在只能退回這份同意書" description={`${recheckText(problem)}。通過的選項已關閉。`} />
        ) : undefined
      }
      nextStep={<NextStep headline={step.headline} owner={step.owner} detail={step.detail} tone={tone} />}
      aside={
        <Card size="small" title="項目屬性">
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: 'type', label: '類型', children: queueTypeLabel('co_owner_consent') },
              { key: 'id', label: '項目編號末碼', children: shortUlid(header.id) },
              { key: 'org', label: '登錄方組織', children: header.claimantOrgName ?? '—' },
              { key: 'created', label: '排進審核台', children: formatTaipeiDateTime(header.createdAt) },
              ...(header.resolvedAt ? [{ key: 'resolved', label: '結案時間', children: formatTaipeiDateTime(header.resolvedAt) }] : []),
            ]}
          />
        </Card>
      }
    >
      <Card size="small" title={forRequest ? '同意書資訊（委託申請的同意書）' : '同意書資訊'}>
        <Flex vertical gap="small">
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: 'kind', label: '種類', children: KIND_LABELS[preview.kind] },
              { key: 'seq', label: '序號', children: `${forRequest ? '這個租賃單位' : '這份合約'}的第 ${preview.seq} 份` },
              { key: 'uploaded', label: '上傳時間', children: formatTaipeiDateTime(preview.uploadedAt) },
              { key: 'address', label: forRequest ? '租賃單位地址（核對房屋門牌）' : '物件地址（核對房屋門牌）', children: preview.address ?? '—' },
              ...(closedReason ? [{ key: 'reason', label: closedReason.label, children: closedReason.text }] : []),
              { key: 'file', label: '原檔', children: <FileLink preview={preview} status={status} /> },
            ]}
          />
          <Typography.Text type="secondary" className="type-caption">
            每次開啟原檔都會留下稽核紀錄。畫面不內嵌原檔。
          </Typography.Text>
        </Flex>
      </Card>
      <Card size="small" title="涵蓋的共有人">
        <EntriesTable entries={preview.entries} />
      </Card>
      {pending && <ReviewForm itemId={header.id} kind={preview.kind} problem={problem} />}
      {status === 'verified' && <EndPanel itemId={header.id} today={today} />}
    </DetailPage>
  );
}

// 沿用其他審核台面板的做法：自己包 AntApp，message 才吃得到主題
export default function CoOwnerConsentReviewPanel({ header, preview, today }: { header: CoOwnerReviewHeader; preview: CoOwnerPreview; today: string }) {
  return (
    <AntApp>
      <Inner header={header} preview={preview} today={today} />
    </AntApp>
  );
}
