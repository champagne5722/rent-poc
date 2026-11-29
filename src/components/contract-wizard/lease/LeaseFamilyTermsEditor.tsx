'use client';

// 包租與轉租合約第 ② 步的 `terms` 欄位（MIL-211 畫面段甲）：租賃範圍與次承租人通訊地址。
// 兩個元件都放在第 ② 步的 antd Form 裡，欄位名稱是 ['terms', ...]，轉換在 lease-terms-form.ts。
// 通訊地址在離開欄位或按下一步後才顯示錯誤（F8）。送簽前的必填檢查在 contract-types/sublease.ts，精靈與送簽共用同一份。
// 租賃合約沒有這兩組欄位。其餘 17 個選項沿用預設值，這個畫面不編輯。

import { Card, Col, Form, Input, Radio, type FormInstance } from 'antd';
import { LEASE_SCOPE_NOTE_MAX_LENGTH, LEASE_SCOPE_TEXT, MAILING_ADDRESS_MAX_LENGTH, SUBLEASE_MAILING_ADDRESS_TEXT } from '@/lib/labels/lease-family-labels';

/** 次承租人通訊地址。放在雙方資訊卡的 Row 裡，只給轉租合約。 */
export function SubleaseMailingAddressField() {
  return (
    <Col span={24}>
      <Form.Item
        name={['terms', 'partyB', 'mailingAddress']}
        label={SUBLEASE_MAILING_ADDRESS_TEXT.label}
        extra={SUBLEASE_MAILING_ADDRESS_TEXT.hint}
        validateTrigger="onBlur"
        rules={[
          { required: true, whitespace: true, message: SUBLEASE_MAILING_ADDRESS_TEXT.requiredMessage },
          { max: MAILING_ADDRESS_MAX_LENGTH, message: SUBLEASE_MAILING_ADDRESS_TEXT.tooLongMessage },
        ]}
      >
        <Input autoComplete="street-address" />
      </Form.Item>
    </Col>
  );
}

/** 租賃範圍：全部或一部。一部時才出現房間與位置的說明欄。包租與轉租合約都有。 */
export function LeaseScopeCard({ form }: { form: FormInstance }) {
  const scope = Form.useWatch(['terms', 'scope'], form) as 'whole' | 'part' | undefined;
  return (
    <Card size="small" title={LEASE_SCOPE_TEXT.card}>
      <Form.Item name={['terms', 'scope']} label={LEASE_SCOPE_TEXT.scopeLabel} validateTrigger="onChange">
        <Radio.Group
          options={[
            { value: 'whole', label: LEASE_SCOPE_TEXT.whole },
            { value: 'part', label: LEASE_SCOPE_TEXT.part },
          ]}
        />
      </Form.Item>
      {scope === 'part' && (
        <Form.Item
          name={['terms', 'scopeNote']}
          label={LEASE_SCOPE_TEXT.noteLabel}
          extra={LEASE_SCOPE_TEXT.noteHint}
          validateTrigger="onBlur"
          rules={[{ max: LEASE_SCOPE_NOTE_MAX_LENGTH, message: LEASE_SCOPE_TEXT.noteTooLongMessage }]}
        >
          <Input />
        </Form.Item>
      )}
    </Card>
  );
}
