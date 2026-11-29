'use client';

// 送簽方式的選擇（MIL-250 畫面段甲，spec MIL-207）。送簽的按鈕在哪裡，這個選擇就在哪裡。
// 預設是線上。選紙本時，說明接下來的三步：列印、雙方簽章、上傳掃描檔。
// 只組合 antd 的 Card、Radio、Flex、Typography，不改外觀。

import { Card, Flex, Radio, Typography } from 'antd';
import { SIGNING_METHOD_TEXT, type SigningMethodChoice } from '@/lib/labels/paper-signing-labels';
import styles from './paper-signing.module.css';

export interface SigningMethodPickerProps {
  value: SigningMethodChoice;
  onChange: (value: SigningMethodChoice) => void;
  /** 送簽中，或其他讓選擇不能改的時候。 */
  disabled?: boolean;
}

export default function SigningMethodPicker({ value, onChange, disabled }: SigningMethodPickerProps) {
  return (
    <Card size="small" title={SIGNING_METHOD_TEXT.title}>
      <Flex vertical gap="middle">
        <Radio.Group
          name="signing_method"
          aria-label={SIGNING_METHOD_TEXT.title}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as SigningMethodChoice)}
        >
          <Flex vertical gap="small">
            <Radio value="online">
              <Flex vertical>
                <Typography.Text>{SIGNING_METHOD_TEXT.online}</Typography.Text>
                <Typography.Text type="secondary" className="type-caption">
                  {SIGNING_METHOD_TEXT.onlineHint}
                </Typography.Text>
              </Flex>
            </Radio>
            <Radio value="paper">
              <Flex vertical>
                <Typography.Text>{SIGNING_METHOD_TEXT.paper}</Typography.Text>
                <Typography.Text type="secondary" className="type-caption">
                  {SIGNING_METHOD_TEXT.paperHint}
                </Typography.Text>
              </Flex>
            </Radio>
          </Flex>
        </Radio.Group>
        {value === 'paper' && (
          <Flex vertical gap="small" role="status" className={styles.paperSteps}>
            <Typography.Text strong>{SIGNING_METHOD_TEXT.paperStepsTitle}</Typography.Text>
            <ol className={styles.stepList}>
              {SIGNING_METHOD_TEXT.paperSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <Typography.Text type="secondary">{SIGNING_METHOD_TEXT.paperNoMail}</Typography.Text>
          </Flex>
        )}
      </Flex>
    </Card>
  );
}
