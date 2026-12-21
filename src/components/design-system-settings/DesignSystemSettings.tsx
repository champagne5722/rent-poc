'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import SingleTemplate from '@/components/reui/templates/SingleTemplate';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { BRAND_MESSAGE, parseHex, type Hex } from '@/lib/design-system/brand';
import { FORBIDDEN_NOTICE, brandDraft, designSystemView, type DesignSystemViewInput, type DesignSystemViewState } from '@/lib/design-system/view';
import { NAV_LABEL } from '@/lib/nav/labels';

// 設計系統（設定 › 設計系統，#1132）：平台營運者看後台實際使用的顏色、字級與尺寸，並調整品牌色。版型是單欄的設定變體。
// 這個檔只選版型並傳資料，加上存檔與還原的請求：畫面上的字與資料的形狀在 lib/design-system/view.ts，外觀在版型與主題檔。
// 這裡不得寫樣式、類別或原生元素（G5，rent/ds-page-composes-only）。
// 存檔成功後重新整理路由：根版型重新讀覆寫值，整個後台的新版頁面換成新的品牌色。

const ENDPOINT = '/api/settings/design-system';

export type DesignSystemSettingsProps = (DesignSystemViewInput | { kind: 'forbidden' }) & { theme?: DsTheme };

function BrandEditor({ theme, ...initial }: DesignSystemViewInput & { theme?: DsTheme }) {
  const router = useRouter();
  // 已存的值留在這裡：存檔成功當下就換，不等 router.refresh() 帶回新的 props，儲存與還原的停用狀態才不會慢一步
  const [saved, setSaved] = useState(initial.saved);
  const props: DesignSystemViewInput = { ...initial, saved };
  const effective = saved ?? props.defaultBrand;
  const [state, setState] = useState<DesignSystemViewState>({ input: effective, lastValid: effective, busy: false });

  const onInput = (value: string) => setState((s) => ({ ...s, input: value, lastValid: parseHex(value) ?? s.lastValid, serverError: undefined, notice: undefined }));

  async function send(method: 'PUT' | 'DELETE', brand: Hex | null, notice: 'saved' | 'reset') {
    setState((s) => ({ ...s, busy: true, serverError: undefined, notice: undefined }));
    try {
      const response = await fetch(ENDPOINT, { method, headers: { 'Content-Type': 'application/json' }, body: brand ? JSON.stringify({ brand }) : undefined });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setState((s) => ({ ...s, busy: false, serverError: body?.error ?? BRAND_MESSAGE.requestFailed }));
        return;
      }
      const next = brand ?? props.defaultBrand;
      setSaved(brand);
      setState({ input: next, lastValid: next, busy: false, notice });
      router.refresh();
    } catch {
      setState((s) => ({ ...s, busy: false, serverError: BRAND_MESSAGE.requestFailed }));
    }
  }

  const onSave = () => {
    const draft = brandDraft(props, state.input);
    if (draft.brand && draft.valid) void send('PUT', draft.brand, 'saved');
  };
  const onReset = () => void send('DELETE', null, 'reset');

  return <SingleTemplate {...designSystemView({ ...props, theme }, state, { onInput, onSave, onReset })} theme={theme} />;
}

export default function DesignSystemSettings(props: DesignSystemSettingsProps) {
  if ('kind' in props) return <SingleTemplate title={NAV_LABEL.designSystem} variant="settings" sections={[]} notice={FORBIDDEN_NOTICE} theme={props.theme} />;
  return <BrandEditor {...props} />;
}
