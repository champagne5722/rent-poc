import type { ReactNode } from 'react';
import { Button, Flex, Typography } from 'antd';
import styles from './SignLinkControl.module.css';

// 「取得簽署連結」的畫面（見 GLOSSARY.md「簽署連結」）：email 沒收到時的備案。
// 合約頁與點交證明區塊共用（MIL-267），兩處的按鈕文字、連結顯示與複製行為一致。
// 只管畫面：怎麼向伺服器要連結由呼叫端決定。children 放同一列的其他按鈕，例如合約的「重寄簽署通知」。

export const SIGN_LINK_TEXT = {
  fetch: '取得簽署連結',
  copy: '複製連結',
  copied: '已複製',
} as const;

export interface SignLinkControlProps {
  /** 已取得的簽署連結。null 代表還沒取得，或簽署狀態已改變而作廢。 */
  link: string | null;
  loading: boolean;
  onFetch: () => void;
  /** 停用按鈕，例如同一區塊有其他操作進行中。 */
  disabled?: boolean;
  children?: ReactNode;
}

export default function SignLinkControl({ link, loading, onFetch, disabled = false, children }: SignLinkControlProps) {
  return (
    <Flex vertical gap="small">
      <Flex align="center" gap="small" wrap="wrap">
        <Button size="small" loading={loading} disabled={disabled} onClick={onFetch}>
          {SIGN_LINK_TEXT.fetch}
        </Button>
        {children}
      </Flex>
      {link && (
        <Flex align="center" gap="small">
          <Typography.Link href={link} target="_blank" ellipsis className={styles.linkText}>
            {link}
          </Typography.Link>
          <Typography.Text copyable={{ text: link, tooltips: [SIGN_LINK_TEXT.copy, SIGN_LINK_TEXT.copied] }} />
        </Flex>
      )}
    </Flex>
  );
}
