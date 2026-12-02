import type { ReactNode } from 'react';
import styles from './FormPageFields.module.css';

// 表單頁卡片內的小標題（#274）：h2 加 type-section-title，去掉預設外距。標題層級接在頁面 h1 之後。
// id 給群組用 aria-labelledby 指回來（例如沒有標籤的單選群組）。
// spaced：小標題在欄位群組裡面時，與之後的欄位拉開距離。

export interface FormGroupTitleProps {
  children: ReactNode;
  id?: string;
  spaced?: boolean;
}

export default function FormGroupTitle({ children, id, spaced = false }: FormGroupTitleProps) {
  return (
    <h2 id={id} className={`type-section-title ${styles.groupTitle}${spaced ? ` ${styles.spaced}` : ''}`}>
      {children}
    </h2>
  );
}
