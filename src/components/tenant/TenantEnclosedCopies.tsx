import { Button, Flex, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import type { TenantCaseDetail } from '@/lib/tenant';

// 承租人案件頁「合約」區塊的轉租同意確認書（#929）。包租業者和次承租人簽轉租契約時，
// 必須提供出租人同意轉租的書面文件（租賃住宅市場發展及管理條例第 29 條第 2 項）。只有轉租案件有這一列。

export const ENCLOSED_COPY_LABEL = '轉租同意確認書';

/** 「合約」區塊的 Descriptions 列。不是轉租案件時回空陣列。 */
export function enclosedCopyItems(detail: TenantCaseDetail) {
  if (detail.caseKind !== 'sublease') return [];
  return [{ key: 'enclosed', label: ENCLOSED_COPY_LABEL, children: <TenantEnclosedCopies detail={detail} /> }];
}

function TenantEnclosedCopies({ detail }: { detail: TenantCaseDetail }) {
  if (detail.enclosedCopies.length === 0) {
    return <Typography.Text type="secondary">還沒有可下載的轉租同意確認書，請聯絡包租業者。</Typography.Text>;
  }
  return (
    <Flex vertical gap={8} align="flex-start">
      {detail.enclosedCopies.map((copy) =>
        copy.downloadable ? (
          // 主要動作是「下載已簽合約」，這一顆用 default
          <Button key={copy.id} icon={<DownloadOutlined />} href={`/api/tenant/cases/${detail.id}/enclosed-copies/${copy.id}`}>
            下載{ENCLOSED_COPY_LABEL}
          </Button>
        ) : (
          // 紙本簽署的附件二印在包租契約書後面，沒有自己的電子檔；線上簽署取檔失敗時也是這樣
          <Typography.Text key={copy.id} type="secondary">
            {ENCLOSED_COPY_LABEL}沒有可下載的電子檔，請向包租業者索取。
          </Typography.Text>
        ),
      )}
    </Flex>
  );
}
