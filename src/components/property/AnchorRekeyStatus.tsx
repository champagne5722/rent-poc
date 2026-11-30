'use client';

import { useState } from 'react';
import { Alert, App as AntApp, Button, Card, Descriptions, Flex, Form, Typography, Upload } from 'antd';
import type { UploadFile } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import { validateTranscriptFile } from '@/components/ownership/TranscriptFields';
import { NOTICE_STALE_TEXT, hasNoticeVersion } from '@/lib/labels/consent-notice-labels';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { TRANSCRIPT_ACCEPT, TRANSCRIPT_FILE_RULE_TEXT } from '@/lib/ownership/forms';
import { REKEY_APPLICANT_TEXT, rekeyApplicantKeyText, type RekeyApplicantView } from '@/lib/ownership/rekey-display';
import { sendConsent, sendRekeyTranscript } from '@/lib/ownership/rekey-flow';
import type { AnchorRekeyKey, PropertyOwnership } from '@/lib/types';
import styles from './AnchorRekeyStatus.module.css';

// 物件頁建號區塊的修正建號狀態（MIL-219 畫面段，ADR-0031）。只給已成立物件的申請人。
// 狀態：審核中（還沒補傳新謄本時提示補傳並提供上傳，補傳之後顯示檔名並能換檔）、已核准（顯示新的建號）、已駁回（顯示原因，能再送一次修正）。
// 審核中不能再送第二筆修正：這個元件不放送出修正的按鈕，AnchorPanel 依 rekeyApplicantView 決定。
// 補傳新謄本必須先同意謄本與身分證件個資告知（API 回 403 consent_required）。同意用既有的 ownership/consent route。
// 文字不提到任何別人，也不說明新建號有沒有人持有（ADR-0028 決議 1）。駁回原因是營運者寫的文字，照原樣顯示。
// 狀態、文字與流程的判斷在 lib/ownership/rekey-display.ts 與 rekey-flow.ts。

const fetcher: typeof fetch = (input, init) => fetch(input, init);

interface UploadValues {
  file?: UploadFile[];
}

export interface AnchorRekeyStatusProps {
  propertyId: string;
  view: RekeyApplicantView;
  /** 申請的新建號。 */
  claimed: AnchorRekeyKey | null;
  /** 物件現在的鍵，用來判斷縣市、鄉鎮市區或段小段有沒有一起修正。 */
  current: { city_code: string | null; town_code: string | null; section_code: string | null } | null;
  /** 謄本個資告知。沒有傳（例如登錄申請）時，不顯示同意區塊，由 API 的 403 把關。 */
  consent: PropertyOwnership['consent'] | null;
  /** 補傳或同意之後呼叫，父頁請 server component 重新載入。 */
  onChanged: () => void;
}

function ConsentBlock({
  propertyId,
  consent,
  onAgreed,
  onStale,
}: {
  propertyId: string;
  consent: NonNullable<AnchorRekeyStatusProps['consent']>;
  onAgreed: () => void;
  /** 畫面顯示的告知版本已過期（MIL-262）：請父頁重新載入，換成新的告知。 */
  onStale: () => void;
}) {
  const { message } = AntApp.useApp();
  const [busy, setBusy] = useState<'agree' | 'object' | null>(null);
  const [objected, setObjected] = useState(false);
  const [stale, setStale] = useState(false);
  const versionReady = hasNoticeVersion(consent.version);

  const send = async (decision: 'agree' | 'object') => {
    if (!hasNoticeVersion(consent.version)) return;
    setBusy(decision);
    const result = await sendConsent(fetcher, propertyId, decision, consent.version);
    setBusy(null);
    if (result.kind === 'stale') {
      setStale(true);
      setObjected(false);
      onStale();
      return;
    }
    if (result.kind === 'failure') {
      message.error(result.message);
      return;
    }
    setStale(false);
    setObjected(decision === 'object');
    if (result.agreed) onAgreed();
  };

  return (
    <Flex vertical gap="middle">
      <Flex vertical gap="small">
        <h3 className="type-section-title">{consent.title}</h3>
        <Typography.Paragraph className={styles.noticeText}>{consent.text}</Typography.Paragraph>
      </Flex>
      {stale && <Alert type="warning" showIcon title={NOTICE_STALE_TEXT} role="alert" />}
      {objected && <Alert type="info" showIcon title={REKEY_APPLICANT_TEXT.consentObjected} />}
      <Flex gap="small" wrap>
        <Button loading={busy === 'agree'} disabled={busy !== null || !versionReady} onClick={() => void send('agree')}>
          {REKEY_APPLICANT_TEXT.consentAgree}
        </Button>
        <Button loading={busy === 'object'} disabled={busy !== null || !versionReady} onClick={() => void send('object')}>
          {REKEY_APPLICANT_TEXT.consentObject}
        </Button>
      </Flex>
    </Flex>
  );
}

