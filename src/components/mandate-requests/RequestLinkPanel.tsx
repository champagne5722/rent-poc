'use client';

import { App as AntApp, Button, Flex, Input, QRCode, Typography } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import styles from './mandate-requests.module.css';

// 申請連結的顯示區：QR code、連結文字、複製按鈕、失效時間（MIL-206 畫面段，GitHub #253 抽出共用）。
// 產生連結後的結果頁與申請詳情重新產生連結後共用。連結的明碼只在產生與重新產生的回應出現一次，
// 呼叫端把它放在記憶體，這個元件只負責顯示與複製。平台不寄信，沒有「寄給屋主」的按鈕。
// 要放在 antd 的 App 底下，複製的結果用 message 顯示。

export interface RequestLinkPanelProps {
  /** 完整網址（瀏覽器的 origin 加上 API 回的站內路徑）。 */
  url: string;
  /** 申請的法定名稱，例如「委託管理申請」。給 QR code 的說明用。 */
  kindLabel: string;
  /** 連結失效時間（ISO）。 */
  deadline: string | null;
  /** 連結帶有業者代填的物件資料時為 true。 */
  hasDraft?: boolean;
}

export default function RequestLinkPanel({ url, kindLabel, deadline, hasDraft = false }: RequestLinkPanelProps) {
  const { message } = AntApp.useApp();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      message.success('已複製連結');
    } catch {
      message.error('這個瀏覽器不能自動複製。請選取連結文字後自己複製。');
    }
  };

  return (
    <Flex gap="large" wrap align="flex-start">
      <QRCode value={url} type="svg" aria-label={`${kindLabel}連結的 QR code`} />
      <Flex vertical gap="middle" className={styles.linkColumn}>
        <Input readOnly value={url} aria-label="申請連結" />
        <Flex gap="small" wrap>
          <Button type="primary" icon={<CopyOutlined aria-hidden />} onClick={() => void copy()}>
            複製連結
          </Button>
        </Flex>
        {deadline && <Typography.Text type="secondary">連結有效到 {formatTaipeiDateTime(deadline)}，之後失效。</Typography.Text>}
        {hasDraft && <Typography.Text type="secondary">連結帶有你代填的物件資料。屋主確認前，這些資料不算登錄。</Typography.Text>}
      </Flex>
    </Flex>
  );
}
