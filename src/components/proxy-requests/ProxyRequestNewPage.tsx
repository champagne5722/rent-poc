'use client';

import { useState } from 'react';
import { Alert, App as AntApp, Button, Flex, Form, Input, Radio, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import DraftFields from '@/components/mandate-requests/DraftFields';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import SettingsPage from '@/components/page/SettingsPage';
import SettingsSection from '@/components/page/SettingsSection';
import TranscriptFields, { transcriptFormData, type TranscriptFormValues } from '@/components/ownership/TranscriptFields';
import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import { kindOptions, requestLinkUrl } from '@/lib/mandate-requests/view';
import { buildAnchorPayload, type AnchorFormValues } from '@/lib/properties/anchor-form';
import type { MandateRequestKind, PropertyType } from '@/lib/types';
import { createProxyRequestCall, uploadProxyTranscript, type ProxyRequestCreatedData } from './proxy-request-api';
import ProxyLinkReveal from './ProxyLinkReveal';
import ProxyTranscriptForm from './ProxyTranscriptForm';
import styles from './proxy-requests.module.css';

// 業者替屋主建立代辦申請（MIL-258 畫面段甲，ADR-0033）。一頁完成：選種類、填屋主姓名、代填物件資料、代傳謄本。
// 謄本傳完才顯示確認連結。連結只在這一次回應出現，放在記憶體，離開這一頁後只能重發。
// 平台不寄信，沒有 QR code。不收屋主的 email 與電話。
// 建立成功但謄本沒傳成時，申請已存在，連結先不顯示，頁面讓業者重傳。業者離開時，進度頁也能補傳與重發。
// 只列已驗證業別對應的種類。業別都沒驗證時不顯示表單，說明要先完成業別的核對。

const OWNER_NAME_MAX = 100;

interface FormValues {
  kind: MandateRequestKind;
  ownerName?: string;
  name?: string;
  address?: string;
  type?: PropertyType;
  size?: number | null;
  default_rent?: number | null;
  note?: string;
  anchor?: AnchorFormValues;
  transcript?: TranscriptFormValues;
}

/** 建立之後的三個階段：填表單、申請已建立但謄本沒傳成（連結不顯示）、連結已產生。 */
type Phase =
  | { kind: 'form' }
  | { kind: 'transcript_failed'; created: ProxyRequestCreatedData; url: string; reason: string }
  | { kind: 'done'; created: ProxyRequestCreatedData; url: string };

// antd 的 message 要在 App 底下才能用，各元件自己包一層（同 RequestNewPage）
export default function ProxyRequestNewPage(props: { creatableKinds: MandateRequestKind[] }) {
  return (
    <AntApp>
      <ProxyRequestNewPageBody {...props} />
    </AntApp>
  );
}

function ProxyRequestNewPageBody({ creatableKinds }: { creatableKinds: MandateRequestKind[] }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });

  if (creatableKinds.length === 0) {
    return (
      <Flex vertical gap="large">
        <PageHeader title={T.newTitle} back={{ href: '/requests', label: T.backToList }} />
        <EmptyState
          description={T.noKindsDescription}
          action={
            <Button type="primary" onClick={() => router.push('/practice')}>
              {T.noKindsAction}
            </Button>
          }
        />
      </Flex>
    );
  }

  // 表單與結果各自是一個元件：按「再建立一個」時表單重新掛載，欄位回到初始值
  if (phase.kind === 'form') {
    return <CreateForm creatableKinds={creatableKinds} onCreated={setPhase} />;
  }
  return (
    <CreatedView
      phase={phase}
      onUploaded={() => setPhase({ kind: 'done', created: phase.created, url: phase.url })}
      onAgain={() => setPhase({ kind: 'form' })}
    />
  );
}

function CreatedView({
  phase,
  onUploaded,
  onAgain,
}: {
  phase: Exclude<Phase, { kind: 'form' }>;
  onUploaded: () => void;
  onAgain: () => void;
}) {
  const router = useRouter();
  const { created } = phase;
  return (
    <Flex vertical gap="large">
      <PageHeader title={T.createdDone} back={{ href: '/requests', label: T.backToList }} />
      {phase.kind === 'transcript_failed' ? (
        <>
          <Alert type="warning" showIcon title={T.transcriptFailedTitle} description={T.transcriptFailedDescription(phase.reason)} />
          <SettingsSection title={T.transcriptRetryTitle}>
            <ProxyTranscriptForm requestId={created.id} onUploaded={onUploaded} />
          </SettingsSection>
        </>
      ) : (
        <ProxyLinkReveal url={phase.url} expiresAt={created.link_expires_at} />
      )}
      <Flex gap="small" wrap>
        <Button onClick={() => router.push(`/requests/proxy/${created.id}`)}>{T.viewProgress}</Button>
        {phase.kind === 'done' && <Button onClick={onAgain}>{T.createAnother}</Button>}
      </Flex>
    </Flex>
  );
}

