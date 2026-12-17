'use client';

// 委託管理合約的建約 wizard 畫面（MIL-74、MIL-212 畫面段甲，#261）：第 1 步的範本、第 2 步的雙方與期間、第 3 步的委託內容、確認頁摘要。
// 步驟、儲存、執業人員指派、簽署區與送簽的共用流程在 ContractWizard，不判斷合約類型。
// 第 2、3 步依範本 v3（公告應記載事項）分成幾張卡，每張卡一個元件，在同一個目錄：
// - MandataryInfoCard：受託人與管理人員。平台帶入的唯讀，其餘由業者填。
// - MandatorContactReadout：委託人自己填的三個值，業者唯讀。
// - ManagementTermsCards：報酬的給付、委託管理項目、催收與交付、電子通知與其他約定。
// - UnitMarksCard：委託標的清單（唯讀）與每個租賃單位的標示與範圍。
// - ManagementStatusAnnexCard：委託管理標的現況確認書。
// 受託人是執業主體：乙方的姓名與 Email 由共用流程的指派區帶入，委託人由申請帶入，兩者都鎖住不開放手填（ADR-0018 決議 2）。
// 表單值與合約欄位的轉換在 management-form.ts，與畫面分開，才能單獨測試。

import type { ReactNode } from 'react';
import { Card, Col, DatePicker, Descriptions, Flex, Form, Input, InputNumber, Row, Select, Typography } from 'antd';
import ContractNotice, { type NoticeItem } from '@/components/ContractNotice';
import { contractTypeDefinition } from '@/lib/contract-types';
import { currentTemplate } from '@/lib/template-registry';
import { TERMS, documentNameOf } from '@/lib/labels';
import {
  MANAGEMENT_WIZARD_CARDS,
  MANDATOR_CONTACT_STATUS,
  MANDATARY_LOCKED_HINT,
  MANDATOR_LOCKED_HINT,
  OPTIONAL_ITEM_NAMES,
  PLATFORM_NOT_FILLED,
} from '@/lib/labels/management-wizard-labels';
import { mandateScopeText } from '@/lib/mandate-schedule';
import { buildManagementClauses, feeText, termText } from '@/lib/management-clauses';
import { selectedOptionalItems, usesManagementNotice } from '@/lib/management-notice';
import { mandatorContactFilled } from '@/lib/management-send-missing';
import { defaultManagementStatusAnnex, managementStatusAnnexIssues } from '@/lib/status-annex';
import {
  MANAGEMENT_FEE_MODES,
  MANAGEMENT_FEE_MODE_LABELS,
  type ContractPartyRole,
  type ManagementContractFields,
  type ManagementFeeMode,
} from '@/lib/types';
import type { FieldsStepProps, PropertyStepProps, SplitFieldsWizardUi, StepErrorProps, SummaryContext } from '../types';
import MandatorContactReadout, { mandatorContactNotice } from './MandatorContactReadout';
import MandataryInfoCard from './MandataryInfoCard';
import { DeliveryCard, FeePaymentCard, ItemsCard, NoticeCard } from './ManagementTermsCards';
import ManagementStatusAnnexCard, { statusAnnexNotice } from './ManagementStatusAnnexCard';
import UnitMarksCard, { unitListEmptyNotice } from './UnitMarksCard';
import { managementFormValuesOf, mandateItemsForFields, mergeManagementFormValues } from './management-form';
import styles from '../steps.module.css';
import groupStyles from './management.module.css';

/** 步驟內的提示項目加上擋下一步的原因，合併成一個提示框（#261）。 */
function StepNotice({ items, stepError }: { items: ReadonlyArray<NoticeItem | null>; stepError?: string | null }) {
  const all = [
    ...items.filter((item): item is NoticeItem => item !== null),
    ...(stepError ? [{ key: 'step-error', type: 'error' as const, title: stepError, body: null }] : []),
  ];
  return <ContractNotice items={all} />;
}

/**
 * 第 1 步「範本」：委託管理合約沒有物件與分流條件要填，只顯示範本。
 * 範本的使用限制（尚未經法務審閱）是動作前必須知道的限制，用唯一的提示框，原文取自範本的 note。
 * 「由受託的業者建立」與「租賃單位由申請帶入」的說明刪掉：委託人欄位旁有「由申請帶入」的提示，清單本身也看得出。
 */
