'use client';

// 委託標的清單與每個租賃單位的標示（MIL-212 畫面段甲，公告應記載事項第二點）。
// 清單唯讀：租賃單位由申請帶入，擬約時不能增加或減少。委託範圍由委託管理項目的勾選推導，畫面不讓逐列勾選。
// 建號與權利範圍由平台帶入。他項權利、查封與委託管理的範圍必須由使用者明選，畫面不用預設值代填（待法務確認）。

import { Card, Descriptions, Flex, Form, Input, Radio, Typography, type FormInstance } from 'antd';
import { rightsScopeText } from '@/lib/contract-clauses';
import { mandateScopesForItems, unitMarkOf } from '@/lib/management-notice';
import { mandateScopeText, type MandateItem } from '@/lib/mandate-schedule';
import {
  MANAGEMENT_WIZARD_CARDS,
  MANDATE_LIST_EMPTY,
  MANDATE_LIST_SNAPSHOT_NOTE,
  PLATFORM_FILLED_TAG,
  PLATFORM_NOT_FILLED,
  RIGHTS_SCOPE_UNFILLED,
  UNIT_FIELD_LABELS,
  UNIT_RANGE_LABELS,
  UNIT_RANGE_NOTE_HINT,
} from '@/lib/labels/management-wizard-labels';
import type { NoticeItem } from '@/components/ContractNotice';
import type { ManagementContractFields, ManagementOptionalItemCode } from '@/lib/types';
import type { UnitFormValues } from './management-form';
import styles from './management.module.css';

const HAS_OPTIONS = [
  { value: true, label: '有' },
  { value: false, label: '無' },
];

interface UnitBlockProps {
  item: MandateItem;
  fields: ManagementContractFields;
  scopesText: string;
  values: UnitFormValues | undefined;
}

function UnitBlock({ item, fields, scopesText, values }: UnitBlockProps) {
  const mark = unitMarkOf(fields, item.propertyId);
  const base = ['units', item.propertyId] as const;
  return (
    <section className={styles.unit} aria-label={item.propertyName}>
      <h4 className={`type-section-title ${styles.unitTitle}`}>{item.propertyName}</h4>
      <Descriptions
        column={1}
        size="small"
        items={[
          { key: 'address', label: '門牌', children: item.propertyAddress || PLATFORM_NOT_FILLED },
          { key: 'scope', label: '委託範圍', children: scopesText },
          { key: 'buildingNo', label: `${UNIT_FIELD_LABELS.buildingNo}（${PLATFORM_FILLED_TAG}）`, children: mark.buildingNo || PLATFORM_NOT_FILLED },
          {
            key: 'rights',
            label: `${UNIT_FIELD_LABELS.rightsScope}（${PLATFORM_FILLED_TAG}）`,
            children: mark.rightsScope ? rightsScopeText(mark.rightsScope) : RIGHTS_SCOPE_UNFILLED,
          },
        ]}
      />
      <Form.Item
        name={[...base, 'hasEncumbrance']}
        validateTrigger="onChange"
        label={`${item.propertyName}：${UNIT_FIELD_LABELS.encumbrance}`}
        rules={[{ required: true, message: `請選擇${item.propertyName}有無設定他項權利` }]}
      >
        <Radio.Group options={HAS_OPTIONS} />
      </Form.Item>
      {values?.hasEncumbrance === true && (
        <Form.Item
          name={[...base, 'encumbranceKinds']}
          label={`${item.propertyName}：${UNIT_FIELD_LABELS.encumbranceKinds}`}
          rules={[{ required: true, message: `請填${item.propertyName}的他項權利種類` }]}
        >
          <Input />
        </Form.Item>
      )}
      <Form.Item
        name={[...base, 'hasSeizure']}
        validateTrigger="onChange"
        label={`${item.propertyName}：${UNIT_FIELD_LABELS.seizure}`}
        rules={[{ required: true, message: `請選擇${item.propertyName}有無查封登記` }]}
      >
        <Radio.Group options={HAS_OPTIONS} />
      </Form.Item>
      <Form.Item
        name={[...base, 'range']}
        validateTrigger="onChange"
        label={`${item.propertyName}：${UNIT_FIELD_LABELS.range}`}
        rules={[{ required: true, message: `請選擇${item.propertyName}委託管理的範圍` }]}
      >
        <Radio.Group options={[{ value: 'whole', label: UNIT_RANGE_LABELS.whole }, { value: 'part', label: UNIT_RANGE_LABELS.part }]} />
      </Form.Item>
      {values?.range === 'part' && (
        <Form.Item
          name={[...base, 'rangeNote']}
          label={`${item.propertyName}：${UNIT_FIELD_LABELS.rangeNote}`}
          extra={UNIT_RANGE_NOTE_HINT}
          rules={[{ required: true, message: `請填${item.propertyName}一部的範圍說明` }]}
        >
          <Input />
        </Form.Item>
      )}
    </section>
  );
}

interface Props {
  form: FormInstance;
  fields: ManagementContractFields;
  items: readonly MandateItem[];
}

/** 清單沒有租賃單位時的提示項目。 */
export function unitListEmptyNotice(items: readonly MandateItem[]): NoticeItem | null {
  return items.length === 0 ? { key: 'unit-list-empty', type: 'warning', title: MANDATE_LIST_EMPTY, body: null } : null;
}

export default function UnitMarksCard({ form, fields, items }: Props) {
  const units = Form.useWatch('units', form) as Record<string, UnitFormValues> | undefined;
  const chosen = (Form.useWatch(['terms', 'optionalItems'], form) ?? []) as ManagementOptionalItemCode[];
  const scopesText = mandateScopeText(mandateScopesForItems({ managementTerms: { optionalItems: chosen } }));
  return (
    <Card size="small" title={MANAGEMENT_WIZARD_CARDS.units}>
      <Flex vertical gap="middle">
        {items.map((item) => (
          <UnitBlock key={item.propertyId} item={item} fields={fields} scopesText={scopesText} values={units?.[item.propertyId]} />
        ))}
        {/* 清單的快照提醒，原文搬到內容之後 */}
        {items.length > 0 && (
          <Typography.Text type="secondary" className="type-caption">
            {MANDATE_LIST_SNAPSHOT_NOTE}
          </Typography.Text>
        )}
      </Flex>
    </Card>
  );
}
