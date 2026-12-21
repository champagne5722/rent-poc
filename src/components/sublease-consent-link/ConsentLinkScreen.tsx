import { Button, Descriptions, Flex, Typography } from 'antd';
import { FailedScreen, InvalidScreen, LoadingScreen, PublicFrame, touchTargetClass } from '@/components/public-confirm/PublicScreens';
import { SUBLEASE_CONSENT_TEMPLATE } from '@/lib/clause-library';
import { filePath, type PageLoad } from './api';

// 附件二的下載畫面（#1053）。只畫畫面，不呼叫 API。外殼、載入、無效與失敗的畫面和其他公開連結頁共用。

export const DOWNLOAD_LABEL = '下載文件（PDF）';

export default function ConsentLinkScreen({ code, load, onReload }: { code: string; load: PageLoad | null; onReload: () => void }) {
  if (load === null) return <LoadingScreen />;
  if (load.kind === 'invalid') return <InvalidScreen message={load.message} />;
  if (load.kind === 'failed') return <FailedScreen onReload={onReload} />;
  const { practice_name: practice, property_address: address } = load.view;
  return (
    <PublicFrame>
      <Flex vertical gap="small">
        <h1 className="type-page-title">{SUBLEASE_CONSENT_TEMPLATE.name}</h1>
        <Typography.Paragraph>這是出租人（屋主）同意{practice}轉租的書面文件，請下載後保存。</Typography.Paragraph>
      </Flex>
      <Descriptions
        bordered
        size="small"
        column={1}
        items={[
          { key: 'practice', label: '包租業者', children: practice },
          ...(address.trim() === '' ? [] : [{ key: 'address', label: '租賃標的地址', children: address }]),
        ]}
      />
      <Button type="primary" size="large" block className={touchTargetClass} href={filePath(code)}>
        {DOWNLOAD_LABEL}
      </Button>
      <Typography.Text type="secondary">連結過期或下載失敗時，請向{practice}索取新的連結。</Typography.Text>
    </PublicFrame>
  );
}