function ManagementPropertyStep({ stepError }: PropertyStepProps<ManagementContractFields> & StepErrorProps) {
  const definition = contractTypeDefinition('management');
  const template = currentTemplate('management');
  return (
    <>
      <StepNotice
        stepError={stepError}
        items={[template ? { key: 'template-limit', type: 'info', title: '範本的使用限制', body: template.note } : null]}
      />
      <Card size="small" title={definition.documentName}>
        {template && (
          <Descriptions
            column={1}
            size="small"
            items={[
              { key: 'name', label: '範本', children: template.name },
              { key: 'version', label: '版本', children: `v${template.version}` },
              { key: 'provider', label: '提供者', children: template.provider },
            ]}
          />
        )}
      </Card>
    </>
  );
}

const FEE_UNIT: Record<ManagementFeeMode, string> = { monthly_fixed: '元', rent_percentage: '%' };

/**
 * 範本 v2 以下的草稿沒有公告逐點的欄位。清單只讀，範圍原樣顯示。
 * 新草稿都綁最新範本，這個畫面只給還沒送簽的舊草稿看。
 */
function LegacyMandateList({ items }: { items: SummaryContext['mandateItems'] }) {
  return (
    <Card size="small" title={MANAGEMENT_WIZARD_CARDS.mandateList}>
      <Flex vertical gap="small">
        {items.length === 0 ? (
          <Typography.Text type="secondary">尚未加入租賃單位</Typography.Text>
        ) : (
          items.map((item) => (
            <Typography.Text key={item.propertyId}>
              {item.propertyName}（{item.propertyAddress}）：{mandateScopeText(item.scopes)}
            </Typography.Text>
          ))
        )}
      </Flex>
    </Card>
  );
}

/** 兩個步驟共用的表單外框。表單值存在 form 實例，換步驟不會遺失。 */
function StepForm({ form, onDirty, children }: Pick<FieldsStepProps<ManagementContractFields>, 'form' | 'onDirty'> & { children: ReactNode }) {
  return (
    <Form
      form={form}
      layout="vertical"
      size="small"
      requiredMark
      validateTrigger="onBlur"
      scrollToFirstError={{ focus: true }}
      onValuesChange={onDirty}
    >
      <Flex vertical gap="large">
        {children}
      </Flex>
    </Form>
  );
}

/**
 * 第 2 步「雙方與期間」：3 張卡片。
 * 雙方（當事人、受託人與管理人員、委託人填寫的資料，同一張卡片內用小標題分組）、委託期間與報酬、電子通知與其他約定。
 */
