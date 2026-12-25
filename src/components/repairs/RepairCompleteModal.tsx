'use client';

import { useId, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Modal } from 'antd';
import { REPAIR_PAYER_LABELS, REPAIR_TEXT, SETTLEMENT_METHOD_LABELS } from '@/lib/labels/repair-labels';
import type { RepairRecord } from '@/lib/repairs/types';
import { ErrorList, RepairForm, SelectField, TextAreaField, TextField } from './RepairField';
import { transitionRepair, transitionRepairByOwner } from '@/lib/repairs/repair-api';
import {
  COMPLETE_FIELD_ORDER,
  emptyCompleteForm,
  fieldId,
  firstErrorField,
  PAYER_VALUES,
  SETTLEMENT_METHOD_VALUES,
  toCancelBody,
  toCompleteBody,
  validateCancelReason,
  validateComplete,
  type CompleteForm,
} from '@/lib/repairs/form-state';
import styles from './repairs.module.css';

// 開始處理（屋主處理時）、完成與取消（MIL-133 畫面段）。兩者都是只能往前的狀態轉移，完成與取消之後整列不能再修改。
// 所以送出前先確認：同一個對話框換成確認步驟，寫明「完成後不能再修改」。確認前不呼叫 API。
// 完成必填費用（0 以上的整數，得為 0）與付款方。畫面不推論誰該付費，付款方由處理者自己選。

/** 確認步驟。獨立成元件，讓測試能直接檢查確認文字。 */
export function RepairConfirmStep(props: { title: string; body: string; okText: string; backText: string; busy: boolean; danger?: boolean; onOk: () => void; onBack: () => void }) {
  return (
    <Flex vertical gap="middle">
      <Alert type="warning" showIcon title={props.title} description={props.body} />
      <Flex gap="small" wrap>
        <Button type="primary" danger={props.danger} loading={props.busy} onClick={props.onOk}>
          {props.okText}
        </Button>
        <Button disabled={props.busy} onClick={props.onBack}>
          {props.backText}
        </Button>
      </Flex>
    </Flex>
  );
}

export interface RepairCompleteBodyProps {
  caseId: string;
  /** 屋主處理（票 1083）：改走屋主端的修繕狀態 API。 */
  asOwner?: boolean;
  record: Pick<RepairRecord, 'id' | 'reportedOn'>;
  onDone: () => Promise<void>;
  onClose: () => void;
}

