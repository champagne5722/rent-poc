import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 一級頁面的標題、瀏覽器分頁標題與返回連結的文字都取自 src/lib/nav/labels.ts（#249）。
// 這個守門測試讀原始碼：每個一級頁面的檔案必須引用對應的 NAV_LABEL key，且整個 src 不得再出現舊標題與預設的「返回列表」。

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/** 一級頁面：選單名稱的 key，與必須引用它的檔案（標題、沒有權限時的標題、瀏覽器分頁標題）。 */
const FIRST_LEVEL_PAGES: ReadonlyArray<readonly [key: string, files: readonly string[]]> = [
  ['properties', ['src/app/properties/(list)/ForbiddenList.tsx', 'src/app/properties/(list)/page.tsx']],
  ['inquiries', ['src/components/InquiryList.tsx', 'src/app/inquiries/(list)/page.tsx']],
  ['requests', ['src/components/mandate-requests/RequestList.tsx', 'src/app/requests/(list)/page.tsx']],
  ['cases', ['src/app/cases/(list)/ForbiddenList.tsx', 'src/app/cases/(list)/page.tsx']],
  ['notifications', ['src/components/NotificationList.tsx', 'src/app/notifications/(list)/ForbiddenList.tsx', 'src/app/notifications/(list)/page.tsx']],
  ['workbench', ['src/app/(workbench)/page.tsx']],
  ['practice', ['src/components/PracticePanel.tsx', 'src/app/practice/(page)/page.tsx']],
  ['practitioner', ['src/components/PractitionerPanel.tsx', 'src/app/practitioner/(page)/page.tsx']],
  ['members', ['src/components/MembersPanel.tsx', 'src/app/settings/members/(list)/page.tsx']],
  ['paymentAccounts', ['src/components/PaymentAccountList.tsx', 'src/app/payment-accounts/(list)/page.tsx']],
  ['desk', ['src/components/DeskQueue.tsx', 'src/app/desk/(list)/page.tsx']],
  ['designSystem', ['src/components/design-system-settings/DesignSystemSettings.tsx', 'src/components/design-system-settings/DesignSystemOverview.tsx', 'src/app/settings/design-system/page.tsx', 'src/app/settings/design-system/tokens/page.tsx', 'src/lib/design-system/view.ts']],
];

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(ROOT, path)).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('一級頁面的標題取自選單常數', () => {
  it.each(FIRST_LEVEL_PAGES.flatMap(([key, files]) => files.map((file) => [key, file] as const)))('%s：%s 引用 NAV_LABEL', (key, file) => {
    expect(read(file)).toContain(`NAV_LABEL.${key}`);
  });

  it('沒有權限的頁面標題也取自選單常數', () => {
    expect(read('src/app/requests/(list)/page.tsx')).toMatch(/NoAccess title=\{NAV_LABEL\.requests\}/);
    expect(read('src/app/inquiries/(list)/page.tsx')).toMatch(/NoAccess title=\{NAV_LABEL\.inquiries\}/);
    expect(read('src/app/practice/(page)/page.tsx')).toMatch(/NoAccess title=\{NAV_LABEL\.practice\}/);
    expect(read('src/app/practitioner/(page)/page.tsx')).toMatch(/NoAccess title=\{NAV_LABEL\.practitioner\}/);
    expect(read('src/app/payment-accounts/(list)/page.tsx')).toMatch(/NoAccess title=\{NAV_LABEL\.paymentAccounts\}/);
    // 審核台改用列表版型（#1130）：沒有權限時同一個 DeskQueue 傳 notice，標題仍是 NAV_LABEL.desk
    expect(read('src/app/desk/(list)/page.tsx')).toMatch(/<DeskQueue [^>]*notice=/);
    expect(read('src/components/DeskQueue.tsx')).toMatch(/title=\{NAV_LABEL\.desk\}/);
    expect(read('src/app/settings/members/(list)/page.tsx')).toMatch(/NoAccess title=\{NAV_LABEL\.members\}/);
    // 設計系統用單欄版型（#1132）：沒有權限時同一個主元件傳 notice，標題仍是 NAV_LABEL.designSystem
    expect(read('src/app/settings/design-system/tokens/page.tsx')).toMatch(/<DesignSystemSettings kind="forbidden"/);
    expect(read('src/components/design-system-settings/DesignSystemOverview.tsx')).toMatch(/title=\{NAV_LABEL\.designSystem\}/);
    expect(read('src/components/design-system-settings/DesignSystemSettings.tsx')).toMatch(/title=\{NAV_LABEL\.designSystem\}/);
  });
});

describe('舊標題與預設返回文字已拿掉', () => {
  const OLD_TITLES = ['待處理的事', '執業主體登錄', '我的證書登錄', '收款帳戶列表', '審核項目列表', '通知列表', '物件列表', '合約列表', '案件列表', '申請列表'];
  const files = sourceFiles('src/app').concat(sourceFiles('src/components'));

  it.each(OLD_TITLES)('「%s」不再當標題寫死', (title) => {
    const hits = files.filter((file) => new RegExp(`(title[=:] ?[{]?['"])${title}`).test(read(file)));
    expect(hits).toEqual([]);
  });

  it('PageHeader 沒有「返回列表」預設文字，返回連結的 label 必填', () => {
    const header = read('src/components/page/PageHeader.tsx');
    expect(header).not.toContain('返回列表');
    expect(header).toMatch(/back\?: \{ href: string; label: string \}/);
  });

  it('src 沒有寫死的「返回…列表」', () => {
    const hits = sourceFiles('src').filter((file) => /返回[^'"`\s]*列表/.test(read(file)));
    expect(hits).toEqual([]);
  });
});
