'use client';

// 業者端唯讀顯示委託人填的三個值與是否已填（MIL-212 畫面段甲，決定 9）。
// 這三個值只由委託人自己填（戶籍地址、通訊地址、聯絡電話）。業者讀得到，因為契約要印出來（management-draft.ts）。
// 值取自合約欄位 `mandatorContact`：業者呼叫委託人的讀取 API 會得到 404，所以不走那支 API。
// 不新增通知。還沒填時，提示業者通知委託人到平台填寫。委託人是代辦帳號時沒有人能登入，改提示請屋主補填（MIL-265）。

import { Alert, Card, Descriptions, Flex, Tag, Typography } from 'antd';
import { isReservedEmail } from '@/lib/auth/reserved-email';
import { MANDATOR_CONTACT_FIELD_LABELS, MANAGEMENT_WIZARD_CARDS, MANDATOR_CONTACT_PROXY_EMPTY_HINT, MANDATOR_CONTACT_STATUS } from '@/lib/labels/management-wizard-labels';
import { TERMS } from '@/lib/labels';
import { mandatorContactFilled } from '@/lib/management-send-missing';
import type { ManagementContractFields } from '@/lib/types';

export default function MandatorContactReadout({ fields }: { fields: Pick<ManagementContractFields, 'mandatorContact'> & { mandatorEmail?: string } }) {
  const contact = fields.mandatorContact;
  const filled = mandatorContactFilled(fields);
  const show = (value: string | undefined) => (value && value.trim() !== '' ? value : MANDATOR_CONTACT_STATUS.notFilled);
  return (
    <Card
      size="small"
      title={MANAGEMENT_WIZARD_CARDS.mandatorContact}
      extra={<Tag color={filled ? 'success' : undefined}>{filled ? MANDATOR_CONTACT_STATUS.filled : MANDATOR_CONTACT_STATUS.empty}</Tag>}
    >
      <Flex vertical gap="small">
        <Typography.Text type="secondary" className="type-caption">
          {MANDATOR_CONTACT_STATUS.readonlyHint}
        </Typography.Text>
        {!filled && <Alert type="info" showIcon title={isReservedEmail(fields.mandatorEmail) ? MANDATOR_CONTACT_PROXY_EMPTY_HINT : MANDATOR_CONTACT_STATUS.emptyHint} />}
        <Descriptions
          column={1}
          size="small"
          items={[
            { key: 'registered', label: `${TERMS.mandator}${MANDATOR_CONTACT_FIELD_LABELS.registeredAddress}`, children: show(contact?.registeredAddress) },
            { key: 'mailing', label: `${TERMS.mandator}${MANDATOR_CONTACT_FIELD_LABELS.mailingAddress}`, children: show(contact?.mailingAddress) },
            { key: 'phone', label: `${TERMS.mandator}${MANDATOR_CONTACT_FIELD_LABELS.phone}`, children: show(contact?.phone) },
          ]}
        />
      </Flex>
    </Card>
  );
}