export function RepairCompleteBody({ caseId, record, asOwner = false, onDone, onClose }: RepairCompleteBodyProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const [form, setForm] = useState<CompleteForm>(emptyCompleteForm);
  const [submitted, setSubmitted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const errors = submitted ? validateComplete(form, record) : {};
  const set = (key: keyof CompleteForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const payerOptions = PAYER_VALUES.map((v) => ({ value: v, label: REPAIR_PAYER_LABELS[v] }));

  const onCheck = () => {
    setSubmitted(true);
    setServerError(null);
    const found = validateComplete(form, record);
    const first = firstErrorField(found, COMPLETE_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setConfirming(true);
  };

  const onConfirm = async () => {
    setBusy(true);
    try {
      const result = await (asOwner ? transitionRepairByOwner : transitionRepair)(caseId, record.id, toCompleteBody(form));
      if (!result.ok) {
        // 回到表單，讓使用者看到錯誤並修正
        setConfirming(false);
        setServerError(result.message);
        return;
      }
      message.success(REPAIR_TEXT.completed);
      await onDone();
    } finally {
      setBusy(false);
    }
  };

  if (confirming) {
    return (
      <RepairConfirmStep
        title={REPAIR_TEXT.completeConfirmTitle}
        body={REPAIR_TEXT.completeConfirmBody}
        okText={REPAIR_TEXT.completeConfirmOk}
        backText={REPAIR_TEXT.completeConfirmBack}
        busy={busy}
        onOk={() => void onConfirm()}
        onBack={() => setConfirming(false)}
      />
    );
  }

  const summary = Object.values(errors);
  return (
    <RepairForm onSubmit={onCheck}>
      <Alert type="info" showIcon title={REPAIR_TEXT.completeIrreversible} />
      {serverError && <Alert type="error" showIcon title={serverError} closable={{ onClose: () => setServerError(null) }} />}
      {summary.length > 1 && <Alert type="error" showIcon title="還不能完成" description={<ErrorList lines={summary} />} />}
      <div className={styles.formGrid}>
        <TextField scope={scope} name="cost" label={REPAIR_TEXT.fieldCost} required inputMode="numeric" suffix="元" value={form.cost} error={errors.cost} onChange={set('cost')} />
        <SelectField scope={scope} name="payer" label={REPAIR_TEXT.fieldPayer} required value={form.payer} error={errors.payer} options={payerOptions} onChange={set('payer')} />
        <TextField scope={scope} name="completedOn" label={REPAIR_TEXT.fieldCompletedOn} type="date" value={form.completedOn} error={errors.completedOn} onChange={set('completedOn')} />
        <TextField scope={scope} name="repairedBy" label={REPAIR_TEXT.fieldRepairedBy} value={form.repairedBy} error={errors.repairedBy} onChange={set('repairedBy')} />
        <SelectField scope={scope} name="advancedBy" label={REPAIR_TEXT.fieldAdvancedBy} emptyLabel={REPAIR_TEXT.none} value={form.advancedBy} error={errors.advancedBy} options={payerOptions} onChange={set('advancedBy')} />
        <SelectField
          scope={scope}
          name="settlementMethod"
          label={REPAIR_TEXT.fieldSettlementMethod}
          emptyLabel={REPAIR_TEXT.none}
          value={form.settlementMethod}
          error={errors.settlementMethod}
          options={SETTLEMENT_METHOD_VALUES.map((v) => ({ value: v, label: SETTLEMENT_METHOD_LABELS[v] }))}
          onChange={set('settlementMethod')}
        />
        <TextField scope={scope} name="settlementOn" label={REPAIR_TEXT.fieldSettlementOn} type="date" value={form.settlementOn} error={errors.settlementOn} onChange={set('settlementOn')} />
      </div>
      <Flex gap="small" wrap>
        <Button type="primary" htmlType="submit">
          {REPAIR_TEXT.completeButton}
        </Button>
        <Button htmlType="button" onClick={onClose}>
          {REPAIR_TEXT.cancelButton}
        </Button>
      </Flex>
    </RepairForm>
  );
}

export interface RepairCancelBodyProps {
  caseId: string;
  asOwner?: boolean;
  record: Pick<RepairRecord, 'id'>;
  onDone: () => Promise<void>;
  onClose: () => void;
}

export function RepairCancelBody({ caseId, record, asOwner = false, onDone, onClose }: RepairCancelBodyProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const errors = submitted ? validateCancelReason(reason) : {};

  const onCheck = () => {
    setSubmitted(true);
    setServerError(null);
    if (Object.keys(validateCancelReason(reason)).length > 0) {
      document.getElementById(fieldId(scope, 'reason'))?.focus();
      return;
    }
    setConfirming(true);
  };

  const onConfirm = async () => {
    setBusy(true);
    try {
      const result = await (asOwner ? transitionRepairByOwner : transitionRepair)(caseId, record.id, toCancelBody(reason));
      if (!result.ok) {
        setConfirming(false);
        setServerError(result.message);
        return;
      }
      message.success(REPAIR_TEXT.cancelled);
      await onDone();
    } finally {
      setBusy(false);
    }
  };

  if (confirming) {
    return (
      <RepairConfirmStep
        title={REPAIR_TEXT.cancelConfirmTitle}
        body={REPAIR_TEXT.cancelConfirmBody}
        okText={REPAIR_TEXT.cancelConfirmOk}
        backText={REPAIR_TEXT.cancelConfirmBack}
        busy={busy}
        danger
        onOk={() => void onConfirm()}
        onBack={() => setConfirming(false)}
      />
    );
  }

  return (
    <RepairForm onSubmit={onCheck}>
      <Alert type="info" showIcon title={REPAIR_TEXT.cancelIrreversible} />
      {serverError && <Alert type="error" showIcon title={serverError} closable={{ onClose: () => setServerError(null) }} />}
      <TextAreaField scope={scope} name="reason" label={REPAIR_TEXT.fieldCancelReason} value={reason} error={errors.reason} onChange={setReason} />
      <Flex gap="small" wrap>
        <Button type="primary" danger htmlType="submit">
          {REPAIR_TEXT.cancelRecordButton}
        </Button>
        <Button htmlType="button" onClick={onClose}>
          {REPAIR_TEXT.cancelConfirmBack}
        </Button>
      </Flex>
    </RepairForm>
  );
}

export interface RepairStartBodyProps {
  caseId: string;
  record: Pick<RepairRecord, 'id'>;
  asOwner?: boolean;
  onDone: () => Promise<void>;
  onClose: () => void;
}

/** 開始處理的確認步驟。屋主處理時，推進前先確認（票 1083）；API 擋下時留在這一步，寫出原因。 */
export function RepairStartBody({ caseId, record, asOwner = false, onDone, onClose }: RepairStartBodyProps) {
  const { message } = AntApp.useApp();
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const onConfirm = async () => {
    setBusy(true);
    setServerError(null);
    try {
      const result = await (asOwner ? transitionRepairByOwner : transitionRepair)(caseId, record.id, { type: 'start' });
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(REPAIR_TEXT.started);
      await onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex vertical gap="middle">
      {serverError && <Alert type="error" showIcon title={serverError} closable={{ onClose: () => setServerError(null) }} />}
      <RepairConfirmStep
        title={REPAIR_TEXT.startConfirmTitle}
        body={REPAIR_TEXT.startConfirmBody}
        okText={REPAIR_TEXT.startConfirmOk}
        backText={REPAIR_TEXT.startConfirmBack}
        busy={busy}
        onOk={() => void onConfirm()}
        onBack={onClose}
      />
    </Flex>
  );
}

export interface RepairTransitionModalProps {
  kind: 'start' | 'complete' | 'cancel' | null;
  caseId: string;
  asOwner?: boolean;
  record: Pick<RepairRecord, 'id' | 'reportedOn'>;
  onDone: () => Promise<void>;
  onClose: () => void;
}

/** 開始處理、完成與取消共用的對話框。Modal 自己管焦點：開啟時移入，關閉後回到觸發的按鈕，Esc 關閉。 */
export default function RepairTransitionModal({ kind, caseId, record, asOwner = false, onDone, onClose }: RepairTransitionModalProps) {
  return (
    <Modal open={kind !== null} title={kind === 'cancel' ? REPAIR_TEXT.cancelTitle : kind === 'start' ? REPAIR_TEXT.startConfirmTitle : REPAIR_TEXT.completeTitle} footer={null} destroyOnHidden onCancel={onClose}>
      {kind === 'start' && <RepairStartBody caseId={caseId} record={record} asOwner={asOwner} onDone={onDone} onClose={onClose} />}
      {kind === 'complete' && <RepairCompleteBody caseId={caseId} record={record} asOwner={asOwner} onDone={onDone} onClose={onClose} />}
      {kind === 'cancel' && <RepairCancelBody caseId={caseId} record={record} asOwner={asOwner} onDone={onDone} onClose={onClose} />}
    </Modal>
  );
}
