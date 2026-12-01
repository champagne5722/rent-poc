'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Descriptions, Flex, Form, Input, Tag, Typography } from 'antd';
import {
  MANDATOR_CONTACT_FIELD_HINTS,
  MANDATOR_CONTACT_FIELD_LABELS,
  MANDATOR_CONTACT_TEXT,
  mandatorContactSaveErrorText,
} from '@/lib/labels/mandator-contact-labels';
import { MANDATOR_CONTACT_REVIEW_NOTE } from '@/lib/labels/review-period-labels';
import {
  MANDATOR_CONTACT_KEYS,
  mandatorContactFieldIssue,
  parseMandatorContact,
  type MandatorContact,
  type MandatorContactKey,
  type MandatorContactView,
} from '@/lib/mandator-contact-rules';
import { getMandatorContact, putMandatorContact } from './mandator-contact-api';
import styles from './mandator-contact.module.css';

// 委託人填自己的三個欄位（MIL-212 畫面段乙）：戶籍地址、通訊地址、聯絡電話。放在 /owner/cases/[id] 的第一張卡，只給委託管理案件。
// 元件自己呼叫 GET /api/cases/[id]/mandator-contact 判斷身分與現值。404（不是委託人、案件不存在）時什麼都不畫，也不顯示提示。
// 驗證規則來自 mandator-contact-rules.ts，與伺服器是同一份。存檔成功後留在同一頁並顯示「已儲存」。失敗時顯示固定文字，輸入不清空。
// 個資：地址與電話不寫進 console、網址、通知或標題。

export interface MandatorContactPanelProps {
  caseId: string;
}

export type PanelLoad =
  | { status: 'loading' }
  /** 讀不到身分：404 或其他 4xx。畫面完全不顯示。 */
  | { status: 'hidden' }
  /** 伺服器暫時出錯（網路失敗或 5xx）。顯示固定說明。 */
  | { status: 'error' }
  | { status: 'ready'; view: MandatorContactView };

export type Feedback = { kind: 'saved' } | { kind: 'error'; message: string } | null;

export function usePanel(caseId: string) {
  const [load, setLoad] = useState<PanelLoad>({ status: 'loading' });
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const reload = useCallback(async () => {
    const result = await getMandatorContact(caseId);
    if (result.ok) return setLoad({ status: 'ready', view: result.data });
    setLoad(result.status === 0 || result.status >= 500 ? { status: 'error' } : { status: 'hidden' });
  }, [caseId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const onSave = async (values: Record<string, unknown>) => {
    const parsed = parseMandatorContact(values);
    if (!parsed.ok) return setFeedback({ kind: 'error', message: parsed.message });
    setSaving(true);
    setFeedback(null);
    try {
      const result = await putMandatorContact(caseId, parsed.value);
      if (result.ok) {
        setLoad({ status: 'ready', view: result.data });
        return setFeedback({ kind: 'saved' });
      }
      setFeedback({ kind: 'error', message: mandatorContactSaveErrorText(result.status, result.code, result.message) });
      // 合約已送出簽署：重新讀，讓畫面換成唯讀
      if (result.status === 409) await reload();
    } finally {
      setSaving(false);
    }
  };

  return { load, saving, feedback, onSave };
}

export default function MandatorContactPanel({ caseId }: MandatorContactPanelProps) {
  const { load, saving, feedback, onSave } = usePanel(caseId);
  return <MandatorContactPanelBody load={load} saving={saving} feedback={feedback} onSave={onSave} />;
}

export interface MandatorContactPanelBodyProps {
  load: PanelLoad;
  saving: boolean;
  feedback: Feedback;
  onSave: (values: Record<string, unknown>) => void | Promise<void>;
}

const AUTO_COMPLETE: Record<MandatorContactKey, string> = {
  registeredAddress: 'street-address',
  mailingAddress: 'street-address',
  phone: 'tel',
};

/** 卡片的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function MandatorContactPanelBody({ load, saving, feedback, onSave }: MandatorContactPanelBodyProps) {
  const [form] = Form.useForm<MandatorContact>();
  if (load.status === 'loading' || load.status === 'hidden') return null;
  if (load.status === 'error') {
    return (
      <Card size="small" title={MANDATOR_CONTACT_TEXT.title}>
        <Alert type="warning" showIcon title={MANDATOR_CONTACT_TEXT.loadFailed} />
      </Card>
    );
  }

  const { view } = load;
  return (
    <Card
      size="small"
      title={MANDATOR_CONTACT_TEXT.title}
      extra={<Tag color={view.contactFilled ? 'success' : 'warning'}>{view.contactFilled ? MANDATOR_CONTACT_TEXT.filledTag : MANDATOR_CONTACT_TEXT.unfilledTag}</Tag>}
    >
      <Flex vertical gap="middle" className={styles.body}>
        {view.editable ? (
          <Form
            form={form}
            layout="vertical"
            className={styles.form}
            initialValues={view.contact}
            validateTrigger="onBlur"
            scrollToFirstError={{ focus: true }}
            onFinish={(values) => void onSave(values)}
          >
            {MANDATOR_CONTACT_KEYS.map((key) => (
              <Form.Item
                key={key}
                name={key}
                label={MANDATOR_CONTACT_FIELD_LABELS[key]}
                extra={MANDATOR_CONTACT_FIELD_HINTS[key]}
                required
                rules={[{ validator: (_, value) => { const issue = mandatorContactFieldIssue(key, value); return issue ? Promise.reject(new Error(issue)) : Promise.resolve(); } }]}
              >
                {key === 'phone' ? (
                  <Input type="tel" inputMode="tel" autoComplete={AUTO_COMPLETE[key]} />
                ) : (
                  <Input.TextArea autoSize={{ minRows: 2, maxRows: 4 }} autoComplete={AUTO_COMPLETE[key]} />
                )}
              </Form.Item>
            ))}
            <Typography.Text type="secondary" className={styles.note}>
              {MANDATOR_CONTACT_TEXT.editableNote}
              {MANDATOR_CONTACT_REVIEW_NOTE}
            </Typography.Text>
            <Button type="primary" htmlType="submit" loading={saving} className={styles.saveButton}>
              {MANDATOR_CONTACT_TEXT.save}
            </Button>
          </Form>
        ) : (
          <>
            <Descriptions
              column={1}
              size="small"
              items={MANDATOR_CONTACT_KEYS.map((key) => ({
                key,
                label: MANDATOR_CONTACT_FIELD_LABELS[key],
                children: view.contact[key].trim() === '' ? MANDATOR_CONTACT_TEXT.empty : view.contact[key],
              }))}
            />
            <Typography.Text type="secondary">{MANDATOR_CONTACT_TEXT.readOnlyNote}</Typography.Text>
          </>
        )}
        {/* 原本在標題下的說明，移到內容之後的註記（#260）：業者要等三項填完才能送簽，原文不改 */}
        <Typography.Text type="secondary">{MANDATOR_CONTACT_TEXT.intro}</Typography.Text>
        {feedback?.kind === 'error' && <Alert type="error" showIcon title={feedback.message} />}
        <p role="status" className={styles.status}>
          {feedback?.kind === 'saved' ? MANDATOR_CONTACT_TEXT.saved : ''}
        </p>
      </Flex>
    </Card>
  );
}
