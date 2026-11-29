'use client';

// 委託管理契約第 ② 步的條款卡（MIL-212 畫面段甲，範本 v3）：報酬的給付、委託管理項目、催收與交付、電子通知與其他約定。
// 欄位名稱用 ['terms', ...] 的巢狀路徑，轉換在 management-form.ts。必填欄位標必填，送簽前由確認頁的缺漏清單再檢查一次。

import { Card, Checkbox, Col, Flex, Form, Input, InputNumber, Row, Typography, type FormInstance } from 'antd';
import { MANAGEMENT_FIXED_ITEMS, MANAGEMENT_OPTIONAL_ITEMS, mandateScopesForItems } from '@/lib/management-notice';
import { MAX_DELIVERY_DAYS } from '@/lib/management-notice-clauses';
import { mandateScopeText } from '@/lib/mandate-schedule';
import {
  DELIVERY_FIELD_LABELS,
  FEE_PAY_METHOD_LABELS,
  FEE_PERIOD_HINT,
  ITEMS_HINT,
  MANAGEMENT_WIZARD_CARDS,
  NOTICE_CONSENT_LABELS,
  REVIEW_PERIOD_NOTICE,
} from '@/lib/labels/management-wizard-labels';
import { MANAGEMENT_FEE_PAY_METHODS, MANAGEMENT_FIXED_ITEM_CODES, MANAGEMENT_OPTIONAL_ITEM_CODES, type ManagementFeePayMethod, type ManagementOptionalItemCode } from '@/lib/types';
import styles from './management.module.css';
import formStyles from '../steps.module.css';

const required = (label: string) => [{ required: true, message: `請輸入${label}` }];

/** 報酬的給付：週期、給付日與給付方式（公告應記載事項第四點）。 */
export function FeePaymentCard({ form }: { form: FormInstance }) {
  const methods = (Form.useWatch(['terms', 'feePayMethods'], form) ?? []) as ManagementFeePayMethod[];
  return (
    <Card size="small" title={MANAGEMENT_WIZARD_CARDS.feePayment}>
      <Row gutter={12}>
        <Col xs={24} md={12}>
          <Form.Item name={['terms', 'feePeriodMonths']} label="報酬給付週期" extra={FEE_PERIOD_HINT} rules={required('報酬給付週期')}>
            <InputNumber min={1} precision={0} className={formStyles.full} suffix="個月" />
          </Form.Item>
        </Col>
        <Col xs={24} md={12}>
          <Form.Item name={['terms', 'feePayDay']} label="每期給付日" rules={required('每期給付日')}>
            <InputNumber min={1} max={31} precision={0} className={formStyles.full} suffix="日" />
          </Form.Item>
        </Col>
        <Col span={24}>
          <Form.Item name={['terms', 'feePayMethods']} label="報酬給付方式" validateTrigger="onChange" rules={[{ required: true, message: '請至少選一種給付方式' }]}>
            <Checkbox.Group options={MANAGEMENT_FEE_PAY_METHODS.map((m) => ({ value: m, label: FEE_PAY_METHOD_LABELS[m] }))} />
          </Form.Item>
        </Col>
        {methods.includes('transfer') && (
          <>
            <Col xs={24} md={8}>
              <Form.Item name={['terms', 'feeBankName']} label="轉帳的金融機構" rules={required('轉帳的金融機構')}>
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name={['terms', 'feeAccountName']} label="轉帳的戶名" rules={required('轉帳的戶名')}>
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name={['terms', 'feeAccountNo']} label="轉帳的帳號" rules={required('轉帳的帳號')}>
                <Input inputMode="numeric" />
              </Form.Item>
            </Col>
          </>
        )}
        {methods.includes('other') && (
          <Col span={24}>
            <Form.Item name={['terms', 'feeOtherNote']} label="其他給付方式" rules={required('其他給付方式')}>
              <Input />
            </Form.Item>
          </Col>
        )}
      </Row>
    </Card>
  );
}

