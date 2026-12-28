'use client';

import { Alert, Button, Flex, Form, Typography } from 'antd';
import PractitionerAssignmentPanel from '@/components/PractitionerAssignmentPanel';
import type { ContractType } from '@/lib/labels';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOptions } from '@/lib/practitioner-assignment/service';
import type { CheckState } from './certificate-view';
import styles from './inspection.module.css';

// 尚未送簽的點交證明：送簽前要確認的事（MIL-138 畫面段）。
// 上半是專任管理人員的選單（重用 PractitionerAssignmentPanel，候選清單來自 practitioner-options），
// 下半是送簽前檢查的結果：不通過時列出全部原因，通過時列出簽署順序。稱謂用伺服器回的 title，畫面不寫甲方、乙方。
// 租賃代管案件的合約沒有專任管理人員，必須在這裡選。其他案件沒選時沿用合約上的指派。
// 當事人簽署人的姓名由伺服端依所選的人帶入簽署信，所以選單的 onPartySigner 不需要做事。

export type OptionsState = { status: 'loading' } | { status: 'unavailable'; message: string } | { status: 'ready'; options: SeatOptions };

export interface CertificateSendPanelProps {
  contractType: ContractType;
  options: OptionsState;
  assignments: readonly PractitionerAssignmentInput[];
  onAssignmentsChange: (next: PractitionerAssignmentInput[]) => void;
  check: CheckState;
  onRecheck: () => void;
  disabled?: boolean;
}

function OptionsView({ contractType, options, assignments, onAssignmentsChange, disabled }: Pick<CertificateSendPanelProps, 'contractType' | 'options' | 'assignments' | 'onAssignmentsChange' | 'disabled'>) {
  if (options.status === 'loading') return <progress aria-label={CERTIFICATE_TEXT.optionsLoading} />;
  if (options.status === 'unavailable') return <Alert type="warning" showIcon title={CERTIFICATE_TEXT.optionsUnavailable} description={options.message} />;
  if (options.options.available && options.options.seats.length === 0) return null;
  return (
    <Flex vertical gap="small">
      <Typography.Text type="secondary">{CERTIFICATE_TEXT.practitionerHint}</Typography.Text>
      <Form layout="vertical" component={false}>
        <PractitionerAssignmentPanel
          contractType={contractType}
          options={options.options}
          assignments={assignments}
          onChange={onAssignmentsChange}
          onPartySigner={() => undefined}
          disabled={disabled}
        />
      </Form>
    </Flex>
  );
}

function CheckView({ check, onRecheck }: Pick<CertificateSendPanelProps, 'check' | 'onRecheck'>) {
  switch (check.status) {
    case 'checking':
      return <progress aria-label={CERTIFICATE_TEXT.checking} />;
    case 'error':
      return (
        <Alert
          type="error"
          showIcon
          title={check.message}
          action={
            <Button size="small" onClick={onRecheck}>
              {CERTIFICATE_TEXT.recheck}
            </Button>
          }
        />
      );
    case 'blocked':
      return (
        <Alert
          type="warning"
          showIcon
          title={CERTIFICATE_TEXT.blockedTitle}
          description={
            <ul className={styles.reasonList}>
              {check.reasons.map((reason, i) => (
                <li key={`${reason.code}-${reason.seatRuleId ?? ''}-${i}`}>
                  {reason.message}
                  {/* 這個原因在別的地方處理時，直接給連結（#1783：缺姓名要能走到補填） */}
                  {reason.action && (
                    <>
                      {' '}
                      <Typography.Link href={reason.action.href}>{reason.action.label}</Typography.Link>
                    </>
                  )}
                </li>
              ))}
            </ul>
          }
        />
      );
    case 'ok':
      return (
        <Flex vertical gap="small">
          <Flex vertical gap="var(--space-xxs)">
            <Typography.Text strong>{CERTIFICATE_TEXT.signersTitle}</Typography.Text>
            <ol className={styles.signerList}>
              {check.result.signers.map((signer, i) => (
                <li key={`${signer.role}-${i}`}>{CERTIFICATE_TEXT.signerLine(signer.title, signer.name)}</li>
              ))}
            </ol>
          </Flex>
          {check.result.notices.map((notice) => (
            <Alert key={`${notice.code}-${notice.seatRuleId}`} type="info" showIcon title={notice.message} />
          ))}
        </Flex>
      );
  }
}

export default function CertificateSendPanel(props: CertificateSendPanelProps) {
  const { options, assignments, check } = props;
  const hasChoice = assignments.some((a) => a.practitionerId !== '');
  return (
    <Flex vertical gap="middle" className={styles.certificateSend}>
      <OptionsView {...props} />
      <CheckView check={check} onRecheck={props.onRecheck} />
      {check.status === 'ok' && !hasChoice && options.status === 'ready' && options.options.available && options.options.seats.length > 0 && (
        <Typography.Text type="secondary">{CERTIFICATE_TEXT.usingContractDefault}</Typography.Text>
      )}
    </Flex>
  );
}
