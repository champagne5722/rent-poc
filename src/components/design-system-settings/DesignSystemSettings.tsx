'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import SettingsTemplate from '@/components/reui/templates/SettingsTemplate';
import { BRAND_MESSAGE, parseHex, type Hex } from '@/lib/design-system/brand';
import { brandDraft, designSystemView, type DesignSystemViewInput, type DesignSystemViewState } from '@/lib/design-system/view';

// 設計系統（設定 › 設計系統）：平台營運者看後台實際使用的顏色、字級、尺寸與元件，並調整品牌色。頁面類型是「設定」（設計系統 v2）。
// 這個檔只選範本並傳資料，加上存檔與還原的請求：畫面上的字與資料的形狀在 lib/design-system/view.ts，外觀在範本與主題。
// 這裡不得寫樣式、類別或原生元素（eslint 的 rent/ds-page-composes-only）。
// 存檔成功後重新整理路由：根版型重新讀覆寫值，整個後台換成新的品牌色。

const ENDPOINT = '/api/settings/design-system';

export default function DesignSystemSettings(props: DesignSystemViewInput) {
  const router = useRouter();
  const effective = props.saved ?? props.defaultBrand;
  const [state, setState] = useState<DesignSystemViewState>({ input: effective, lastValid: effective, busy: false });

  const onInput = (value: string) => setState((s) => ({ ...s, input: value, lastValid: parseHex(value) ?? s.lastValid, serverError: undefined, notice: undefined }));

  async function send(method: 'PUT' | 'DELETE', brand: string | null, notice: 'saved' | 'reset') {
    setState((s) => ({ ...s, busy: true, serverError: undefined, notice: undefined }));
    try {
      const response = await fetch(ENDPOINT, { method, headers: { 'Content-Type': 'application/json' }, body: brand ? JSON.stringify({ brand }) : undefined });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setState((s) => ({ ...s, busy: false, serverError: body?.error ?? BRAND_MESSAGE.requestFailed }));
        return;
      }
      const next: Hex = parseHex(brand) ?? props.defaultBrand;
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

  return <SettingsTemplate {...designSystemView(props, state, { onInput, onSave, onReset })} />;
}