/** 委託管理項目：固定七項只讀，選配七項勾選。委託範圍由勾選推導。 */
export function ItemsCard({ form }: { form: FormInstance }) {
  const chosen = (Form.useWatch(['terms', 'optionalItems'], form) ?? []) as ManagementOptionalItemCode[];
  const scopes = mandateScopeText(mandateScopesForItems({ managementTerms: { optionalItems: chosen } }));
  return (
    <Card size="small" title={MANAGEMENT_WIZARD_CARDS.items}>
      <Flex vertical gap="middle">
        <Flex vertical gap="small">
          <Typography.Text strong>固定項目</Typography.Text>
          <Typography.Text type="secondary" className="type-caption">
            {ITEMS_HINT.fixed}
          </Typography.Text>
          <ul className={styles.itemList}>
            {MANAGEMENT_FIXED_ITEM_CODES.map((code) => (
              <li key={code}>{MANAGEMENT_FIXED_ITEMS[code]}</li>
            ))}
          </ul>
        </Flex>
        <Form.Item name={['terms', 'optionalItems']} label="選配項目" extra={ITEMS_HINT.optional} className={formStyles.flush}>
          <Checkbox.Group
            options={MANAGEMENT_OPTIONAL_ITEM_CODES.map((code) => ({ value: code, label: MANAGEMENT_OPTIONAL_ITEMS[code] }))}
          />
        </Form.Item>
        <Typography.Text type="secondary" className="type-caption">
          {ITEMS_HINT.derivedScope}目前的委託範圍：{scopes}。
        </Typography.Text>
      </Flex>
    </Card>
  );
}

/** 催收與交付：催收期限，以及代收租金或押金時的交付方式與期限（公告應記載事項第五點與第九點）。 */
export function DeliveryCard({ form }: { form: FormInstance }) {
  const chosen = (Form.useWatch(['terms', 'optionalItems'], form) ?? []) as ManagementOptionalItemCode[];
  const rent = chosen.includes('rent_collection');
  const deposit = chosen.includes('deposit_collection');
  return (
    <Card size="small" title={MANAGEMENT_WIZARD_CARDS.delivery}>
      <Row gutter={12}>
        <Col xs={24} md={12}>
          <Form.Item name={['terms', 'dunningDays']} label={DELIVERY_FIELD_LABELS.dunningDays} rules={required('催收的日數')}>
            <InputNumber min={1} precision={0} className={formStyles.full} suffix="日" />
          </Form.Item>
        </Col>
        {(rent || deposit) && (
          <Col xs={24} md={12}>
            <Form.Item
              name={['terms', 'deliveryDays']}
              label={DELIVERY_FIELD_LABELS.deliveryDays}
              extra={`不得超過 ${MAX_DELIVERY_DAYS} 日`}
              rules={required('交付的日數')}
            >
              <InputNumber min={1} max={MAX_DELIVERY_DAYS} precision={0} className={formStyles.full} suffix="日" />
            </Form.Item>
          </Col>
        )}
        {rent && (
          <Col span={24}>
            <Form.Item name={['terms', 'rentDeliveryNote']} label={DELIVERY_FIELD_LABELS.rentDeliveryNote} rules={required('收取租金的交付方式')}>
              <Input />
            </Form.Item>
          </Col>
        )}
        {deposit && (
          <Col span={24}>
            <Form.Item name={['terms', 'depositDeliveryNote']} label={DELIVERY_FIELD_LABELS.depositDeliveryNote} rules={required('收取押金的交付方式')}>
              <Input />
            </Form.Item>
          </Col>
        )}
      </Row>
    </Card>
  );
}

/** 電子通知的同意（兩個勾選，不預先勾）與其他約定事項。 */
export function NoticeCard() {
  return (
    <Card size="small" title={MANAGEMENT_WIZARD_CARDS.notice}>
      <Flex vertical gap="middle">
        <Flex vertical gap="small">
          <Form.Item name={['terms', 'noticeEmail']} valuePropName="checked" className={formStyles.flush}>
            <Checkbox>{NOTICE_CONSENT_LABELS.email}</Checkbox>
          </Form.Item>
          <Form.Item name={['terms', 'noticePlatform']} valuePropName="checked" className={formStyles.flush}>
            <Checkbox>{NOTICE_CONSENT_LABELS.platform}</Checkbox>
          </Form.Item>
          <Typography.Text type="secondary" className="type-caption">
            {NOTICE_CONSENT_LABELS.hint}
          </Typography.Text>
        </Flex>
        <Form.Item name="extra" label="其他約定事項" extra="沒有請留空。內容不得牴觸本契約各條，也不得記載公告的不得記載事項。">
          <Input.TextArea rows={3} />
        </Form.Item>
        <Typography.Text type="secondary" className="type-caption">
          {REVIEW_PERIOD_NOTICE}
        </Typography.Text>
      </Flex>
    </Card>
  );
}
