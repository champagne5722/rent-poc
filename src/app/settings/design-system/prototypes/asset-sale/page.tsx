import type { Metadata } from 'next';
import AssetSalePrototype from '@/components/design-system-settings/AssetSalePrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { assetPageHref, assetParams } from '@/lib/design-system/prototype-asset/pages';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

export default async function AssetSalePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = assetParams(await searchParams);
  const access = await openDesignSystem(assetPageHref('sale', params));
  return <AssetSalePrototype params={params} forbidden={access === 'forbidden'} />;
}
