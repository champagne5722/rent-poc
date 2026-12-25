'use client';

import { useId, useState } from 'react';
import { App as AntApp, Alert, Button, Typography } from 'antd';
import { LIABILITY_BASIS_LABELS, REPAIR_CHANNEL_LABELS, REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairRecord } from '@/lib/repairs/types';
import { ErrorList, RepairForm, SelectField, TextAreaField, TextField } from './RepairField';
import { saveDetails } from '@/lib/repairs/repair-api';
import {
  CHANNEL_VALUES,
  fieldId,
  firstErrorField,
  LIABILITY_BASIS_VALUES,
  PROCESS_FIELD_ORDER,
  processFormFromRecord,
  toProcessPatch,
  validateProcess,
  type ProcessForm,
} from '@/lib/repairs/form-state';
import styles from './repairs.module.css';

// 處理過程（MIL-133 畫面段）：通知出租人、催告、所定期限、出租人回應、入內修繕通知、影響居住、承租人終止租約、責任依據。
// 這些欄位是處理者的自述。畫面不給預設天數，不判斷期限是否相當，不推論誰該付費。
// 完成與取消之前才能改。完成之後伺服器回 immutable，畫面改用唯讀顯示（RepairDetail）。

export interface RepairProcessFormProps {
  caseId: string;
  record: RepairRecord;
  /** 儲存成功。呼叫端用回傳的紀錄更新列表。 */
  onSaved: () => Promise<void>;
}

const channelOptions = CHANNEL_VALUES.map((v) => ({ value: v, label: REPAIR_CHANNEL_LABELS[v] }));

export default function RepairProcessForm({ caseId, record, onSaved }: RepairProcessFormProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const [form, setForm] = useState<ProcessForm>(() => processFormFromRecord(record));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const errors = submitted ? validateProcess(form) : {};
  const set = (key: keyof ProcessForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const common = (name: keyof ProcessForm) => ({ scope, name, value: form[name], error: errors[name], onChange: set(name) });

  const onSubmit = async () => {
    setSubmitted(true);
    setServerError(null);
    const found = validateProcess(form);
    const first = firstErrorField(found, PROCESS_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    const patch = toProcessPatch(form, record);
    if (patch === null) {
      setServerError('沒有要儲存的變動');
      return;
    }
    setBusy(true);
    try {
      const result = await saveDetails(caseId, record.id, patch);
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(REPAIR_TEXT.processSaved);
      setSubmitted(false);
      await onSaved();
    } finally {
      setBusy(false);
    }
  };

  const summary = Object.values(errors);
  return (
    <RepairForm onSubmit={() => void onSubmit()}>
      <Typography.Text type="secondary">{REPAIR_TEXT.processSelfReport}</Typography.Text>
      {serverError && <Alert type="error" showIcon title={serverError} closable={{ onClose: () => setServerError(null) }} />}
      {summary.length > 1 && <Alert type="error" showIcon title="還不能儲存" description={<ErrorList lines={summary} />} />}
      <SelectField {...common('liabilityBasis')} label={REPAIR_TEXT.fieldLiabilityBasis} emptyLabel={REPAIR_TEXT.none} options={LIABILITY_BASIS_VALUES.map((v) => ({ value: v, label: LIABILITY_BASIS_LABELS[v] }))} />
      <div className={styles.formGrid}>
        <TextField {...common('lessorNotifiedOn')} label={REPAIR_TEXT.fieldLessorNotifiedOn} type="date" />
        <SelectField {...common('lessorNotifiedVia')} label={REPAIR_TEXT.fieldLessorNotifiedVia} emptyLabel={REPAIR_TEXT.none} options={channelOptions} />
        <TextField {...common('demandOn')} label={REPAIR_TEXT.fieldDemandOn} type="date" />
        <SelectField {...common('demandVia')} label={REPAIR_TEXT.fieldDemandVia} emptyLabel={REPAIR_TEXT.none} options={channelOptions} />
        <TextField {...common('demandDeadline')} label={REPAIR_TEXT.fieldDemandDeadline} type="date" hint="填催告時所定的到期日。平台不判斷期限是否相當。" />
        <TextField {...common('lessorRespondedOn')} label={REPAIR_TEXT.fieldLessorRespondedOn} type="date" />
      </div>
      <TextAreaField {...common('lessorResponse')} label={REPAIR_TEXT.fieldLessorResponse} />
      <TextField {...common('entryNoticeOn')} label={REPAIR_TEXT.fieldEntryNoticeOn} type="date" />
      <TextField {...common('impactScope')} label={REPAIR_TEXT.fieldImpactScope} />
      <div className={styles.formGrid}>
        <TextField {...common('impactFrom')} label={REPAIR_TEXT.fieldImpactFrom} type="date" />
        <TextField {...common('impactTo')} label={REPAIR_TEXT.fieldImpactTo} type="date" />
      </div>
      <TextField {...common('lesseeTerminatedOn')} label={REPAIR_TEXT.fieldLesseeTerminatedOn} type="date" />
      <div>
        <Button type="primary" htmlType="submit" loading={busy}>
          {REPAIR_TEXT.processSave}
        </Button>
      </div>
    </RepairForm>
  );
}
