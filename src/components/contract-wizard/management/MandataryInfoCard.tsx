'use client';

// 受託人與租賃住宅管理人員的資料卡（MIL-212 畫面段甲，公告應記載事項第十五點）。
// 公司名稱、統一編號、登記證字號與管理人員的姓名、證書字號、email 由平台帶入，唯讀。
// 代表人姓名、營業地址、聯絡電話與管理人員的通訊地址、聯絡電話由受託人（業者）擬約時填。

import { Flex, Form, Input } from 'antd';
import {
  MANAGER_FIELD_LABELS,
  MANAGER_TITLE,
  MANAGEMENT_WIZARD_CARDS,
  MANDATARY_FIELD_LABELS,
} from '@/lib/labels/management-wizard-labels';
import { TERMS } from '@/lib/labels';
import type { ManagementContractFields } from '@/lib/types';
import PlatformFields from './PlatformFields';
import styles from './management.module.css';

export default function MandataryInfoCard({ fields }: { fields: ManagementContractFields }) {
  const mandatary = fields.mandatary;
  const manager = fields.manager;
  const mandataryLabel = (key: keyof typeof MANDATARY_FIELD_LABELS) => `${TERMS.mandatary}${MANDATARY_FIELD_LABELS[key]}`;
  const managerLabel = (key: keyof typeof MANAGER_FIELD_LABELS) => `${MANAGER_TITLE}${MANAGER_FIELD_LABELS[key]}`;
  return (
    // 「雙方」卡片裡的一組，不是獨立的卡片（卡片不巢狀）
    <section className={styles.group} aria-label={MANAGEMENT_WIZARD_CARDS.mandatary}>
      <h2 className={`type-section-title ${styles.groupTitle}`}>{MANAGEMENT_WIZARD_CARDS.mandatary}</h2>
      <Flex vertical gap="middle">
        <PlatformFields
          items={[
            { key: 'entityName', label: mandataryLabel('entityName'), value: mandatary?.entityName },
            { key: 'taxId', label: mandataryLabel('taxId'), value: mandatary?.taxId },
            { key: 'licenseNo', label: mandataryLabel('licenseNo'), value: mandatary?.licenseNo },
            { key: 'managerName', label: managerLabel('name'), value: manager?.name },
            { key: 'managerCertificateNo', label: managerLabel('certificateNo'), value: manager?.certificateNo },
            { key: 'managerEmail', label: managerLabel('email'), value: manager?.email },
          ]}
        />
        <Flex vertical>
          <Form.Item
            name={['mandatary', 'representative']}
            label={mandataryLabel('representative')}
            rules={[{ required: true, message: `請輸入${mandataryLabel('representative')}` }]}
          >
            <Input autoComplete="name" />
          </Form.Item>
          <Form.Item
            name={['mandatary', 'phone']}
            label={mandataryLabel('phone')}
            rules={[{ required: true, message: `請輸入${mandataryLabel('phone')}` }]}
          >
            <Input type="tel" inputMode="tel" autoComplete="tel" />
          </Form.Item>
          <Form.Item
            name={['mandatary', 'registeredAddress']}
            label={mandataryLabel('registeredAddress')}
            rules={[{ required: true, message: `請輸入${mandataryLabel('registeredAddress')}` }]}
          >
            <Input autoComplete="street-address" />
          </Form.Item>
          <Form.Item
            name={['manager', 'phone']}
            label={managerLabel('phone')}
            rules={[{ required: true, message: `請輸入${managerLabel('phone')}` }]}
          >
            <Input type="tel" inputMode="tel" autoComplete="tel" />
          </Form.Item>
          <Form.Item
            name={['manager', 'mailingAddress']}
            label={managerLabel('mailingAddress')}
            rules={[{ required: true, message: `請輸入${managerLabel('mailingAddress')}` }]}
          >
            <Input autoComplete="street-address" />
          </Form.Item>
        </Flex>
      </Flex>
    </section>
  );
}
