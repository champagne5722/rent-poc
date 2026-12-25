import { describe, expect, it } from 'vitest';
import { DS_THEME_PARAM, compositionTheme, dsThemeHref, resolveDsTheme } from './ds-theme';

describe('展示站的尺寸主題', () => {
  it('網址參數優先，其次是 cookie，都沒有是 linear', () => {
    expect(resolveDsTheme('reui', 'linear')).toBe('reui');
    expect(resolveDsTheme('linear', 'reui')).toBe('linear');
    expect(resolveDsTheme(undefined, 'reui')).toBe('reui');
    expect(resolveDsTheme(undefined, undefined)).toBe('linear');
  });

  it('應用組合打開就是官方外觀，網址明寫 linear 才是舊版（#1633）', () => {
    expect(compositionTheme(undefined)).toBe('reui');
    expect(compositionTheme(['linear', 'linear'])).toBe('reui');
    expect(compositionTheme('linear')).toBe('linear');
  });

  it('不認得的值當成 linear', () => {
    expect(resolveDsTheme('x', 'y')).toBe('linear');
    expect(resolveDsTheme(['reui', 'linear'], undefined)).toBe('linear');
  });

  it('換主題的網址保留其他參數', () => {
    expect(dsThemeHref('/settings/design-system/templates/info', new URLSearchParams('mode=guided'), 'reui')).toBe(`/settings/design-system/templates/info?mode=guided&${DS_THEME_PARAM}=reui`);
    expect(dsThemeHref('/settings/design-system', new URLSearchParams('theme=reui'), 'linear')).toBe(`/settings/design-system?${DS_THEME_PARAM}=linear`);
  });
});
