import type { Metadata } from 'next';
import AssetMoneyPrototype from '@/components/design-system-settings/AssetMoneyPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { assetPageHref, assetParams } from '@/lib/design-system/prototype-asset/pages';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

export default async function AssetMoneyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = assetParams(await searchParams);
  const access = await openDesignSystem(assetPageHref('money', params));
  return <AssetMoneyPrototype params={params} forbidden={access === 'forbidden'} />;
}
