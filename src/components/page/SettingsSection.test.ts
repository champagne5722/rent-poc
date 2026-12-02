// @vitest-environment node
import type { ComponentProps } from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SettingsSection from './SettingsSection';

describe('SettingsSection', () => {
  it('沒有常駐說明的欄位：屬性型別不含 description（npm run typecheck 會驗證這行的 ts-expect-error）', () => {
    // @ts-expect-error SettingsSection 沒有 description 屬性
    const props: ComponentProps<typeof SettingsSection> = { title: '標題', description: '常駐說明', children: null };
    expect(props.title).toBe('標題');
  });

  it('標題與內容照常渲染', () => {
    const props: ComponentProps<typeof SettingsSection> = { title: '標題', children: '內容' };
    const html = renderToStaticMarkup(createElement(SettingsSection, props));
    expect(html).toContain('標題');
    expect(html).toContain('內容');
  });
});
