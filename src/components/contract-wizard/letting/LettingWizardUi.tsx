'use client';

// 房屋委託租賃契約書的建約 wizard 畫面（#855）。步驟、儲存、執業人員指派、簽署區與送簽的共用流程在 ContractWizard。
// 欄位名稱與必填的規則取自 LETTING_MANDATE_FIELDS（和契約條文同一份），這裡只決定分組與輸入元件。
// 業者與經紀人的登記資料由平台帶入，唯讀（使用者 2026-12-17 定案）。委託人的姓名與 Email 由申請帶入。

import type { ReactNode } from 'react';
import { Button, Card, Checkbox, Col, DatePicker, Descriptions, Flex, Form, Input, InputNumber, Row, Select, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import ContractNotice from '@/components/ContractNotice';
import { lettingMandateIssues, LETTING_MANDATE_FIELDS } from '@/lib/letting-mandate';
import { documentNameOf } from '@/lib/labels';
import { MANDATARY_LOCKED_HINT, MANDATOR_LOCKED_HINT } from '@/lib/labels/management-wizard-labels';
import { currentTemplate } from '@/lib/template-registry';
import type { ContractPartyRole, LettingMandateContractFields } from '@/lib/types';
import PlatformFields from '../management/PlatformFields';
import type { FieldsStepProps, PropertyStepProps, SplitFieldsWizardUi, StepErrorProps, SummaryContext } from '../types';
import styles from '../steps.module.css';
import { lettingFormValuesOf, mergeLettingFormValues } from './letting-form';

type Fields = LettingMandateContractFields;
type Option = { value: string | boolean; label: string };

const DEFS = new Map(LETTING_MANDATE_FIELDS.map((def) => [def.key, def]));
const AGREED: Option[] = [{ value: 'agreed', label: '同意' }, { value: 'not_agreed', label: '不同意' }];
const PERIOD_UNITS: Option[] = [{ value: 'month', label: '個月' }, { value: 'year', label: '年' }];

/** 一個欄位。名稱、必填與提示取自欄位表；`label` 只給欄位表沒有的子欄位。 */
function Field({ name, label, children, valuePropName }: { name: string; label?: string; children: ReactNode; valuePropName?: string }) {
  const def = DEFS.get(name);
  return (
    <Form.Item
      name={name.split('.')}
      label={label ?? def?.label}
      extra={def?.hint}
      valuePropName={valuePropName}
      rules={def?.required ? [{ required: true, message: def.required }] : undefined}
    >
      {children}
    </Form.Item>
  );
}

const Text = ({ name, label }: { name: string; label?: string }) => <Field name={name} label={label}><Input /></Field>;
const Amount = ({ name, label, suffix = '元', max }: { name: string; label?: string; suffix?: string; max?: number }) => (
  <Field name={name} label={label}><InputNumber min={0} max={max} className={styles.full} suffix={suffix} /></Field>
);
const DateField = ({ name }: { name: string }) => <Field name={name}><DatePicker className={styles.full} /></Field>;
const Choice = ({ name, label, options }: { name: string; label?: string; options: Option[] }) => (
  <Field name={name} label={label}><Select placeholder="請選擇" options={options as { value: string; label: string }[]} /></Field>
);

/** 短而相關的欄位同一排。 ui-exempt K15: 起訖日、面積、百分比這類成對的短欄位 */
function Pair({ children }: { children: ReactNode[] }) {
  return (
    <Row gutter={12}>
      {children.map((child, index) => (
        <Col key={index} xs={24} md={24 / children.length}>{child}</Col>
      ))}
    </Row>
  );
}

function Period({ name }: { name: 'collectEvery' | 'leaseTerm' }) {
  const def = DEFS.get(name)!;
  return (
    <Pair>
      {[
        <Form.Item key="count" name={[name, 'count']} label={def.label} rules={[{ required: true, message: def.required }]}><InputNumber min={1} precision={0} className={styles.full} /></Form.Item>,
        <Form.Item key="unit" name={[name, 'unit']} label={`${def.label}的單位`}><Select options={PERIOD_UNITS as { value: string; label: string }[]} /></Form.Item>,
      ]}
    </Pair>
  );
}

function StepShell({ form, onDirty, stepError, children }: Pick<FieldsStepProps<Fields>, 'form' | 'onDirty'> & StepErrorProps & { children: ReactNode }) {
  return (
    <>
      <ContractNotice items={stepError ? [{ key: 'step-error', type: 'error', title: stepError, body: null }] : []} />
      <Form form={form} layout="vertical" size="small" requiredMark validateTrigger="onBlur" scrollToFirstError={{ focus: true }} onValuesChange={onDirty}>
        <Flex vertical gap="large">{children}</Flex>
      </Form>
    </>
  );
}

function TemplateStep({ stepError }: PropertyStepProps<Fields> & StepErrorProps) {
  const template = currentTemplate('letting_mandate');
  return (
    <>
      <ContractNotice
        items={[
          ...(template ? [{ key: 'template-limit', type: 'info' as const, title: '範本的使用限制', body: template.note }] : []),
          ...(stepError ? [{ key: 'step-error', type: 'error' as const, title: stepError, body: null }] : []),
        ]}
      />
      <Card size="small" title={documentNameOf('letting_mandate')}>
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

function PartiesStep({ form, fields, practitionerSlot, onDirty, stepError }: FieldsStepProps<Fields> & StepErrorProps) {
  return (
    <StepShell form={form} onDirty={onDirty} stepError={stepError}>
      <Card size="small" title="委託人（屋主）">
        <Form.Item label="委託人姓名" extra={MANDATOR_LOCKED_HINT}><Input disabled value={fields.mandatorName} /></Form.Item>
        <Form.Item label="委託人 Email" extra={MANDATOR_LOCKED_HINT}><Input disabled value={fields.mandatorEmail} /></Form.Item>
        <Text name="mandatorContact.phone" />
        <Text name="mandatorContact.mailingAddress" />
        <Text name="mandatorContact.registeredAddress" />
      </Card>
      <Card size="small" title="受託人（經紀業者）與經紀人">
        {practitionerSlot}
        <PlatformFields
          items={[
            { key: 'name', label: '受託人名稱', value: fields.mandataryName },
            { key: 'taxId', label: '受託人統一編號', value: fields.mandatary.taxId },
            { key: 'broker', label: '經紀人姓名', value: fields.broker.name },
            { key: 'certificate', label: '經紀人證書字號', value: fields.broker.certificateNo },
          ]}
        />
        <Form.Item name="mandataryEmail" label="受託人 Email" extra={MANDATARY_LOCKED_HINT}><Input disabled /></Form.Item>
        <Text name="mandatary.representative" />
        <Text name="mandatary.phone" />
        <Text name="mandatary.mailingAddress" />
        <Text name="mandatary.registeredAddress" />
        <Text name="broker.phone" />
        <Text name="broker.mailingAddress" />
        <Text name="broker.registeredAddress" />
      </Card>
      <Card size="small" title="委託期間與服務報酬">
        <Pair>{[<DateField key="s" name="termStart" />, <DateField key="e" name="termEnd" />]}</Pair>
        <Amount name="feeMonths" suffix="個月" />
        <Pair>{[<Amount key="s" name="feeOnSigningPercent" suffix="%" max={100} />, <Amount key="d" name="feeOnDeliveryPercent" suffix="%" max={100} />]}</Pair>
        <Form.Item name="exclusive" valuePropName="checked" extra={DEFS.get('exclusive')!.hint}><Checkbox>專任委託</Checkbox></Form.Item>
      </Card>
    </StepShell>
  );
}

function ContentStep({ form, onDirty, stepError }: FieldsStepProps<Fields> & StepErrorProps) {
  const hasParking = Form.useWatch('hasParking', form) as boolean | undefined;
  const hasKeyMoney = Form.useWatch('hasKeyMoney', form) as boolean | undefined;
  const wholeHouse = Form.useWatch(['use', 'wholeHouse'], form) as boolean | undefined;
  const parkingUse = Form.useWatch(['use', 'parking'], form) as string | undefined;
  const condition = Form.useWatch(['condition', 'kind'], form) as string | undefined;
  const payment = Form.useWatch('paymentMethod', form) as string | undefined;
  return (
    <StepShell form={form} onDirty={onDirty} stepError={stepError}>
      <Card size="small" title="房屋標示">
        <Text name="property.owners" />
        <Text name="property.address" />
        <DateField name="property.completedOn" />
        <Pair>{(['mainArea', 'annexArea', 'sharedArea'] as const).map((key) => <Amount key={key} name={`property.${key}`} suffix="㎡" />)}</Pair>
        <Pair>{[<Text key="a" name="property.buildingNo" />, <Text key="b" name="property.rightsScope" />]}</Pair>
        <Pair>{[<Text key="a" name="property.sharedBuildingNo" />, <Text key="b" name="property.sharedRightsScope" />]}</Pair>
        <Text name="property.encumbrance" />
        <Text name="property.occupancy" />
        <Text name="property.note" />
      </Card>
      <Card size="small" title="使用範圍、車位與現況">
        <Form.Item name={['use', 'wholeHouse']} valuePropName="checked"><Checkbox>房屋全部出租</Checkbox></Form.Item>
        {!wholeHouse && <Pair>{[<Text key="f" name="use.floor" label="樓層" />, <Text key="r" name="use.rooms" label="房間數" />, <Text key="n" name="use.roomNo" label="第幾室" />]}</Pair>}
        <Text name="use.other" label="其他使用範圍" />
        <Form.Item name="hasParking" valuePropName="checked"><Checkbox>有車位</Checkbox></Form.Item>
        {hasParking && (
          <>
            <Pair>
              {[
                <Choice key="p" name="parking.position" label="車位位置" options={[{ value: 'above', label: '地上' }, { value: 'surface', label: '地面' }, { value: 'under', label: '地下' }]} />,
                <Text key="l" name="parking.level" label="車位樓層" />,
                <Text key="n" name="parking.number" label="車位編號" />,
              ]}
            </Pair>
            <Pair>
              {[
                <Choice key="a" name="parking.access" label="進出方式" options={[{ value: 'ramp', label: '坡道式' }, { value: 'lift', label: '升降式' }]} />,
                <Text key="al" name="parking.accessLevel" label="進出的樓層" />,
                <Choice key="k" name="parking.kind" label="車位型式" options={[{ value: 'flat', label: '平面式' }, { value: 'mechanical', label: '機械式' }]} />,
              ]}
            </Pair>
            <Choice name="use.parking" label="車位的使用範圍" options={[{ value: 'whole', label: '全部' }, { value: 'part_time', label: '只在日間或夜間' }]} />
            {parkingUse === 'part_time' && <Text name="use.parkingTime" label="車位的使用時間" />}
          </>
        )}
        <Choice
          name="condition.kind"
          options={[
            { value: 'owner_occupied', label: '房屋所有權人自行使用' },
            { value: 'vacant', label: '空屋，無人使用' },
            { value: 'tenanted', label: '現有承租人' },
            { value: 'other', label: '其他' },
          ]}
        />
        {condition === 'tenanted' && <Pair>{[<Text key="n" name="condition.tenantName" />, <DateField key="e" name="condition.tenancyEnd" />]}</Pair>}
        {condition === 'other' && <Text name="condition.note" />}
      </Card>
      <Card size="small" title="附屬設備">
        <Form.List name="equipment">
          {(rows, { add, remove }) => (
            <Flex vertical gap="small">
              {rows.map((row, index) => (
                // ui-exempt K15: 一項設備的名稱、數量與移除是同一組
                <Row key={row.key} gutter={12} align="bottom">
                  <Col flex="auto"><Form.Item name={[row.name, 'name']} label={`第 ${index + 1} 項設備`} rules={[{ required: true, message: '請填設備名稱' }]}><Input /></Form.Item></Col>
                  <Col flex="120px"><Form.Item name={[row.name, 'quantity']} label="數量" rules={[{ required: true, message: '請填數量' }]}><InputNumber min={1} precision={0} className={styles.full} /></Form.Item></Col>
                  <Col><Form.Item><Button danger icon={<DeleteOutlined />} aria-label={`移除第 ${index + 1} 項設備`} onClick={() => remove(row.name)} /></Form.Item></Col>
                </Row>
              ))}
              <div><Button icon={<PlusOutlined />} onClick={() => add({ name: '', quantity: 1 })}>新增設備</Button></div>
            </Flex>
          )}
        </Form.List>
      </Card>
      <Card size="small" title="出租條件">
        <Amount name="rent" />
        <Period name="collectEvery" />
        <Choice name="paymentMethod" options={[{ value: 'cash', label: '現金' }, { value: 'bill', label: '票據' }, { value: 'other', label: '其他' }]} />
        {payment === 'other' && <Text name="paymentNote" />}
        <Amount name="deposit" />
        <Form.Item name="hasKeyMoney" valuePropName="checked" extra={DEFS.get('keyMoney')!.hint}><Checkbox>收取押租金</Checkbox></Form.Item>
        {hasKeyMoney && <Pair>{[<Amount key="a" name="keyMoney.amount" />, <Choice key="e" name="keyMoney.extraRent" options={[{ value: true, label: '另收租金' }, { value: false, label: '不另收租金' }]} />]}</Pair>}
        <Text name="purpose" />
        <Choice name="subletting" options={[{ value: 'allowed', label: '得轉租' }, { value: 'not_allowed', label: '不得轉租' }]} />
        <Period name="leaseTerm" />
        <Field name="otherTerms"><Input.TextArea rows={2} /></Field>
      </Card>
      <Card size="small" title="其他約定">
        <Choice name="mandatorSubleasing" options={[{ value: 'none', label: '不是，房屋是委託人自己的' }, { value: 'whole', label: '是，轉租全部' }, { value: 'part', label: '是，轉租一部' }]} />
        <Text name="handoverItems" />
        <Choice name="depositCollection" options={AGREED} />
        <Amount name="forfeitedDepositPercent" suffix="%" max={100} />
        <Choice name="advertising" options={AGREED} />
        <Choice name="dispute" options={[{ value: 'court', label: '租賃標的所在地的地方法院' }, { value: 'arbitration', label: '依仲裁法仲裁' }]} />
      </Card>
    </StepShell>
  );
}

function summaryItems(fields: Fields, { labels, contractId }: SummaryContext) {
  const issues = lettingMandateIssues(fields);
  return [
    { key: 'mandator', label: labels.partyA, children: `${fields.mandatorName}（${fields.mandatorEmail}）` },
    { key: 'mandatary', label: labels.partyB, children: `${fields.mandataryName}（${fields.mandataryEmail}）` },
    { key: 'address', label: '房屋地址', span: 2, children: fields.property.address || '—' },
    { key: 'term', label: '委託期間', children: fields.termStart && fields.termEnd ? `${fields.termStart} 到 ${fields.termEnd}` : '—' },
    { key: 'rent', label: '租金', children: fields.rent === null ? '—' : `每月 ${fields.rent.toLocaleString('zh-TW')} 元` },
    { key: 'exclusive', label: '委託方式', children: fields.exclusive ? '專任委託' : '一般委託' },
    { key: 'missing', label: '缺漏', children: issues.length === 0 ? '都已填完' : `還有 ${issues.length} 個項目要處理` },
    {
      key: 'pdf',
      label: 'PDF 預覽',
      span: 2,
      children: (
        <Typography.Link href={`/api/contracts/${contractId}/pdf`} target="_blank" rel="noreferrer">
          開啟{documentNameOf('letting_mandate')} PDF
        </Typography.Link>
      ),
    },
  ];
}

export const lettingMandateWizardUi: SplitFieldsWizardUi<Fields> = {
  PropertyStep: TemplateStep,
  PartiesStep,
  ContentStep,
  ConfirmNotices: () => null,
  summaryItems,
  formValuesOf: lettingFormValuesOf,
  mergeFormValues: mergeLettingFormValues,
  // 雙方的姓名與 Email 由申請與登錄資料帶入，不從指派區改
  partyFormValues: (_role: ContractPartyRole, person) => (_role === 'party_b' ? { mandataryEmail: person.email } : {}) as Record<string, string>,
};
