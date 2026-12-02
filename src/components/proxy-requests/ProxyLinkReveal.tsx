'use client';

import { Alert, App as AntApp, Button, Flex, Input, Typography } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import CardNote from '@/components/page/CardNote';
import SettingsSection from '@/components/page/SettingsSection';
import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import styles from './proxy-requests.module.css';

// 確認連結的顯示區塊（MIL-258 畫面段甲，ADR-0033）。連結的明碼只在建立與重發的回應出現一次，
// 呼叫端把它放在記憶體，這個元件只負責顯示與複製。畫面寫明「只顯示這一次」與「平台不寄信」。
// 沒有 QR code，沒有寄信按鈕：業者自己把連結交給屋主。

export interface ProxyLinkRevealProps {
  /** 完整網址（瀏覽器的 origin 加上 API 回的站內路徑）。 */
  url: string;
  /** 連結失效時間（ISO）。 */
  expiresAt: string | null;
  /** 補填連結（MIL-265）。標題與說明換成補填的文字，其餘相同。 */
  variant?: 'confirm' | 'contact';
}

export default function ProxyLinkReveal({ url, expiresAt, variant = 'confirm' }: ProxyLinkRevealProps) {
  const { message } = AntApp.useApp();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      message.success(T.copied);
    } catch {
      message.error(T.copyFailed);
    }
  };

  return (
    <SettingsSection title={variant === 'contact' ? T.contactLinkSectionTitle : T.linkSectionTitle}>
      <Alert type="warning" showIcon title={T.linkOnceTitle} description={T.linkOnceDescription} />
      <Flex vertical gap="middle" className={styles.linkColumn}>
        <Input readOnly value={url} aria-label={T.linkInputLabel} />
        <Flex gap="small" wrap>
          <Button type="primary" icon={<CopyOutlined aria-hidden />} onClick={() => void copy()}>
            {T.copyButton}
          </Button>
        </Flex>
        {expiresAt && <Typography.Text type="secondary">{T.linkValidUntil(formatTaipeiDateTime(expiresAt))}</Typography.Text>}
      </Flex>
      <CardNote>{variant === 'contact' ? T.contactLinkSectionNote : T.linkSectionNote}</CardNote>
    </SettingsSection>
  );
}
