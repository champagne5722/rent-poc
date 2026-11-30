'use client';

import { useState } from 'react';
import { Alert, App as AntApp, Button, Card, Checkbox, Flex, Form, Input, Radio, Select, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import {
  DECISION_DONE_TEXT,
  PERIOD_HINT,
  SCOPE_NOTE_HINT,
  checkItems,
  postDecision,
  validateReviewForm,
  type DeskFailure,
  type ReviewFormField,
  type ReviewFormValues,
} from '@/lib/co-owner-consent/desk-view';
import {
  CONSENT_TEMPLATE_VERSIONS,
  CURRENT_CONSENT_TEMPLATE_VERSION,
  REJECT_REASONS,
  REJECT_REASON_LABELS,
  SCOPE_NOTE_MAX,
  isRejectReason,
} from '@/lib/co-owner-consent/review';
import type { CoOwnerConsentKind } from '@/lib/types';
import shared from '../ownership/shared.module.css';
import { ConfirmDialog } from '../inspection/ConfirmButton';

// 核對表單（MIL-227 畫面段甲）：通過或退回。通過時依種類顯示核對項，每一項都必須勾選。
// 退回只有原因下拉選單，不收自由文字（自由文字可能寫進姓名或身分證字號）。
// 重驗的問題不是 null 時只開放退回。送出前先確認，確認的視窗在失敗時維持開啟（不是欄位錯誤的失敗）。
// 表單格式的檢查與伺服端用同一個函式（validateReviewForm 呼叫 validateDecisionForm）。

const fetcher: typeof fetch = (input, init) => fetch(input, init);

const REJECT_OPTIONS = REJECT_REASONS.map((value) => ({ value, label: REJECT_REASON_LABELS[value] }));
const TEMPLATE_OPTIONS = CONSENT_TEMPLATE_VERSIONS.map((value) => ({ value, label: value === CURRENT_CONSENT_TEMPLATE_VERSION ? `${value}（目前的版本）` : value }));

interface Pending {
  body: Record<string, unknown>;
  verdict: 'verify' | 'reject';
  rejectReason: string | null;
}

const FORM_ERROR_ID = 'co-owner-review-error';

export default function ReviewForm({ itemId, kind, problem }: { itemId: string; kind: CoOwnerConsentKind; problem: string | null }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [form] = Form.useForm<ReviewFormValues>();
  const verdict = Form.useWatch('verdict', form);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const verifyBlocked = problem !== null;
  const items = checkItems(kind);

  // 欄位錯誤：顯示在欄位上並移動焦點。確認視窗開著時，視窗要先關掉焦點才到得了欄位
  const showField = (field: ReviewFormField, text: string) => {
    form.setFields([{ name: field, errors: [text] }]);
    setPending(null);
    setTimeout(() => form.scrollToField(field, { focus: true }), 0);
  };

  const showFailure = (failure: DeskFailure) => {
    switch (failure.kind) {
      case 'field':
        showField(failure.field as ReviewFormField, failure.message);
        return;
      case 'stale':
        setPending(null);
        message.error(failure.message);
        router.refresh();
        return;
      default:
        // 通過的條件沒滿足、重驗不過、沒有權限或網路錯誤：視窗維持開啟，顯示固定的原因文字
        setModalError(failure.message);
    }
  };

  const attempt = (values: ReviewFormValues) => {
    setFormError(null);
    const checked = validateReviewForm(kind, values);
    if (!checked.ok) {
      showField(checked.error.field, checked.error.message);
      return;
    }
    setModalError(null);
    setPending({ body: checked.body, verdict: values.verdict === 'reject' ? 'reject' : 'verify', rejectReason: values.rejectReason ?? null });
  };

  const confirmNow = async () => {
    if (!pending) return;
    setModalError(null);
    setBusy(true);
    const result = await postDecision(fetcher, itemId, pending.body);
    setBusy(false);
    if (result.kind === 'ok') {
      setPending(null);
      message.success(DECISION_DONE_TEXT[result.outcome]);
      router.refresh();
      return;
    }
    // 重驗不過時，把原因也留在表單上，營運者關掉視窗後仍然看得到
    if (result.failure.kind === 'recheck_failed' || result.failure.kind === 'checks_failed') setFormError(result.failure.message);
    showFailure(result.failure);
  };

  const reasonLabel = pending?.rejectReason && isRejectReason(pending.rejectReason) ? REJECT_REASON_LABELS[pending.rejectReason] : '';

  return (
    <Card size="small" title="判定">
      <Form<ReviewFormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        validateTrigger="onBlur"
        disabled={busy}
        scrollToFirstError={{ focus: true }}
        initialValues={{ verdict: verifyBlocked ? 'reject' : undefined, templateVersion: CURRENT_CONSENT_TEMPLATE_VERSION, checks: [] }}
        onFinish={attempt}
      >
        <Form.Item label="判定" name="verdict" validateTrigger="onChange">
          <Radio.Group
            options={[
              { value: 'verify', label: '通過核對', disabled: verifyBlocked },
              { value: 'reject', label: '退回' },
            ]}
          />
        </Form.Item>
        {verdict === 'verify' && (
          <>
            <Form.Item label="核對項（每一項都符合才能通過）" name="checks" validateTrigger="onChange">
              <Checkbox.Group>
                <Flex vertical gap="small">
                  {items.map((item) => (
                    <Checkbox key={item.key} value={item.key}>
                      {item.label}
                    </Checkbox>
                  ))}
                </Flex>
              </Checkbox.Group>
            </Form.Item>
            {kind === 'consent_letter' && (
              <Form.Item label="文件上印的範本版本" name="templateVersion" className={shared.fieldNarrow}>
                <Select options={TEMPLATE_OPTIONS} />
              </Form.Item>
            )}
            <Form.Item label="文件期間（選填）" extra={PERIOD_HINT}>
              <Flex align="center" gap="small" wrap>
                <Form.Item name="periodStart" noStyle>
                  <Input type="date" aria-label="文件期間的開始日" autoComplete="off" className={shared.fieldNarrow} />
                </Form.Item>
                <Typography.Text type="secondary">至</Typography.Text>
                <Form.Item name="periodEnd" noStyle>
                  <Input type="date" aria-label="文件期間的結束日" autoComplete="off" className={shared.fieldNarrow} />
                </Form.Item>
              </Flex>
            </Form.Item>
            <Form.Item
              label="範圍備註（選填）"
              name="scopeNote"
              className={shared.fieldMedium}
              extra={SCOPE_NOTE_HINT}
            >
              <Input.TextArea rows={3} maxLength={SCOPE_NOTE_MAX} showCount autoComplete="off" />
            </Form.Item>
          </>
        )}
        {verdict === 'reject' && (
          <Form.Item label="退回原因" name="rejectReason" className={shared.fieldMedium} extra="屋主端只會看到這個固定的原因，不會看到其他說明。">
            <Select options={REJECT_OPTIONS} placeholder="請選擇退回原因" />
          </Form.Item>
        )}
        {formError && <Alert id={FORM_ERROR_ID} type="error" showIcon title={formError} />}
        <Form.Item>
          <Button type="primary" htmlType="submit" aria-describedby={formError ? FORM_ERROR_ID : undefined}>
            送出判定
          </Button>
        </Form.Item>
      </Form>
      <ConfirmDialog
        open={pending !== null}
        title={pending?.verdict === 'reject' ? '確認退回這份同意書' : '確認通過核對'}
        body={
          pending?.verdict === 'reject'
            ? `退回原因：${reasonLabel}。退回後不能改判，屋主要重新上傳才能再核對。`
            : '通過後，這份同意書開始計入共有人同意的門檻，不能改回待核對。之後共有人撤回同意時，用「記錄撤回同意」處理。'
        }
        okText={pending?.verdict === 'reject' ? '確認退回' : '確認通過'}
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
