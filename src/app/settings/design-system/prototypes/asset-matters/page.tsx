import type { Metadata } from 'next';
import AssetMattersPrototype from '@/components/design-system-settings/AssetMattersPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { assetPageHref, assetParams } from '@/lib/design-system/prototype-asset/pages';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

export default async function AssetMattersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = assetParams(await searchParams);
  const access = await openDesignSystem(assetPageHref('matters', params));
  return <AssetMattersPrototype params={params} forbidden={access === 'forbidden'} />;
}
