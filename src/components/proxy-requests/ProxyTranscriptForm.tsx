'use client';

import { useState } from 'react';
import { Alert, Button, Flex, Form } from 'antd';
import TranscriptFields, { transcriptFormData, type TranscriptFormValues } from '@/components/ownership/TranscriptFields';
import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import { uploadProxyTranscript } from './proxy-request-api';

// 代傳謄本的表單（MIL-258 畫面段甲）。沿用既有的謄本欄位元件與既有的 route
// POST /api/mandate-requests/[id]/transcript。兩個地方用它：建立後謄本沒有傳成時重傳，
// 以及進度頁上還沒代傳謄本的申請。謄本傳完才有有效的確認連結，所以這個表單成功後由呼叫端決定下一步。

interface FormValues {
  transcript?: TranscriptFormValues;
}

export interface ProxyTranscriptFormProps {
  requestId: string;
  onUploaded: () => void;
}

export default function ProxyTranscriptForm({ requestId, onUploaded }: ProxyTranscriptFormProps) {
  const [form] = Form.useForm<FormValues>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (values: FormValues) => {
    setError(null);
    const body = values.transcript ? transcriptFormData(values.transcript) : null;
    if (!body) {
      setError(T.transcriptMissingFile);
      return;
    }
    setSaving(true);
    const result = await uploadProxyTranscript(requestId, body);
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onUploaded();
  };

  return (
    <Form<FormValues>
      form={form}
      layout="vertical"
      requiredMark={false}
      validateTrigger="onBlur"
      scrollToFirstError={{ focus: true }}
      disabled={saving}
      onFinish={(values) => void submit(values)}
    >
      <Flex vertical gap="middle">
        {error && <Alert type="error" showIcon title={error} />}
        <TranscriptFields form={form} prefix={['transcript']} />
        <Flex>
          <Button type="primary" htmlType="submit" loading={saving}>
            {T.transcriptRetryButton}
          </Button>
        </Flex>
      </Flex>
    </Form>
  );
}
