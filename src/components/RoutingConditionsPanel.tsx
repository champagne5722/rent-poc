'use client';

// 分流條件（ADR-0021 決議 1）：建約 wizard 第一步顯示業務類型、承租人是否為包租業者，是否有經紀業者居間由平台帶入，都是唯讀。
// 前兩項由案件種類決定（MIL-209、MIL-203）：只有租賃案件有業務類型，承租人是包租業者就是包租案件。
// 系統依條件算出簽署序列並顯示；規則未定義的組合顯示原因，由呼叫端擋下一步。
// 排序與擋下的判斷都在 src/lib/signature-routing/，這裡只畫畫面。

import { Alert, Col, Flex, Form, Radio, Row, Tag, Typography } from 'antd';
import styles from '@/components/contract-wizard/steps.module.css';
import { RightOutlined } from '@ant-design/icons';
import { BUSINESS_TYPES } from '@/lib/cases';
import { BUSINESS_TYPE_LABELS } from '@/lib/labels';
import { evaluateRouting, hasPractitionerSeat } from '@/lib/signature-routing';
import type { ContractRoutingConditions } from '@/lib/types';

interface Props {
  value: ContractRoutingConditions;
}

const YES_NO = [
  { value: true, label: '是' },
  { value: false, label: '否' },
];

export default function RoutingConditionsPanel({ value }: Props) {
  const evaluation = evaluateRouting(value);
  const showBroker = value.brokerMediated;
  const brokerSpan = showBroker ? 8 : 12;

  return (
    <Flex vertical gap={12}>
      <Typography.Text strong>分流條件（決定誰要簽署與簽署順序）</Typography.Text>
      <Form layout="vertical" size="small">
        <Row gutter={12}>
          <Col span={8}>
            <Form.Item label="業務類型" className={styles.flush}>
              <Radio.Group
                disabled
                value={value.caseKind === 'lease' ? value.businessType : undefined}
                options={BUSINESS_TYPES.map((type) => ({ value: type, label: BUSINESS_TYPE_LABELS[type] }))}
              />
            </Form.Item>
          </Col>
          <Col span={brokerSpan}>
            <Form.Item label="承租人是否為包租業者" className={styles.flush}>
              <Radio.Group
                disabled
                value={value.caseKind === 'master_lease'}
                options={YES_NO}
              />
            </Form.Item>
          </Col>
          {showBroker && (
            <Col span={8}>
              <Form.Item
                label="是否有經紀業者居間"
                className={styles.flush}
                extra="這個租賃單位有生效的委託租賃案件，由平台帶入。"
              >
                <Radio.Group
                  disabled
                  value={value.brokerMediated}
                  options={YES_NO}
                />
              </Form.Item>
            </Col>
          )}
        </Row>
      </Form>

      {evaluation.ok ? (
        <>
          <Flex vertical gap={8}>
            <Typography.Text type="secondary">簽署序列</Typography.Text>
            <Flex wrap align="center" gap={8} aria-label="簽署序列">
              {evaluation.seats.map((seat, index) => (
                <Flex key={seat.ruleId} align="center" gap={8}>
                  {index > 0 && (
                    <Typography.Text type="secondary" aria-hidden>
                      <RightOutlined />
                    </Typography.Text>
                  )}
                  <Tag className={styles.tag}>
                    {index + 1}　{seat.fullLabel}
                  </Tag>
                </Flex>
              ))}
            </Flex>
          </Flex>
          {hasPractitionerSeat(evaluation.seats) && (
            <Alert
              type="warning"
              showIcon
              title="這個組合需要執業人員簽章"
              description="合約上會多一個執業人員的簽署欄，簽署區域也要為他設定。下一步填寫欄位時，要從平台登錄選擇執業主體與執業人員。"
            />
          )}
        </>
      ) : (
        <Alert type="error" showIcon title="這個分流條件無法繼續" description={evaluation.reason} />
      )}
    </Flex>
  );
}
