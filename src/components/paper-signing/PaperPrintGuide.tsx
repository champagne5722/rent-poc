'use client';

// 選紙本簽署時，建約精靈第 3 步的內容（#785）：取代簽名框編輯器，說明列印與簽章的步驟。
// 只組合 antd 的 Card、Flex、Typography，文字取自 paper-signing-labels，不另寫一份。

import { Card, Flex, Typography } from 'antd';
import { SIGNING_METHOD_TEXT } from '@/lib/labels/paper-signing-labels';
import styles from './paper-signing.module.css';

export default function PaperPrintGuide() {
  return (
    <Card size="small" title={SIGNING_METHOD_TEXT.paperGuideTitle}>
      <Flex vertical gap="small">
        <Typography.Text>{SIGNING_METHOD_TEXT.paperNoFields}</Typography.Text>
        <Typography.Text strong>{SIGNING_METHOD_TEXT.paperStepsTitle}</Typography.Text>
        <ol className={styles.stepList}>
          {SIGNING_METHOD_TEXT.paperSteps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <Typography.Text type="secondary">{SIGNING_METHOD_TEXT.paperNoMail}</Typography.Text>
      </Flex>
    </Card>
  );
}
