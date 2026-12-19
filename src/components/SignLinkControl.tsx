import type { ReactNode } from 'react';
import { Alert, Button, Flex, Typography } from 'antd';
import { SIGN_LINK_TEXT, type SignLinkOutcome } from '@/lib/sign-link/copy-sign-link';

// 「取得〈姓名〉的簽署連結」的畫面（見 GLOSSARY.md「簽署連結」，#979）：email 沒收到時的備案。
// 畫面不顯示網址：按下後連結直接複製到剪貼簿，回饋寫明是哪一位。文字與複製行為在 @/lib/sign-link/copy-sign-link，
// 新版文件頁（#944）用同一份。只管畫面：怎麼向伺服器要連結由呼叫端決定。
// children 放同一列的其他按鈕，例如「重寄簽署通知」；有 children 時，複製失敗的指引才提到重寄。

export interface SignLinkControlProps {
  /** 目前簽署人的姓名，用在按鈕文字。 */
  signerName: string | null;
  loading: boolean;
  /** 最近一次嘗試的結果。null 代表還沒按過，或簽署人已改變而作廢。 */
  outcome: SignLinkOutcome | null;
  onFetch: () => void;
  /** 停用按鈕，例如同一區塊有其他操作進行中。 */
  disabled?: boolean;
  children?: ReactNode;
}

export default function SignLinkControl({ signerName, loading, outcome, onFetch, disabled = false, children }: SignLinkControlProps) {
  return (
    <Flex vertical gap="small">
      <Flex align="center" gap="small" wrap="wrap">
        <Button size="small" loading={loading} disabled={disabled} onClick={onFetch}>
          {signerName ? SIGN_LINK_TEXT.button(signerName) : SIGN_LINK_TEXT.buttonFallback}
        </Button>
        {children}
      </Flex>
      {/* 即時區一直在畫面上，只換文字：每次按下先清空，連按兩次的成功也讀得出來 */}
      <div role="status">{outcome?.kind === 'copied' && <Typography.Text type="success">{outcome.message}</Typography.Text>}</div>
      {outcome?.kind === 'fetch_failed' && <Alert type="error" showIcon role="alert" message={outcome.message} />}
      {outcome?.kind === 'copy_blocked' && (
        <Alert
          type="error"
          showIcon
          role="alert"
          message={outcome.title}
          description={
            <Flex vertical gap="small" align="flex-start">
              <span>{outcome.message}</span>
              {children && <span>{SIGN_LINK_TEXT.resendHint}</span>}
              <Button size="small" loading={loading} disabled={disabled} onClick={onFetch}>
                {SIGN_LINK_TEXT.retry}
              </Button>
            </Flex>
          }
        />
      )}
    </Flex>
  );
}
