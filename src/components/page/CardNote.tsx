import { Typography } from 'antd';
import type { ReactNode } from 'react';

// 卡片內容之後的一行次要文字。放含隱私、金流或法律效果的事實，原文不改。
// 事實與某個控制項的決定有關時，改放在那個控制項之前或它的 extra。

export default function CardNote({ children }: { children: ReactNode }) {
  return <Typography.Text type="secondary">{children}</Typography.Text>;
}
