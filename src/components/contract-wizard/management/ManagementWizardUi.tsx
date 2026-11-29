'use client';

// 委託管理合約的建約 wizard 畫面（MIL-74、MIL-212 畫面段甲）：第①步的範本說明、第②步的欄位、確認頁摘要。
// 步驟、儲存、執業人員指派、簽署區與送簽的共用流程在 ContractWizard，不判斷合約類型。
// 第②步依範本 v3（公告應記載事項）分成幾張卡，每張卡一個元件，在同一個目錄：
// - MandataryInfoCard：受託人與管理人員。平台帶入的唯讀，其餘由業者填。
// - MandatorContactReadout：委託人自己填的三個值，業者唯讀。
// - ManagementTermsCards：報酬的給付、委託管理項目、催收與交付、電子通知與其他約定。
// - UnitMarksCard：委託標的清單（唯讀）與每個租賃單位的標示與範圍。
// - ManagementStatusAnnexCard：委託管理標的現況確認書。
// 受託人是執業主體：乙方的姓名與 Email 由共用流程的指派區帶入，委託人由申請帶入，兩者都鎖住不開放手填（ADR-0018 決議 2）。
// 表單值與合約欄位的轉換在 management-form.ts，與畫面分開，才能單獨測試。

import { Alert, Card, Col, DatePicker, Descriptions, Flex, Form, Input, InputNumber, Row, Select, Typography } from 'antd';
import { contractTypeDefinition } from '@/lib/contract-types';
import { TERMS } from '@/lib/labels';
import {
  MANAGEMENT_WIZARD_CARDS,
  MANDATOR_CONTACT_STATUS,
  MANDATOR_LOCKED_HINT,
  OPTIONAL_ITEM_NAMES,
  PLATFORM_NOT_FILLED,
  REVIEW_PERIOD_NOTICE,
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
import type { FieldsStepProps, SummaryContext, WizardTypeUi } from '../types';
import { TemplateNotice } from '../TemplateNotice';
import MandatorContactReadout from './MandatorContactReadout';
import MandataryInfoCard from './MandataryInfoCard';
import { DeliveryCard, FeePaymentCard, ItemsCard, NoticeCard } from './ManagementTermsCards';
import ManagementStatusAnnexCard from './ManagementStatusAnnexCard';
import UnitMarksCard from './UnitMarksCard';
import { managementFormValuesOf, mandateItemsForFields, mergeManagementFormValues } from './management-form';
import styles from '../steps.module.css';

/** 第①步：委託管理合約沒有物件與分流條件要填，只說明範本與租賃單位的帶入方式。 */
function ManagementPropertyStep() {
  return (
    <Card size="small" title={contractTypeDefinition('management').documentName}>
      <Flex vertical gap="middle">
        <Alert
          type="info"
          showIcon
          title={contractTypeDefinition('management').draftNotice?.title}
          description={contractTypeDefinition('management').draftNotice?.description}
        />
        <TemplateNotice contractType="management" />
      </Flex>
    </Card>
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

/** 第②步：當事人、受託人與管理人員、委託期間與報酬、報酬的給付、委託管理項目、委託標的、現況確認書與電子通知。 */
function ManagementFieldsStep({
  form,
  fields,
  labels,
  lockedPartyRoles,
  practitionerSlot,
  onFieldsChange,
  onDirty,
  mandateItems,
}: FieldsStepProps<ManagementContractFields>) {
  const feeMode = Form.useWatch('feeMode', form) as ManagementFeeMode | undefined;
  const mandatorLocked = lockedPartyRoles.includes('party_a');
  const mandataryLocked = lockedPartyRoles.includes('party_b');
  const notice = usesManagementNotice(fields);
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
      <Flex vertical gap="middle">
        <Card size="small" title={MANAGEMENT_WIZARD_CARDS.parties}>
          <Row gutter={12}>
            <Col xs={24} md={12}>
              <Form.Item
                name="mandatorName"
                label={`${labels.partyA}姓名`}
                extra={mandatorLocked ? MANDATOR_LOCKED_HINT : undefined}
                rules={mandatorLocked ? [] : [{ required: true, message: `請輸入${TERMS.mandator}姓名` }]}
              >
                <Input disabled={mandatorLocked} autoComplete="name" />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item
                name="mandatorEmail"
                label={`${TERMS.mandator} Email`}
                extra={mandatorLocked ? MANDATOR_LOCKED_HINT : undefined}
                rules={mandatorLocked ? [] : [{ required: true, type: 'email', message: `請輸入有效的${TERMS.mandator} Email` }]}
              >
                <Input type="email" inputMode="email" disabled={mandatorLocked} autoComplete="email" />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item
                name="mandataryName"
                label={`${labels.partyB}姓名`}
                rules={mandataryLocked ? [] : [{ required: true, message: `請輸入${TERMS.mandatary}姓名` }]}
              >
                <Input disabled={mandataryLocked} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item
                name="mandataryEmail"
                label={`${TERMS.mandatary} Email`}
                rules={mandataryLocked ? [] : [{ required: true, type: 'email', message: `請輸入有效的${TERMS.mandatary} Email` }]}
              >
                <Input type="email" inputMode="email" disabled={mandataryLocked} />
              </Form.Item>
            </Col>
          </Row>
          {practitionerSlot}
        </Card>

        {notice && <MandataryInfoCard fields={fields} />}
        {notice && <MandatorContactReadout fields={fields} />}

        <Card size="small" title={MANAGEMENT_WIZARD_CARDS.term}>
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

        {notice && <FeePaymentCard form={form} />}
        {notice && <ItemsCard form={form} />}
        {notice && <DeliveryCard form={form} />}
        {notice ? <UnitMarksCard form={form} fields={fields} items={mandateItems} /> : <LegacyMandateList items={mandateItems} />}
        {notice && (
          <ManagementStatusAnnexCard fields={fields} onChange={(statusAnnex) => onFieldsChange({ ...fields, statusAnnex })} />
        )}
        {notice && <NoticeCard />}
      </Flex>
    </Form>
  );
}

/** 確認頁的提醒：交付日要滿三個曆日才能線上送簽（MIL-242）。 */
function ManagementConfirmNotices() {
  return <Alert type="info" showIcon title="契約全文交付給委託人的日期" description={REVIEW_PERIOD_NOTICE} />;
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
          開啟委託管理契約書 PDF
        </Typography.Link>
      ),
    },
  ] satisfies NonNullable<React.ComponentProps<typeof Descriptions>['items']>;
}

export const managementWizardUi: WizardTypeUi<ManagementContractFields> = {
  hasMandateItems: true,
  PropertyStep: ManagementPropertyStep,
  FieldsStep: ManagementFieldsStep,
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
