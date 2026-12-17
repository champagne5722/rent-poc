'use client';

// 詢問詳情的看屋卡片（#869）：刊登者記下和承租人談好的時間與地點，之後能改期或取消。
// 平台只記錄與寄信，不提議時段、不帶看、不代約（ADR-0101 決議 9）。
// 這一頁的主要動作是「下一步」的擬約，所以這裡的按鈕都不是 primary（backoffice-ui 的主要動作規則第 3 條）。

import { useEffect, useState } from 'react';
import { App as AntApp, Button, Card, Descriptions, Flex, Form, Input, Popconfirm, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import type { ApiCallResult } from '@/lib/api-call';
import { cancelViewingRequest, inquiryViewing, setViewingRequest, VIEWING_TEXT, viewingResultMessage } from '@/lib/inquiries/display';
import type { Inquiry } from '@/lib/inquiries/repository';
import type { ViewingChange, ViewingMail } from '@/lib/inquiries/viewing';
import { parseViewingInput, VIEWING_PLACE_MAX, viewingTimeFieldValue, viewingTimeFromField, viewingTimeShort, type ViewingErrors } from '@/lib/inquiries/viewing-input';

interface FormValues {
  time?: string;
  place?: string;
}

const parse = (values: FormValues) => parseViewingInput({ viewing_at: viewingTimeFromField(values.time), viewing_place: values.place }, new Date());

/** 欄位檢查和 API 用同一個函式。 */
const rule = (field: keyof ViewingErrors, toValues: (value: string | undefined) => FormValues) => ({
  validator: (_: unknown, value: string | undefined) => {
    const result = parse(toValues(value));
    const error = result.ok ? undefined : result.errors[field];
    return error ? Promise.reject(new Error(error)) : Promise.resolve();
  },
});

export default function InquiryViewingCard({ inquiry, canManage }: { inquiry: Inquiry; canManage: boolean }) {
  const { message, modal } = AntApp.useApp();
  const [form] = Form.useForm<FormValues>();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const { booked, canEdit, canCancel } = inquiryViewing(inquiry, canManage);
  // 按「改期」後，那顆按鈕被表單取代，焦點移到第一個欄位
  useEffect(() => {
    if (editing) form.focusField('time');
  }, [editing, form]);
  if (!booked && !canEdit) return null;

  const run = async (request: Promise<ApiCallResult<{ change: ViewingChange; mail: ViewingMail }>>) => {
    setBusy(true);
    try {
      const result = await request;
      if (!result.ok) return void message.error({ content: result.message, duration: 6 });
      const { type, text } = viewingResultMessage(result.data);
      // 信沒有寄出時，承租人不知道這次的變動，所以要按過才關
      if (type === 'warning') modal.warning({ title: VIEWING_TEXT.notSentTitle, content: text, okText: VIEWING_TEXT.notSentOk });
      else message.open({ type, content: text });
      setEditing(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  const submit = (values: FormValues) => {
    const input = parse(values);
    if (input.ok) void run(setViewingRequest(inquiry.id, input.value));
  };

  if (booked && !editing) {
    return (
      <Card size="small" title={VIEWING_TEXT.cardTitle}>
        <Flex vertical gap="middle">
          <Descriptions
            column={1}
            size="small"
            items={[
              { key: 'time', label: VIEWING_TEXT.time, children: viewingTimeShort(booked.viewing_at) },
              { key: 'place', label: VIEWING_TEXT.place, children: booked.viewing_place },
            ]}
          />
          {canEdit && (
            <Flex gap="small">
              <Button disabled={busy} onClick={() => setEditing(true)}>
                {VIEWING_TEXT.changeButton}
              </Button>
              {canCancel && (
                <Popconfirm
                  title={VIEWING_TEXT.cancelTitle}
                  description={VIEWING_TEXT.cancelConsequence}
                  okText={VIEWING_TEXT.cancelConfirm}
                  okButtonProps={{ danger: true }}
                  cancelText={VIEWING_TEXT.cancelKeep}
                  onConfirm={() => void run(cancelViewingRequest(inquiry.id))}
                >
                  <Button danger loading={busy}>
                    {VIEWING_TEXT.cancelButton}
                  </Button>
                </Popconfirm>
              )}
            </Flex>
          )}
        </Flex>
      </Card>
    );
  }

  return (
    <Card size="small" title={VIEWING_TEXT.cardTitle}>
      <Form<FormValues>
        form={form}
        layout="vertical"
        name="inquiry-viewing"
        requiredMark={false}
        disabled={busy}
        validateTrigger="onBlur"
        scrollToFirstError={{ focus: true }}
        initialValues={booked ? { time: viewingTimeFieldValue(booked.viewing_at), place: booked.viewing_place } : undefined}
        onFinish={submit}
      >
        <Form.Item name="time" label={VIEWING_TEXT.time} extra={VIEWING_TEXT.timeHint} rules={[rule('viewing_at', (time) => ({ time }))]}>
          <Input type="datetime-local" />
        </Form.Item>
        <Form.Item name="place" label={VIEWING_TEXT.place} extra={VIEWING_TEXT.placeHint} rules={[rule('viewing_place', (place) => ({ place }))]}>
          <Input maxLength={VIEWING_PLACE_MAX} />
        </Form.Item>
        <Flex vertical gap="small">
          <Typography.Text type="secondary" id="inquiry-viewing-mail">
            {VIEWING_TEXT.mailNotice(inquiry.email)}
          </Typography.Text>
          <Flex gap="small">
            <Button htmlType="submit" loading={busy} aria-describedby="inquiry-viewing-mail">
              {booked ? VIEWING_TEXT.submitChangeButton : VIEWING_TEXT.setButton}
            </Button>
            {editing && <Button onClick={() => setEditing(false)}>{VIEWING_TEXT.keepButton}</Button>}
          </Flex>
        </Flex>
      </Form>
    </Card>
  );
}
