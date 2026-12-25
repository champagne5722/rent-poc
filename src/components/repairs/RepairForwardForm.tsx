'use client';

import { useId, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Typography } from 'antd';
import { REPAIR_CHANNEL_LABELS, REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairView } from '@/lib/repairs/types';
import { ErrorList, RepairForm, SelectField, TextAreaField, TextField } from './RepairField';
import { reporterOptions, type ReporterMember } from './RepairCreateForm';
import { forwardRepair } from '@/lib/repairs/repair-api';
import {
  CHANNEL_VALUES,
  emptyForwardForm,
  fieldId,
  firstErrorField,
  FORWARD_FIELD_ORDER,
  toForwardBody,
  validateForward,
  type ForwardForm,
} from '@/lib/repairs/form-state';
import styles from './repairs.module.css';

// 記錄已轉知屋主（MIL-133 畫面段）。代管案件的委託範圍不含修繕時，業者不處理修繕，只記錄「已轉知屋主」。
// 這筆紀錄寫入後不能修改，也不能改狀態。業者只轉知，不處理修繕，所以畫面不提供處理過程與完成。

export interface RepairForwardFormProps {
  caseId: string;
  members: readonly ReporterMember[];
  /** 這個案件已有的修繕紀錄（不含轉知紀錄）。選填：這筆轉知對應哪一筆。 */
  relatable: readonly RepairView[];
  onDone: () => void | Promise<void>;
  onCancel: () => void;
}

const channelOptions = CHANNEL_VALUES.map((v) => ({ value: v, label: REPAIR_CHANNEL_LABELS[v] }));

export default function RepairForwardForm({ caseId, members, relatable, onDone, onCancel }: RepairForwardFormProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const [form, setForm] = useState<ForwardForm>(emptyForwardForm);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const errors = submitted ? validateForward(form) : {};
  const set = (key: keyof ForwardForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const common = (name: keyof ForwardForm) => ({ scope, name, value: form[name], error: errors[name], onChange: set(name) });

  const onSubmit = async () => {
    setSubmitted(true);
    setServerError(null);
    const found = validateForward(form);
    const first = firstErrorField(found, FORWARD_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await forwardRepair(caseId, toForwardBody(form));
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(REPAIR_TEXT.forwarded);
      await onDone();
    } finally {
      setBusy(false);
    }
  };

  const summary = Object.values(errors);
  const relatedOptions = relatable.map((v) => ({ value: v.record.id, label: `${v.record.reportedOn}　${[...v.record.description].slice(0, 30).join('')}` }));
  return (
    <RepairForm onSubmit={() => void onSubmit()}>
      <Typography.Text type="secondary">{REPAIR_TEXT.forwardHint}</Typography.Text>
      {serverError && <Alert type="error" showIcon title={serverError} closable={{ onClose: () => setServerError(null) }} />}
      {summary.length > 1 && <Alert type="error" showIcon title="還不能送出" description={<ErrorList lines={summary} />} />}
      <TextAreaField {...common('description')} label={REPAIR_TEXT.fieldForwardDescription} required rows={4} />
      <div className={styles.formGrid}>
        <SelectField {...common('reporterPartyId')} label={REPAIR_TEXT.fieldReporter} emptyLabel={REPAIR_TEXT.reporterHost} options={reporterOptions(members)} />
        <SelectField {...common('channel')} label="報修管道（選填）" emptyLabel={REPAIR_TEXT.none} options={channelOptions} />
        <TextField {...common('reportedOn')} label={REPAIR_TEXT.fieldReportedOn} type="date" hint="沒填用今天" />
        <TextField {...common('lessorNotifiedOn')} label={REPAIR_TEXT.fieldLessorNotifiedOnForward} type="date" />
        <SelectField {...common('lessorNotifiedVia')} label={REPAIR_TEXT.fieldLessorNotifiedViaForward} emptyLabel={REPAIR_TEXT.none} options={channelOptions} />
        <TextField {...common('lessorRespondedOn')} label={REPAIR_TEXT.fieldForwardRespondedOn} type="date" />
      </div>
      {relatedOptions.length > 0 && <SelectField {...common('relatedRecordId')} label={REPAIR_TEXT.fieldForwardRelated} emptyLabel={REPAIR_TEXT.none} options={relatedOptions} />}
      <TextAreaField {...common('lessorResponse')} label={REPAIR_TEXT.fieldForwardResponse} />
      <Flex gap="small" wrap>
        <Button type="primary" htmlType="submit" loading={busy}>
          {REPAIR_TEXT.forwardSubmit}
        </Button>
        <Button htmlType="button" disabled={busy} onClick={onCancel}>
          {REPAIR_TEXT.cancelButton}
        </Button>
      </Flex>
    </RepairForm>
  );
}
