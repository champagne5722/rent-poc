import { describe, expect, it } from 'vitest';
import { OFFICIAL_SHELL_PAGES, usesOfficialShell } from './official-shell';

// 應用組合的 ReUI 版（#1222）：整頁就是 shadcn/ui 官方的 sidebar-07，後台外框（AppShell）讓出位置。
// 只有應用組合的兩頁、而且是 ReUI 版時才讓；其他後台頁面與 Linear 版一律用後台外框。
describe('哪些頁用官方外框', () => {
  it('應用組合的外框與資料列表，ReUI 版（網址參數）', () => {
    expect(usesOfficialShell('/settings/design-system/compositions/shell', 'reui', undefined)).toBe(true);
    expect(usesOfficialShell('/settings/design-system/compositions/list', 'reui', undefined)).toBe(true);
  });

  it('沒有網址參數時看 cookie；網址參數優先', () => {
    expect(usesOfficialShell('/settings/design-system/compositions/list', undefined, 'reui')).toBe(true);
    expect(usesOfficialShell('/settings/design-system/compositions/list', 'linear', 'reui')).toBe(false);
  });

  it('原型一律用官方外框，不看主題', () => {
    for (const path of ['/settings/design-system/prototypes/cases', '/settings/design-system/prototypes/cases/case-1']) expect(usesOfficialShell(path, 'linear', undefined), path).toBe(true);
  });

  it('Linear 版、沒有指定主題時，用後台外框', () => {
    expect(usesOfficialShell('/settings/design-system/compositions/list', 'linear', undefined)).toBe(false);
    expect(usesOfficialShell('/settings/design-system/compositions/shell', undefined, undefined)).toBe(false);
  });

  it('展示站的其他頁與一般後台頁面，就算是 ReUI 版也用後台外框', () => {
    for (const path of ['/settings/design-system', '/settings/design-system/templates/list', '/settings/design-system/compositions', '/settings/design-system/compositions/list/x', '/properties']) {
      expect(usesOfficialShell(path, 'reui', 'reui'), path).toBe(false);
    }
  });

  it('登記使用官方外框的正式頁：只有登記的那一頁，不含它底下的頁，不看主題（#1392）', () => {
    expect(OFFICIAL_SHELL_PAGES).toEqual(['/cases', '/home', '/demo/mail', '/demo/sms']);
    for (const theme of [undefined, 'linear', 'reui']) expect(usesOfficialShell('/cases', theme, undefined), String(theme)).toBe(true);
    // 案件詳情、合約文件等還沒換的頁照舊用後台外框
    for (const path of ['/cases/abc', '/cases/new', '/contracts/abc', '/', '/home/x', '/demo/mail/x']) expect(usesOfficialShell(path, 'reui', 'reui'), path).toBe(false);
  });
});
