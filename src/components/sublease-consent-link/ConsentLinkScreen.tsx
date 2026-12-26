import { Button } from '@/components/reui/official/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/reui/official/ui/card';
import { OfficialFailedScreen, OfficialFrame, OfficialInvalidScreen, OfficialLoadingScreen, OfficialTitle, TOUCH_TARGET } from '@/components/public-confirm/OfficialScreens';
import { SUBLEASE_CONSENT_TEMPLATE } from '@/lib/clause-library';
import { filePath, type PageLoad } from './api';

// 附件二的下載畫面（#1053），官方元件的版本（#1537，ADR-0121 決議 3）。只畫畫面，不呼叫 API。外殼、載入、無效與失敗的畫面和其他公開連結頁共用（OfficialScreens.tsx）。
// 下載是連結（指到同網域的檔案），外觀用官方按鈕，至少 44 px 高。長的業者名稱與地址在窄螢幕換行。

export const DOWNLOAD_LABEL = '下載文件（PDF）';

const WRAP = 'min-w-0 break-words';

export default function ConsentLinkScreen({ code, load, onReload }: { code: string; load: PageLoad | null; onReload: () => void }) {
  if (load === null) return <OfficialLoadingScreen />;
  if (load.kind === 'invalid') return <OfficialInvalidScreen message={load.message} />;
  if (load.kind === 'failed') return <OfficialFailedScreen onReload={onReload} />;
  const { practice_name: practice, property_address: address } = load.view;
  const rows = [
    { key: 'practice', label: '包租業者', value: practice },
    ...(address.trim() === '' ? [] : [{ key: 'address', label: '租賃標的地址', value: address }]),
  ];
  return (
    <OfficialFrame>
      <Card>
        <CardHeader>
          <OfficialTitle>{SUBLEASE_CONSENT_TEMPLATE.name}</OfficialTitle>
          <CardDescription className={WRAP}>這是出租人（屋主）同意{practice}轉租的書面文件，請下載後保存。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <dl className="flex flex-col rounded-xl border text-sm">
            {rows.map((row) => (
              <div key={row.key} className="flex min-w-0 flex-col gap-0.5 border-b px-4 py-2.5 last:border-b-0 sm:flex-row sm:gap-4">
                <dt className="shrink-0 text-muted-foreground sm:w-28">{row.label}</dt>
                <dd className={WRAP}>{row.value}</dd>
              </div>
            ))}
          </dl>
          <Button asChild size="lg" className={`${TOUCH_TARGET} w-full`}>
            <a href={filePath(code)}>{DOWNLOAD_LABEL}</a>
          </Button>
          <p className={`${WRAP} text-sm text-muted-foreground`}>連結過期或下載失敗時，請向{practice}索取新的連結。</p>
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}