function ManagementPartiesStep({
  form,
  fields,
  labels,
  lockedPartyRoles,
  practitionerSlot,
  onDirty,
  stepError,
}: FieldsStepProps<ManagementContractFields> & StepErrorProps) {
  const feeMode = Form.useWatch('feeMode', form) as ManagementFeeMode | undefined;
  const mandatorLocked = lockedPartyRoles.includes('party_a');
  const mandataryLocked = lockedPartyRoles.includes('party_b');
  const notice = usesManagementNotice(fields);
  return (
    <>
      <StepNotice stepError={stepError} items={[notice ? mandatorContactNotice(fields) : null]} />
      <StepForm form={form} onDirty={onDirty}>
        <Card size="small" title={MANAGEMENT_WIZARD_CARDS.parties}>
          <Flex vertical gap="middle">
            <section className={groupStyles.group} aria-label={MANAGEMENT_WIZARD_CARDS.partiesGroup}>
              <h2 className={`type-section-title ${groupStyles.groupTitle}`}>{MANAGEMENT_WIZARD_CARDS.partiesGroup}</h2>
              <Flex vertical>
                <Form.Item
                  name="mandatorName"
                  label={`${labels.partyA}姓名`}
                  extra={mandatorLocked ? MANDATOR_LOCKED_HINT : undefined}
                  rules={mandatorLocked ? [] : [{ required: true, message: `請輸入${TERMS.mandator}姓名` }]}
                >
                  <Input disabled={mandatorLocked} autoComplete="name" />
                </Form.Item>
                <Form.Item
                  name="mandatorEmail"
                  label={`${TERMS.mandator} Email`}
                  extra={mandatorLocked ? MANDATOR_LOCKED_HINT : undefined}
                  rules={mandatorLocked ? [] : [{ required: true, type: 'email', message: `請輸入有效的${TERMS.mandator} Email` }]}
                >
                  <Input type="email" inputMode="email" disabled={mandatorLocked} autoComplete="email" />
                </Form.Item>
                <Form.Item
                  name="mandataryName"
                  label={`${labels.partyB}姓名`}
                  extra={mandataryLocked ? MANDATARY_LOCKED_HINT : undefined}
                  rules={mandataryLocked ? [] : [{ required: true, message: `請輸入${TERMS.mandatary}姓名` }]}
                >
                  <Input disabled={mandataryLocked} />
                </Form.Item>
                <Form.Item
                  name="mandataryEmail"
                  label={`${TERMS.mandatary} Email`}
                  extra={mandataryLocked ? MANDATARY_LOCKED_HINT : undefined}
                  rules={mandataryLocked ? [] : [{ required: true, type: 'email', message: `請輸入有效的${TERMS.mandatary} Email` }]}
                >
                  <Input type="email" inputMode="email" disabled={mandataryLocked} />
                </Form.Item>
              </Flex>
              {practitionerSlot}
            </section>
            {notice && <MandataryInfoCard fields={fields} />}
            {notice && <MandatorContactReadout fields={fields} />}
          </Flex>
        </Card>

        <Card size="small" title={MANAGEMENT_WIZARD_CARDS.term}>
          {/* 起日與迄日短而相關，同一排（K15） */}
          <Row gutter={12}>
            <Col xs={24} md={12}>
              <Form.Item name="termStart" label="委託期間起日" validateTrigger="onChange" rules={[{ required: true, message: '請選擇委託期間起日' }]}>
                <DatePicker className={styles.full} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="termEnd" label="委託期間迄日" validateTrigger="onChange" rules={[{ required: true, message: '請選擇委託期間迄日' }]}>
                <DatePicker className={styles.full} />
              </Form.Item>
            </Col>
          </Row>
          {/* 報酬約定的形式與金額短而相關，同一排（K15） */}
          <Row gutter={12}>
            <Col xs={24} md={12}>
              <Form.Item name="feeMode" label="報酬約定" validateTrigger="onChange" rules={[{ required: true, message: '請選擇報酬約定的形式' }]}>
                <Select
                  placeholder="選擇報酬約定的形式"
                  options={MANAGEMENT_FEE_MODES.map((mode) => ({ value: mode, label: MANAGEMENT_FEE_MODE_LABELS[mode] }))}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="feeValue" label="報酬金額" rules={[{ required: true, message: '請輸入報酬金額' }]}>
                <InputNumber
                  min={0}
                  max={feeMode === 'rent_percentage' ? 100 : undefined}
                  step={feeMode === 'rent_percentage' ? 1 : 500}
                  className={styles.full}
                  suffix={feeMode ? FEE_UNIT[feeMode] : undefined}
                  disabled={!feeMode}
                />
              </Form.Item>
            </Col>
          </Row>
        </Card>

        {notice && <NoticeCard />}
      </StepForm>
    </>
  );
}

/**
 * 第 3 步「委託內容」：5 張卡片。委託管理項目、報酬的給付、催收與交付、委託標的的標示與範圍、現況確認書。
 * 範本 v2 以下的舊草稿只有委託標的清單一張卡。
 */
function ManagementContentStep({ form, fields, onFieldsChange, onDirty, mandateItems, stepError }: FieldsStepProps<ManagementContractFields> & StepErrorProps) {
  const notice = usesManagementNotice(fields);
  return (
    <>
      <StepNotice stepError={stepError} items={notice ? [unitListEmptyNotice(mandateItems), statusAnnexNotice(fields)] : []} />
      <StepForm form={form} onDirty={onDirty}>
        {notice ? (
          <>
            <ItemsCard form={form} />
            <FeePaymentCard form={form} />
            <DeliveryCard form={form} />
            <UnitMarksCard form={form} fields={fields} items={mandateItems} />
            <ManagementStatusAnnexCard fields={fields} onChange={(statusAnnex) => onFieldsChange({ ...fields, statusAnnex })} />
          </>
        ) : (
          <LegacyMandateList items={mandateItems} />
        )}
      </StepForm>
    </>
  );
}