function CreateForm({ creatableKinds, onCreated }: { creatableKinds: MandateRequestKind[]; onCreated: (phase: Phase) => void }) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (values: FormValues) => {
    setSubmitting(true);
    setError(null);
    try {
      const created = await createProxyRequestCall({
        kind: values.kind,
        owner_name: (values.ownerName ?? '').trim(),
        draft: {
          name: (values.name ?? '').trim(),
          address: (values.address ?? '').trim(),
          type: values.type,
          size: values.size ?? null,
          default_rent: values.default_rent ?? null,
          note: values.note ?? '',
          equipment: [],
          anchor: buildAnchorPayload(values.anchor),
        },
      });
      if (!created.ok) {
        if (created.field === 'owner_name') form.setFields([{ name: 'ownerName', errors: [created.message] }]);
        setError(`${created.message}。${T.retryHint}`);
        return;
      }
      const url = requestLinkUrl(window.location.origin, created.data.link_path);

      // 謄本傳完才給連結。傳不成時申請已存在，連結留在記憶體，等重傳成功才顯示
      const body = values.transcript ? transcriptFormData(values.transcript) : null;
      if (!body) {
        onCreated({ kind: 'transcript_failed', created: created.data, url, reason: T.transcriptMissingFile });
        return;
      }
      const uploaded = await uploadProxyTranscript(created.data.id, body);
      if (!uploaded.ok) {
        onCreated({ kind: 'transcript_failed', created: created.data, url, reason: uploaded.message });
        return;
      }
      onCreated({ kind: 'done', created: created.data, url });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Form<FormValues>
      form={form}
      layout="vertical"
      requiredMark={false}
      disabled={submitting}
      validateTrigger="onBlur"
      scrollToFirstError={{ focus: true }}
      initialValues={{ kind: creatableKinds[0], type: '整層住家' }}
      onFinish={(values) => void submit(values)}
      onFinishFailed={() => {
        void message.error(T.fieldsInvalid);
      }}
    >
      <SettingsPage
        header={{ title: T.newTitle, back: { href: '/requests', label: T.backToList } }}
        notices={
          <Flex vertical gap="middle">
            <Alert type="info" showIcon title={T.newIntro} />
            {error && <Alert type="error" showIcon title={error} />}
          </Flex>
        }
      >
        <SettingsSection title={T.kindSectionTitle}>
          <Form.Item name="kind" noStyle>
            <Radio.Group options={kindOptions(creatableKinds)} />
          </Form.Item>
        </SettingsSection>

        <SettingsSection title={T.ownerSectionTitle}>
          <Form.Item
            name="ownerName"
            label={T.ownerNameLabel}
            extra={T.ownerSectionDescription}
            rules={[
              { required: true, whitespace: true, message: T.ownerNameRequired },
              { max: OWNER_NAME_MAX, message: T.ownerNameTooLong },
            ]}
          >
            {/* 填的是屋主的姓名，不是業者自己的。關閉自動填入，避免瀏覽器帶入業者的姓名 */}
            <Input className={styles.ownerNameInput} placeholder={T.ownerNamePlaceholder} autoComplete="off" />
          </Form.Item>
        </SettingsSection>

        <SettingsSection title={T.propertySectionTitle}>
          <DraftFields form={form} />
          <Typography.Text type="secondary">{T.propertySectionDescription}</Typography.Text>
        </SettingsSection>

        <SettingsSection title={T.transcriptSectionTitle}>
          <TranscriptFields form={form} prefix={['transcript']} />
          <Typography.Text type="secondary">{T.transcriptSectionDescription}</Typography.Text>
        </SettingsSection>

        <Flex>
          <Button type="primary" htmlType="submit" loading={submitting}>
            {T.submitButton}
          </Button>
        </Flex>
      </SettingsPage>
    </Form>
  );
}