function TranscriptUpload({
  propertyId,
  replacing,
  disabled,
  onChanged,
}: {
  propertyId: string;
  replacing: boolean;
  disabled: boolean;
  onChanged: () => void;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<UploadValues>();
  const [submitting, setSubmitting] = useState(false);

  const submit = async (values: UploadValues) => {
    const file = values.file?.[0]?.originFileObj;
    if (!file) {
      form.setFields([{ name: 'file', errors: ['請選擇謄本檔案'] }]);
      return;
    }
    setSubmitting(true);
    const result = await sendRekeyTranscript(fetcher, propertyId, file);
    setSubmitting(false);
    if (result.kind === 'attached') {
      message.success(REKEY_APPLICANT_TEXT.uploadedMessage);
      form.resetFields();
      onChanged();
      return;
    }
    const { failure } = result;
    switch (failure.kind) {
      case 'file':
        form.setFields([{ name: 'file', errors: [failure.message] }]);
        form.scrollToField('file', { focus: true });
        return;
      case 'no_open_request':
      case 'not_verified':
      case 'archived':
        // 狀態已經變了（例如修正已被決定）：更新畫面，讓使用者看到最新狀態
        message.error(`${failure.message}。畫面已更新為最新狀態。`);
        onChanged();
        return;
      case 'consent_required':
        message.error(`${failure.message}。請先同意個資告知。`);
        onChanged();
        return;
      default:
        message.error(failure.message);
    }
  };

  return (
    <Form<UploadValues> form={form} layout="vertical" requiredMark={false} disabled={disabled || submitting} initialValues={{ file: [] }} onFinish={(values) => void submit(values)}>
      <Form.Item
        label="新謄本檔案"
        name="file"
        valuePropName="fileList"
        getValueFromEvent={(event: { fileList?: UploadFile[] }) => event?.fileList ?? []}
        rules={[{ validator: validateTranscriptFile }]}
        extra={`上傳第二類謄本。${TRANSCRIPT_FILE_RULE_TEXT}。`}
      >
        <Upload accept={TRANSCRIPT_ACCEPT} maxCount={1} beforeUpload={() => false}>
          <Button icon={<UploadOutlined />}>{REKEY_APPLICANT_TEXT.uploadButton}</Button>
        </Upload>
      </Form.Item>
      <Form.Item>
        <Button htmlType="submit" loading={submitting}>
          {replacing ? REKEY_APPLICANT_TEXT.replaceButton : REKEY_APPLICANT_TEXT.submitButton}
        </Button>
      </Form.Item>
    </Form>
  );
}

function PendingBlock({ propertyId, view, claimed, current, consent, onChanged }: AnchorRekeyStatusProps & { view: Extract<RekeyApplicantView, { kind: 'pending_needs_transcript' | 'pending_has_transcript' }> }) {
  // 同意告知之後 API 回傳新的狀態，先在這裡記下。父頁重新載入、傳進新的 consent 之後以新的為準
  const [agreedLocally, setAgreedLocally] = useState(false);
  const agreed = consent === null || consent.agreed || agreedLocally;
  const needs = view.kind === 'pending_needs_transcript';
  return (
    <Flex vertical gap="middle">
      <Alert
        type="info"
        showIcon
        title={REKEY_APPLICANT_TEXT.pendingTitle}
        description={
          <Flex vertical gap="var(--space-xxs)">
            {claimed && (
              <span>
                {REKEY_APPLICANT_TEXT.claimedLabel}：{rekeyApplicantKeyText(claimed, current)}
              </span>
            )}
            <span>{REKEY_APPLICANT_TEXT.pendingNoSecond}</span>
          </Flex>
        }
      />
      <Card size="small" title={REKEY_APPLICANT_TEXT.transcriptCardTitle}>
        <Flex vertical gap="middle">
          {needs ? (
            <Alert type="warning" showIcon title={view.message} />
          ) : (
            <>
              <Descriptions size="small" column={1} items={[{ key: 'file', label: REKEY_APPLICANT_TEXT.transcriptFile, children: view.fileName ?? '—' }]} />
              <Typography.Text type="secondary">{REKEY_APPLICANT_TEXT.pendingWithTranscript}</Typography.Text>
              <Typography.Text type="secondary">{REKEY_APPLICANT_TEXT.transcriptReplace}</Typography.Text>
            </>
          )}
          {!agreed && consent && <ConsentBlock propertyId={propertyId} consent={consent} onAgreed={() => setAgreedLocally(true)} onStale={onChanged} />}
          {agreed && consent && (
            <Typography.Text type="secondary" className="type-caption">
              {REKEY_APPLICANT_TEXT.consentAgreed}
            </Typography.Text>
          )}
          {!agreed && <Typography.Text type="secondary">{REKEY_APPLICANT_TEXT.consentNeeded}</Typography.Text>}
          <TranscriptUpload propertyId={propertyId} replacing={!needs} disabled={!agreed} onChanged={onChanged} />
        </Flex>
      </Card>
    </Flex>
  );
}

export default function AnchorRekeyStatus(props: AnchorRekeyStatusProps) {
  const { view, claimed, current } = props;
  switch (view.kind) {
    case 'none':
      return null;
    case 'pending_needs_transcript':
    case 'pending_has_transcript':
      return <PendingBlock {...props} view={view} />;
    case 'approved':
      return (
        <Alert
          type="success"
          showIcon
          title={REKEY_APPLICANT_TEXT.approvedTitle}
          description={view.decidedAt ? `${REKEY_APPLICANT_TEXT.decidedAtLabel}：${formatTaipeiDateTime(view.decidedAt)}。物件的建號已更新。` : '物件的建號已更新。'}
        />
      );
    case 'rejected':
      return (
        <Alert
          type="warning"
          showIcon
          title={REKEY_APPLICANT_TEXT.rejectedTitle}
          description={
            <Flex vertical gap="var(--space-xxs)">
              {claimed && (
                <span>
                  {REKEY_APPLICANT_TEXT.claimedLabel}：{rekeyApplicantKeyText(claimed, current)}
                </span>
              )}
              <p className={styles.reason}>
                {REKEY_APPLICANT_TEXT.rejectedReasonLabel}：{view.reason}
              </p>
              <span>{REKEY_APPLICANT_TEXT.rejectedRetry}</span>
            </Flex>
          }
        />
      );
  }
}
