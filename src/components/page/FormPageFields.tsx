'use client';

import { ConfigProvider, Flex, Form, theme } from 'antd';
import type { FormProps } from 'antd';
import type { ReactNode } from 'react';
import styles from './FormPageFields.module.css';

// 表單頁的欄位區包裝（#274）：Form 加上欄位間距與寬度上限。
// 欄位之間留出錯誤訊息的位置：錯誤文字不貼著下一個欄位的標籤。間距用 antd 的 token，不選取 antd 內部 class。
// 卡片維持全寬，欄位區限制寬度並靠左（同建約精靈的內容寬度）。
// 放在 Card 內，children 是 Form 的內容。其餘屬性原樣交給 antd 的 Form。

export interface FormPageFieldsProps<Values> extends Omit<FormProps<Values>, 'children'> {
  children: ReactNode;
  /** 小標題與各組欄位之間的間距。預設 middle。 */
  gap?: 'small' | 'middle' | 'large';
}

export default function FormPageFields<Values>({ children, gap = 'middle', ...formProps }: FormPageFieldsProps<Values>) {
  const { token } = theme.useToken();
  return (
    <ConfigProvider theme={{ components: { Form: { itemMarginBottom: token.marginLG + token.marginXS } } }}>
      <Form<Values> {...formProps}>
        <Flex vertical gap={gap} className={styles.fields}>
          {children}
        </Flex>
      </Form>
    </ConfigProvider>
  );
}
