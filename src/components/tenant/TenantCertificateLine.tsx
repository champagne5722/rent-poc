'use client';

import { Button, Flex, Tag, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import StatusTag from '@/components/StatusTag';
import { formatTaipei } from '@/lib/case-display';
import type { CertificateExternalCompletionSummary } from '@/lib/inspection-records/types';
import { CERTIFICATE_LAPSE_REASON_TEXT } from '@/lib/labels/certificate-labels';
import { EXTERNAL_COMPLETION_TEXT } from '@/lib/labels/inspection-external-completion-labels';
import { TENANT_INSPECTION_TEXT } from '@/lib/labels/tenant-inspection-labels';
import type { TenantCertificateStatus } from '@/lib/tenant/views';
import { tenantCertificateSignedPdfUrl } from './tenant-inspection-api';
import styles from './tenant-inspection.module.css';

// 承租人頁的點交證明狀態列（MIL-141 畫面段 B 決定 8）。一行狀態加已簽 PDF 的下載連結。
// 租賃代管、包租、轉租案件的退租點交確認後顯示。這裡沒有產出、送簽、撤回、放棄的按鈕：那些是出租方的操作。
// 承租人讀不到還沒送簽的證明，所以 certificate 是 null 代表出租人還沒有送出。
// 簽署由簽署服務商寄 email 通知，平台頁面不放簽署連結。
// 業者記錄「證明在系統外完成」之後（MIL-254 畫面段），這一行改顯示那件事與完成日期。沒有備註與掃描檔。

export interface TenantCertificateLineProps {
  caseId: string;
  certificate: TenantCertificateStatus | null;
  /** 區塊標題的 id，讓外層 section 的 aria-labelledby 指到它。 */
  titleId: string;
  /** 業者記錄的「證明在系統外完成」。沒有記錄或不傳是 null。 */
  externalCompletion?: CertificateExternalCompletionSummary | null;
}

/** 狀態對應的一句說明。純函式，測試直接讀。 */
export function certificateLineText(certificate: TenantCertificateStatus | null): string {
  if (!certificate) return TENANT_INSPECTION_TEXT.certificateNone;
  switch (certificate.state) {
    case 'completed':
      return TENANT_INSPECTION_TEXT.certificateCompleted;
    case 'lapsed':
      return TENANT_INSPECTION_TEXT.certificateLapsed;
    default:
      return TENANT_INSPECTION_TEXT.certificateSigning;
  }
}

/** 狀態對應的時間。沒有時是 null。 */
export function certificateLineTime(certificate: TenantCertificateStatus | null): { label: string; at: string } | null {
  if (!certificate) return null;
  if (certificate.state === 'completed' && certificate.completedAt) return { label: TENANT_INSPECTION_TEXT.certificateCompletedAt, at: certificate.completedAt };
  if (certificate.state === 'lapsed' && certificate.lapsedAt) return { label: TENANT_INSPECTION_TEXT.certificateLapsedAt, at: certificate.lapsedAt };
  if (certificate.sentAt) return { label: TENANT_INSPECTION_TEXT.certificateSentAt, at: certificate.sentAt };
  return null;
}

export default function TenantCertificateLine({ caseId, certificate, titleId, externalCompletion = null }: TenantCertificateLineProps) {
  if (externalCompletion) {
    return (
      <Flex vertical gap="small" className={styles.certificate}>
        <h3 id={titleId} className="type-section-title">
          {TENANT_INSPECTION_TEXT.certificateTitle}
        </h3>
        <Flex align="center" gap="small" wrap>
          <Tag>{EXTERNAL_COMPLETION_TEXT.title}</Tag>
          <Typography.Text type="secondary">
            {EXTERNAL_COMPLETION_TEXT.recordCompletedOn}：{externalCompletion.completedOn}
          </Typography.Text>
        </Flex>
        <Typography.Text type="secondary">{EXTERNAL_COMPLETION_TEXT.partyDetail}</Typography.Text>
      </Flex>
    );
  }
  const time = certificateLineTime(certificate);
  const downloadable = certificate !== null && certificate.state === 'completed' && certificate.canDownload;
  return (
    <Flex vertical gap="small" className={styles.certificate}>
      <h3 id={titleId} className="type-section-title">
        {TENANT_INSPECTION_TEXT.certificateTitle}
      </h3>
      <Flex align="center" gap="small" wrap>
        {certificate && <StatusTag kind="inspectionCertificate" value={certificate.state} />}
        <Typography.Text>{certificateLineText(certificate)}</Typography.Text>
        {time && (
          <Typography.Text type="secondary">
            {time.label}：{formatTaipei(time.at)}
          </Typography.Text>
        )}
      </Flex>
      {certificate?.state === 'lapsed' && certificate.lapseReason && (
        <Typography.Text type="secondary">
          {CERTIFICATE_LAPSE_REASON_TEXT[certificate.lapseReason]}
        </Typography.Text>
      )}
      {downloadable &&
        (certificate.contentIntact ? (
          <div>
            <Button icon={<DownloadOutlined />} href={tenantCertificateSignedPdfUrl(caseId, certificate.id)}>
              {TENANT_INSPECTION_TEXT.certificateDownload}
            </Button>
          </div>
        ) : (
          <Typography.Text type="danger">{TENANT_INSPECTION_TEXT.certificateNotIntact}</Typography.Text>
        ))}
    </Flex>
  );
}