/** 確認頁沒有委託管理專屬的提醒。交付日的記錄與可簽日在共用的「交付契約全文的日期」區塊（MIL-242 畫面段）。 */
function ManagementConfirmNotices() {
  return null;
}

/** 現況確認書還沒填完的項目數。沒有內容視為全部未填。 */
function annexProgress(fields: ManagementContractFields): string {
  const issues = managementStatusAnnexIssues(fields.statusAnnex ?? defaultManagementStatusAnnex());
  return issues.length === 0 ? '十二項都已填完' : `還有 ${issues.length} 個項目要處理`;
}

/** 確認頁摘要的委託管理合約部分。執業人員、簽署序列與簽署區由共用流程接在後面。 */
function managementSummaryItems(fields: ManagementContractFields, { labels, contractId, mandateItems }: SummaryContext) {
  const notice = usesManagementNotice(fields);
  const optional = selectedOptionalItems(fields).map((code) => OPTIONAL_ITEM_NAMES[code]);
  return [
    { key: 'mandator', label: labels.partyA, children: `${fields.mandatorName}（${fields.mandatorEmail}）` },
    { key: 'mandatary', label: labels.partyB, children: `${fields.mandataryName}（${fields.mandataryEmail}）` },
    ...(notice
      ? [
          {
            key: 'manager',
            label: '租賃住宅管理人員',
            span: 2,
            children: fields.manager?.name ? `${fields.manager.name}（${fields.manager.certificateNo ?? PLATFORM_NOT_FILLED}）` : PLATFORM_NOT_FILLED,
          },
          {
            key: 'mandatorContact',
            label: MANAGEMENT_WIZARD_CARDS.mandatorContact,
            span: 2,
            children: mandatorContactFilled(fields) ? MANDATOR_CONTACT_STATUS.filled : MANDATOR_CONTACT_STATUS.empty,
          },
        ]
      : []),
    { key: 'term', label: '委託期間', span: 2, children: termText(fields) },
    { key: 'fee', label: '報酬約定', span: 2, children: feeText(fields) },
    ...(notice
      ? [{ key: 'items', label: '選配項目', span: 2, children: optional.length ? optional.join('、') : '沒有選配項目' }]
      : []),
    {
      key: 'mandate',
      label: '委託標的',
      span: 2,
      children: mandateItems.length ? (
        <Flex vertical gap={2}>
          {mandateItems.map((item) => (
            <Typography.Text key={item.propertyId}>
              {item.propertyName}：{mandateScopeText(item.scopes)}
            </Typography.Text>
          ))}
        </Flex>
      ) : (
        '（尚未加入租賃單位）'
      ),
    },
    ...(notice ? [{ key: 'annex', label: MANAGEMENT_WIZARD_CARDS.statusAnnex, span: 2, children: annexProgress(fields) }] : []),
    {
      key: 'clauses',
      label: '條文',
      span: 2,
      children: `${buildManagementClauses(fields, mandateItems).length} 條${notice ? '，依內政部公告的應記載事項逐點撰寫' : '，平台提供的簡化示意條文'}`,
    },
    {
      key: 'pdf',
      label: 'PDF 預覽',
      span: 2,
      children: (
        <Typography.Link href={`/api/contracts/${contractId}/pdf`} target="_blank" rel="noreferrer">
          開啟{documentNameOf('management')} PDF
        </Typography.Link>
      ),
    },
  ] satisfies NonNullable<React.ComponentProps<typeof Descriptions>['items']>;
}

export const managementWizardUi: SplitFieldsWizardUi<ManagementContractFields> = {
  hasMandateItems: true,
  PropertyStep: ManagementPropertyStep,
  PartiesStep: ManagementPartiesStep,
  ContentStep: ManagementContentStep,
  ConfirmNotices: ManagementConfirmNotices,
  summaryItems: managementSummaryItems,
  mandateItemsFor: mandateItemsForFields,

  formValuesOf: (fields) => managementFormValuesOf(fields) as unknown as Record<string, unknown>,

  mergeFormValues: (base, values) => mergeManagementFormValues(base, values as ReturnType<typeof managementFormValuesOf>),

  partyFormValues(role: ContractPartyRole, person) {
    const values: Record<string, string> =
      role === 'party_a'
        ? { mandatorName: person.name, mandatorEmail: person.email }
        : { mandataryName: person.name, mandataryEmail: person.email };
    return values;
  },
};
