import { Alert, Button, Flex, Skeleton, Typography } from 'antd';
import { PRODUCT_NAME } from '@/components/auth/product-name';
import styles from './PublicScreens.module.css';

// 公開確認頁共用的外殼與固定畫面（紙本簽署 MIL-250、代辦申請 MIL-258）。只畫畫面，不呼叫 API，也不持有狀態。
// 所有無效連結共用同一個畫面，文字用 API 回的訊息，不依原因改字或改版面。

/** 元素掛上畫面時，把焦點移進去。步驟換畫面後，讀螢幕的人與鍵盤使用者才會從新內容開始。 */
export const focusOnMount = (node: HTMLElement | null) => node?.focus();

/** 對方用手機：主要按鈕至少 44 px 高。 */
export const touchTargetClass = styles.touchTarget;

export function PublicFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className={styles.page}>
      <div className={styles.panel}>
        <Typography.Text strong className={styles.brand}>
          {PRODUCT_NAME}
        </Typography.Text>
        <Flex vertical gap="large">
          {children}
        </Flex>
      </div>
    </main>
  );
}

export function InvalidScreen({ message }: { message: string }) {
  return (
    <PublicFrame>
      <h1 className="type-page-title">連結無法使用</h1>
      <Alert type="warning" showIcon title={message} />
    </PublicFrame>
  );
}

export function FailedScreen({ onReload }: { onReload: () => void }) {
  return (
    <PublicFrame>
      <h1 className="type-page-title">暫時無法開啟</h1>
      <Alert type="error" showIcon title="頁面載入失敗，請稍後再試。" />
      <Flex>
        <Button size="large" className={styles.touchTarget} onClick={onReload}>
          重新整理頁面
        </Button>
      </Flex>
    </PublicFrame>
  );
}

export function LoadingScreen() {
  return (
    <PublicFrame>
      <div role="progressbar" aria-label="正在載入頁面" aria-busy="true">
        <Skeleton active />
      </div>
    </PublicFrame>
  );
}

export function DoneScreen({ title }: { title: string }) {
  return (
    <PublicFrame>
      <div role="status">
        <Flex vertical gap="small">
          <h1 className="type-page-title" tabIndex={-1} ref={focusOnMount}>
            {title}
          </h1>
          <Typography.Paragraph>你可以關閉這個頁面。</Typography.Paragraph>
        </Flex>
      </div>
    </PublicFrame>
  );
}
