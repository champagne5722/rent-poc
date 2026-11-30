'use client';

import { useState } from 'react';
import { App as AntApp, Button, Card, Form, Input, Select, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import { endDoneText, postEnd, validateEndFormValues, type DeskFailure, type EndFormField } from '@/lib/co-owner-consent/desk-view';
import { END_REASONS, END_REASON_LABELS, type EndReason } from '@/lib/co-owner-consent/review';
import shared from '../ownership/shared.module.css';
import { ConfirmDialog } from '../inspection/ConfirmButton';

// 記錄撤回同意（MIL-227 畫面段甲）。只在已通過而且還沒失效的同意書顯示。
// 營運者依當事人的通知記錄：原因兩選一，加上當事人通知平台的日期（不得晚於今天，臺北時間）。
// 回應的 after_signing 為 true 時照實說明：合約已經簽署，已簽的合約不受影響，只記錄。
// 「依當事人請求清除檔案」不在這個畫面（沒有 route）。

interface EndFormValues {
  endReason?: string;
  requestedOn?: string;
}

const fetcher: typeof fetch = (input, init) => fetch(input, init);
const REASON_OPTIONS = END_REASONS.map((value) => ({ value, label: END_REASON_LABELS[value] }));

export default function EndPanel({ itemId, today }: { itemId: string; today: string }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [form] = Form.useForm<EndFormValues>();
  const [pending, setPending] = useState<{ reason: EndReason; requested_on: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const showFailure = (failure: DeskFailure) => {
    switch (failure.kind) {
      case 'field':
        // 這個 route 只會回撤回表單的欄位
        form.setFields([{ name: failure.field as EndFormField, errors: [failure.message] }]);
        setPending(null);
        setTimeout(() => form.scrollToField(failure.field as EndFormField, { focus: true }), 0);
        return;
      case 'stale':
        setPending(null);
        message.error(failure.message);
        router.refresh();
        return;
      default:
        setModalError(failure.message);
    }
  };

  const attempt = (values: EndFormValues) => {
    const checked = validateEndFormValues(values, today);
    if (!checked.ok) {
      form.setFields([{ name: checked.error.field, errors: [checked.error.message] }]);
      form.scrollToField(checked.error.field, { focus: true });
      return;
    }
    setModalError(null);
    setPending(checked.body);
  };

  const confirmNow = async () => {
    if (!pending) return;
    setModalError(null);
    setBusy(true);
    const result = await postEnd(fetcher, itemId, pending);
    setBusy(false);
    if (result.kind === 'ok') {
      setPending(null);
      message.success({ content: endDoneText(result.afterSigning), duration: result.afterSigning ? 8 : 3 });
      router.refresh();
      return;
    }
    showFailure(result.failure);
  };

  return (
    <Card size="small" title="記錄撤回同意">
      <Typography.Paragraph type="secondary">
        共有人通知平台撤回同意時，在這裡記錄。記錄後，這份同意書不再計入門檻，也不能改回已通過。合約已經簽署的，已簽的合約不受影響，只記錄。
      </Typography.Paragraph>
      <Form<EndFormValues> form={form} layout="vertical" requiredMark={false} validateTrigger="onBlur" disabled={busy} scrollToFirstError={{ focus: true }} onFinish={attempt}>
        <Form.Item label="撤回的原因" name="endReason" className={shared.fieldMedium}>
          <Select options={REASON_OPTIONS} placeholder="請選擇撤回的原因" />
        </Form.Item>
        <Form.Item label="當事人通知平台的日期" name="requestedOn" className={shared.fieldNarrow} extra="不得晚於今天。">
          <Input type="date" max={today} autoComplete="off" />
        </Form.Item>
        <Form.Item>
          <Button htmlType="submit">記錄撤回同意</Button>
        </Form.Item>
      </Form>
      <ConfirmDialog
        open={pending !== null}
        title="確認記錄撤回同意"
        body={`記錄後不能還原。原因：${pending ? END_REASON_LABELS[pending.reason] : ''}。當事人通知平台的日期：${pending?.requested_on ?? ''}。`}
        okText="確認記錄"
        cancelText="返回修改"
        busy={busy}
        error={modalError}
        lockWhileBusy
        maskClosable={false}
        onOk={() => void confirmNow()}
        onCancel={() => !busy && setPending(null)}
      />
    </Card>
  );
}
