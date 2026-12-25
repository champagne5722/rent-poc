// 部署後驗收的設計系統展示站（#1132）：判定規則、流程（只切換尺寸、不寫入、不存截圖），以及「驗收腳本的字串對得上畫面的字串」。
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { COOKIE_NAME, FORBIDDEN_TEXTS, HEADING_SELECTOR, OPERATOR_EMAIL, PAGES, STANDALONE_HEADING, UI, expectedFromCss, loadExpected,
  loadOfficialExpected, measureDetail, measureInBrowser, sameColor, measureProblems, openSwitchPage, pageProblems, readThemeTokens, switchBackToLinear, switchLinkInteractive, switchTheme, standaloneProblems, visitPage } from './demo-acceptance-design-system.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const GOOD = { path: '/settings/design-system', status: 200, finalPath: '/settings/design-system', hasTheme: true, hasHeading: true, bodyText: '設計系統 總覽' };

// ---- 判定規則：每一條各有一個反例 ----
test('pageProblems：全部條件都符合時沒有問題', () => {
  assert.deepEqual(pageProblems(GOOD), []);
});

test('pageProblems 反例：回應不是成功時失敗', () => {
  assert.match(pageProblems({ ...GOOD, status: 500 })[0], /回應 500/);
  assert.match(pageProblems({ ...GOOD, status: undefined })[0], /回應 無/);
});

test('pageProblems 反例：被導向登入頁時失敗', () => {
  assert.ok(pageProblems({ ...GOOD, finalPath: '/login' }).some((p) => /導向登入/.test(p)));
});

test('pageProblems 反例：沒有 ReUI 主題時失敗', () => {
  assert.ok(pageProblems({ ...GOOD, hasTheme: false }).some((p) => /ReUI 主題/.test(p)));
});

test('pageProblems 反例：沒有 h1 也沒有麵包屑時失敗', () => {
  assert.ok(pageProblems({ ...GOOD, hasHeading: false }).some((p) => /h1 或麵包屑/.test(p)));
});

test('pageProblems 反例：畫面是沒有權限的提示時失敗', () => {
  for (const text of FORBIDDEN_TEXTS) assert.ok(pageProblems({ ...GOOD, bodyText: `前文 ${text} 後文` }).some((p) => /沒有權限/.test(p)), text);
});

// ---- 流程用的假頁面 ----
function fakePage({ theme = true, heading = true, text = '設計系統', status = 200, redirectTo = null, measured = null, unhydratedClicks = 0, initialCookie = null } = {}) {
  const log = [];
  let current = '/';
  let cookie = initialCookie;
  let clicks = 0;
  const locator = (selector) => ({
    count: async () => (selector.includes('data-theme') ? (theme ? 1 : 0) : heading ? 1 : 0),
    first: () => ({ waitFor: async () => { if (selector.includes('data-theme') ? !theme : !heading) throw new Error('timeout'); } }),
    innerText: async () => text,
  });
  // 頁面還沒 hydrate 時點連結，只會照 href 換網址，onClick 沒有執行，cookie 不會寫入（ThemeSwitch.tsx 的 onClick 才寫 cookie）
  const link = (name) => ({ click: async () => { log.push(`click:${name}`); clicks += 1; if (clicks > unhydratedClicks) cookie = name.endsWith(UI.reui) ? 'reui' : 'linear'; } });
  return {
    log,
    context: () => ({ cookies: async () => (cookie ? [{ name: COOKIE_NAME, value: cookie }] : []) }),
    waitForFunction: async (_fn, arg) => { log.push(`waitForFunction:${arg.nav}>${arg.label}`); },
    goto: async (path) => {
      log.push(`goto:${path}`);
      current = redirectTo ?? path;
      return { ok: () => status < 400, status: () => status };
    },
    url: () => `https://demo.example${current}`,
    locator,
    getByRole: (role, { name }) => (role === 'navigation' ? { getByRole: (_r, o) => link(`${name}>${o.name}`) } : link(name)),
    waitForURL: async () => {},
    evaluate: async () => measured,
    setDefaultTimeout: () => {},
  };
}

// ---- 只看展示站：除了切換尺寸，不按任何會寫入的動作 ----
test('visitPage：只開頁面，不點任何東西、不填表', async () => {
  const page = fakePage();
  await visitPage(page, PAGES[0], {});
  assert.deepEqual(page.log.filter((l) => l.startsWith('click:') || l.startsWith('fill')), []);
});

test('switchTheme：只點尺寸切換的連結，不點其他東西', async () => {
  const toReui = fakePage({ theme: true });
  await switchTheme(toReui, 'reui');
  const toLinear = fakePage({ theme: false });
  await switchTheme(toLinear, 'linear');
  assert.deepEqual(toReui.log.filter((l) => l.startsWith('click:')), [`click:${UI.switchNav}>${UI.reui}`]);
  assert.deepEqual(toLinear.log.filter((l) => l.startsWith('click:')), [`click:${UI.switchNav}>${UI.linear}`]);
});

test('openSwitchPage：不帶參數開設計變數；被導向登入頁時失敗', async () => {
  const page = fakePage();
  await openSwitchPage(page);
  assert.deepEqual(page.log, ['goto:/settings/design-system/tokens']);
  await assert.rejects(openSwitchPage(fakePage({ redirectTo: '/login' })), /導向登入/);
  await assert.rejects(openSwitchPage(fakePage({ status: 500 })), /回應 500/);
});

test('switchTheme 反例：切到 ReUI 後沒有 ReUI 主題時失敗；切回 Linear 後還有 ReUI 主題時失敗', async () => {
  await assert.rejects(switchTheme(fakePage({ theme: false }), 'reui'), /ReUI/);
  await assert.rejects(switchTheme(fakePage({ theme: true }), 'linear'), /Linear/);
});

test('visitPage 反例：每一種不通過的情況都丟出說明', async () => {
  await assert.rejects(visitPage(fakePage({ status: 403 }), PAGES[0], {}), /回應 403/);
  await assert.rejects(visitPage(fakePage({ redirectTo: '/login' }), PAGES[0], {}), /導向登入/);
  await assert.rejects(visitPage(fakePage({ theme: false }), PAGES[0], {}), /ReUI 主題/);
  await assert.rejects(visitPage(fakePage({ heading: false }), PAGES[0], {}), /h1 或麵包屑/);
  await assert.rejects(visitPage(fakePage({ text: FORBIDDEN_TEXTS[0] }), PAGES[0], {}), /沒有權限/);
});

// 部署 run 50766463035：後台外框的麵包屑（被版型藏起來）排在前面，沒限定範圍的選擇器等它出現，7 頁都逾時
test('找頁面名稱只在版型的頁首裡找，不會等到後台外框藏起來的麵包屑', () => {
  for (const part of HEADING_SELECTOR.split(',')) assert.match(part.trim(), /^(\[data-slot="page-header"\]|\[data-official\] \[data-slot="page-heading"\]) /, part);
  const frame = readFileSync(join(ROOT, 'src/components/reui/templates/PageFrame.tsx'), 'utf8');
  assert.match(frame, /<header data-slot="page-header"/);
  assert.match(readFileSync(join(ROOT, 'src/components/reui/ui/breadcrumb.tsx'), 'utf8'), /data-slot="breadcrumb"/);
});

test('量到的值不符時，錯誤訊息也寫出量到的值', async () => {
  await assert.rejects(visitPage(fakePage({ measured: { ...GOOD_M, headerHeight: 44 } }), PAGES[0], { expected: EXPECTED }), /頁首高 44px.*量到：頁首 44px/);
});

test('展示站的頁面清單都在 /settings/design-system 底下，不含登入頁與 /demo/otp', () => {
  for (const p of PAGES) assert.ok(p.path.startsWith('/settings/design-system'), p.path);
  assert.equal(PAGES.length, 17);
  assert.equal(new Set(PAGES.map((p) => p.key)).size, PAGES.length);
});

// ---- 上線後量到的值：預期值從 theme-reui.css 讀 ----
const CSS = `/* 註解 --shell-header-height: 99px; */
:root:has([data-theme='reui']) {
  --text-xl: 20px;
  --text-sm: 14px;
  --shell-header-height: 56px;
  --control-height: 36px;
  --foreground: #1D1D1F;
  --type-page-size: var(--text-xl);
  --type-page-weight: 600;
  --type-body-size: var(--text-sm);
}
:root:has([data-theme='reui']) [data-density='compact'] {
  --shell-header-height: 10px;
}`;
const EXPECTED = { headerHeight: 56, titleSize: 20, titleWeight: 600, bodySize: 14, buttonHeight: 36, color: '#1d1d1f' };
const GOOD_M = { headerHeight: 56, title: { inHeader: true, size: 20, weight: 600 }, bodySize: 14, bodyColor: 'rgb(29, 29, 31)', buttons: [36, 36] };

test('readThemeTokens 與 expectedFromCss：只讀第一個區塊、略過註解、解開 var() 參照', () => {
  assert.equal(readThemeTokens(CSS)['--shell-header-height'], '56px');
  assert.deepEqual(expectedFromCss(CSS), EXPECTED);
  assert.throws(() => expectedFromCss('body {}'), /找不到/);
  assert.throws(() => expectedFromCss(CSS.replace('#1D1D1F', 'red')), /--foreground/);
});

test('預期值取自 repo 的 theme-reui.css，不另抄：頁首 56、標題 20／600、內文 14、按鈕 36、文字色 #1d1d1f', () => {
  assert.deepEqual(loadExpected(), EXPECTED);
});

test('預期值跟著 theme-reui.css 走：CSS 的值改了，預期值也改（沒有抄死的數字）', () => {
  const changed = expectedFromCss(CSS.replace('--shell-header-height: 56px', '--shell-header-height: 64px').replace('#1D1D1F', '#000000'));
  assert.equal(changed.headerHeight, 64);
  assert.equal(changed.color, '#000000');
});

test('官方外框的 9 頁（#1222、#1353、#1354、#1536、#1633）：預期值取自 theme-official.css，頁首 64、標題 24／600、內文 14、按鈕 32、文字色是官方的中性色', () => {
  const official = { headerHeight: 64, titleSize: 24, titleWeight: 600, bodySize: 14, buttonHeight: 32, color: 'oklch(0.145 0 0)' };
  assert.deepEqual(loadOfficialExpected(), official);
  assert.deepEqual(PAGES.filter((p) => p.official).map((p) => p.key), ['overview', 'compositions-shell', 'compositions-list', 'prototypes-cases', 'prototypes-case-detail', 'prototypes-case-owner-view', 'prototypes-property-new', 'prototypes-case-new', 'prototypes-signature-editor']);
  const good = { headerHeight: 64, title: { inHeader: false, size: 24, weight: 600 }, bodySize: 14, bodyColor: 'oklch(0.145 0 0)', buttons: [32] };
  assert.deepEqual(measureProblems(good, official), []);
  // 部署後的瀏覽器把同一個顏色回報成 lab()（ci-deploy run 51290939400）
  assert.deepEqual(measureProblems({ ...good, bodyColor: 'lab(2.75381 0 0)' }, official), []);
  assert.equal(measureProblems(GOOD_M, official).length, 4, '展示站其他頁的值套在官方外框的頁上，除了內文字級（14px）與標題字重（600）兩者相同，其餘每一項都要報錯');
});

test('官方外框的頁：頁首與根節點的標記和原始碼一致', () => {
  const shell = readFileSync(join(ROOT, 'src/components/reui/blocks/sidebar-07/page-shell.tsx'), 'utf8');
  assert.match(shell, /data-official=""/);
  assert.match(shell, /data-slot="shell-header"/);
  for (const file of ['blocks/sidebar-07/record-content.tsx', 'templates/DashboardListTemplate.tsx']) assert.match(readFileSync(join(ROOT, 'src/components/reui', file), 'utf8'), /data-slot="page-heading"/, file);
});

test('measureProblems：量到的值都符合時沒有問題', () => {
  assert.deepEqual(measureProblems(GOOD_M, EXPECTED), []);
  assert.deepEqual(measureProblems({ ...GOOD_M, title: null, buttons: [] }, EXPECTED), [], '麵包屑頁沒有頁面標題、沒有預設按鈕時不判失敗');
  assert.deepEqual(measureProblems({ ...GOOD_M, title: { inHeader: false, size: 24, weight: 600 } }, EXPECTED), [], '內容欄的 h1 可以比頁面標題大');
});

test('measureProblems 反例：頁首高、標題字級、標題字重、內文字級、按鈕高、文字色不符各自失敗', () => {
  const one = (patch, pattern) => {
    const problems = measureProblems({ ...GOOD_M, ...patch }, EXPECTED);
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0], pattern);
  };
  one({ headerHeight: 48 }, /頁首高 48px，應為 56px/);
  one({ headerHeight: null }, /量不到頁首/);
  one({ title: { inHeader: true, size: 24, weight: 600 } }, /頁面標題字級 24px，應為 20px/);
  one({ title: { inHeader: true, size: 20, weight: 500 } }, /標題字重 500，應為 600/);
  one({ title: { inHeader: false, size: 16, weight: 600 } }, /內容欄的 h1 字級 16px/);
  one({ bodySize: 13 }, /內文字級 13px，應為 14px/);
  one({ bodySize: null }, /量不到內文/);
  one({ buttons: [36, 32] }, /預設按鈕高 32px，應為 36px/);
  one({ bodyColor: 'rgb(0, 0, 0)' }, /文字主色 rgb\(0, 0, 0\)，應為 #1d1d1f/);
});

// #1330：瀏覽器把 oklch() 換算成 lab() 回報（oklch(0.145 0 0) 回 lab(2.75381 0 0)），是同一個顏色的不同寫法。兩邊換算成同一種表示法再比，容許很小的誤差。
test('sameColor：oklch(0.145 0 0) 與瀏覽器實際回報的 lab(2.75381 0 0) 是同一個顏色（#1330）', () => {
  assert.equal(sameColor('lab(2.75381 0 0)', 'oklch(0.145 0 0)'), true);
  assert.equal(sameColor('oklch(0.145 0 0)', 'lab(2.75381 0 0)'), true);
  assert.equal(sameColor('lab(2.75381 0 0)', 'lab(2.75381 0 0)'), true);
  assert.equal(sameColor('oklch(0.145 0 0)', 'oklch(0.145 0 0)'), true);
});

test('sameColor：其他寫法換算後相同也算相同（hex、rgb()、空白與大小寫不同）', () => {
  assert.equal(sameColor('rgb(29, 29, 31)', '#1d1d1f'), true);
  assert.equal(sameColor('RGB(29,29,31)', '#1D1D1F'), true);
  assert.equal(sameColor('oklch(1 0 0)', 'rgb(255, 255, 255)'), true);
  assert.equal(sameColor('lab(100 0 0)', '#ffffff'), true);
  assert.equal(sameColor('oklch(0.6 0.15 250)', 'oklch(60% 0.15 250deg)'), true);
});

test('sameColor 反例：兩種寫法真的不同色時不相同', () => {
  assert.equal(sameColor('lab(20 0 0)', 'oklch(0.145 0 0)'), false);
  assert.equal(sameColor('lab(2.75381 0 0)', 'oklch(0.2 0 0)'), false);
  assert.equal(sameColor('lab(2.75381 10 0)', 'oklch(0.145 0 0)'), false, '亮度相同、色相不同');
  assert.equal(sameColor('rgb(0, 0, 0)', '#1d1d1f'), false);
  assert.equal(sameColor('rgb(29, 29, 31)', 'oklch(0.145 0 0)'), false);
});

test('sameColor 反例：認不得的寫法一律失敗，不當成通過', () => {
  for (const unknown of ['', 'red', 'color(display-p3 0 0 0)', 'hsl(0 0% 10%)', 'lab(abc 0 0)', 'lab(2.75381 0)', 'oklch(0.145 0 0 0)', 'rgba(0, 0, 0, 0.5)', 'var(--foreground)', 'lab(2.75381 0 0) extra', null, undefined]) {
    assert.equal(sameColor(unknown, 'oklch(0.145 0 0)'), false, `左邊 ${String(unknown)}`);
    assert.equal(sameColor('oklch(0.145 0 0)', unknown), false, `右邊 ${String(unknown)}`);
  }
  assert.equal(sameColor('red', 'red'), false, '兩邊都認不得、字串相同也不算通過');
});

test('measureProblems：官方外框的頁，瀏覽器回報 lab(...) 時文字主色通過；真的不同色或認不得的寫法時失敗（#1330）', () => {
  const official = { headerHeight: 48, titleSize: 16, titleWeight: 500, bodySize: 14, buttonHeight: 32, color: 'oklch(0.145 0 0)' };
  const good = { headerHeight: 48, title: { inHeader: true, size: 16, weight: 500 }, bodySize: 14, bodyColor: 'lab(2.75381 0 0)', buttons: [32] };
  assert.deepEqual(measureProblems(good, official), []);
  const different = measureProblems({ ...good, bodyColor: 'lab(50 0 0)' }, official);
  assert.equal(different.length, 1);
  assert.match(different[0], /文字主色 lab\(50 0 0\)，應為 oklch\(0\.145 0 0\)/);
  const unknown = measureProblems({ ...good, bodyColor: 'color(display-p3 0.1 0.1 0.1)' }, official);
  assert.equal(unknown.length, 1);
  assert.match(unknown[0], /文字主色.*認不得/);
});

test('measureDetail：只有數字與色值，不含網址與帳密', () => {
  const detail = measureDetail(GOOD_M);
  assert.match(detail, /頁首 56px.*標題 20px／600.*內文 14px.*按鈕 36px（2 個）.*rgb\(29, 29, 31\)/);
  assert.doesNotMatch(detail, /https?:|\?|@|password/i);
});

test('visitPage：通過時回傳量測值當說明；量到不符的值時失敗（頁面其他條件都通過）', async () => {
  const ok = await visitPage(fakePage({ measured: GOOD_M }), PAGES[0], { expected: EXPECTED });
  assert.match(ok.detail, /頁首 56px/);
  await assert.rejects(visitPage(fakePage({ measured: { ...GOOD_M, headerHeight: 48 } }), PAGES[0], { expected: EXPECTED }), /頁首高 48px/);
});

test('visitPage：被導向登入頁時不量測', async () => {
  const page = fakePage({ redirectTo: '/login', measured: GOOD_M });
  let evaluated = false;
  page.evaluate = async () => { evaluated = true; return GOOD_M; };
  await assert.rejects(visitPage(page, PAGES[0], { expected: EXPECTED }));
  assert.equal(evaluated, false);
});

test('不存截圖、不上傳成品：驗收腳本與 workflow 沒有截圖與上傳', () => {
  for (const file of ['scripts/ci/demo-acceptance-design-system.mjs', 'scripts/ci/demo-acceptance.mjs']) {
    assert.doesNotMatch(readFileSync(join(ROOT, file), 'utf8'), /screenshot|DEMO_SCREENSHOT_DIR|deviceScaleFactor/i, file);
  }
  const yml = readFileSync(join(ROOT, '.github/workflows/demo-acceptance.yml'), 'utf8');
  assert.doesNotMatch(yml, /upload-artifact|DEMO_SCREENSHOT_DIR/);
});

// ---- 畫面字串必須出現在應用程式的原始檔 ----
function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.|\.pg\.test\./.test(name)) out.push(path);
  }
  return out;
}
const SOURCE = sourceFiles(join(ROOT, 'src')).map((p) => readFileSync(p, 'utf8')).join('\n');

for (const [name, text] of Object.entries(UI)) {
  test(`畫面字串：UI.${name}「${text}」出現在應用程式的原始檔`, () => {
    assert.ok(SOURCE.includes(text), `src 裡找不到「${text}」，畫面可能改字了：同步改 scripts/ci/demo-acceptance-design-system.mjs 的 UI.${name}`);
  });
}

test('畫面字串：切換鈕的字在 ThemeSwitch.tsx（不只是別處剛好有同樣的字）', () => {
  const source = readFileSync(join(ROOT, 'src/components/reui/templates/ThemeSwitch.tsx'), 'utf8');
  assert.ok(source.includes(`label: '${UI.reui}'`) && source.includes(`label: '${UI.linear}'`));
  assert.ok(source.includes(`aria-label="${UI.switchNav}"`));
});

test('切換記在 cookie：名稱與 ThemeSwitch、ds-theme 的常數一致，換頁不帶網址參數也延續', () => {
  const theme = readFileSync(join(ROOT, 'src/components/reui/templates/theme.ts'), 'utf8');
  assert.ok(theme.includes(`DS_THEME_COOKIE = '${COOKIE_NAME}'`));
  const resolver = readFileSync(join(ROOT, 'src/lib/design-system/ds-theme.ts'), 'utf8');
  assert.ok(resolver.includes('cookie'), '沒有網址參數時讀 cookie');
});

test('沒有權限的提示文字：對得上展示站的 FORBIDDEN_NOTICE', () => {
  const view = readFileSync(join(ROOT, 'src/lib/design-system/view.ts'), 'utf8');
  const labels = readFileSync(join(ROOT, 'src/lib/nav/labels.ts'), 'utf8');
  assert.ok(view.includes('FORBIDDEN_NOTICE = `只有平台營運者身分能開啟${NAV_LABEL.designSystem}。'));
  assert.ok(labels.includes("designSystem: '設計系統'"));
  assert.ok(FORBIDDEN_TEXTS.includes('只有平台營運者身分能開啟設計系統'));
  // 其他提示文字（API 的 401）也在原始檔裡
  for (const text of FORBIDDEN_TEXTS) assert.ok(SOURCE.includes(text.replace('設計系統', '')), text);
});

test('展示站的頁面對得到 src/app 的路由；元件頁的代號在元件目錄裡，案件詳情與新增案件對話框的原型對到 cases/[id]', () => {
  const catalog = readFileSync(join(ROOT, 'src/lib/design-system/catalog.ts'), 'utf8');
  for (const p of PAGES) {
    const route = new URL(p.path, 'https://x').pathname.replace(/^\/settings\/design-system\/components\/([^/]+)$/, (_m, id) => {
      assert.ok(catalog.includes(`ui('${id}'`), `元件目錄沒有 ${id}`);
      return '/settings/design-system/components/[id]';
    }).replace(/^\/settings\/design-system\/prototypes\/cases\/[^/]+$/, '/settings/design-system/prototypes/cases/[id]');
    assert.ok(existsSync(join(ROOT, 'src/app', route.replace(/^\//, ''), 'page.tsx')), `${p.path} 在 src/app 找不到 page.tsx`);
  }
});

test('驗收帳號是平台營運者 admin@example.com', () => {
  assert.equal(OPERATOR_EMAIL, 'admin@example.com');
});

// ---- 主腳本的接線 ----
test('demo-acceptance.mjs：展示站的項目排在點點簽沙盒之前，原有項目的順序不變', () => {
  const main = readFileSync(join(ROOT, 'scripts/ci/demo-acceptance.mjs'), 'utf8');
  const at = (needle) => main.indexOf(needle);
  assert.ok(at('const DS_LOGIN') > at("await check('下載已簽 PDF'"));
  assert.ok(at('const DS_LOGIN') < at('const SANDBOX_CHECK'));
  const original = ["await check(FIRST_LAYER", "await check('a.admin 案件列表'", "await check('haoju.admin 刊登區'", "await check('lin 物件列表'", "await check('下載已簽 PDF'", 'const SANDBOX_CHECK', 'const LINK_CHECK', "'點點簽沙盒：簽完到合約生效'", 'const MOVE_IN_CHECK', "await check('前台租屋頁的地圖載入完成'"];
  const positions = original.map(at);
  assert.ok(positions.every((p) => p > 0), '原有項目都還在');
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, '原有項目的順序不變');
});

// 部署 run 51440125495（#1222）：官方外框的頁沒有頁首的尺寸切換，最後一頁停在官方外框的頁時，「切回 Linear 尺寸」找不到連結而逾時。
// 假頁面照每頁有沒有切換導覽來回應：official 的頁沒有導覽，找不到時和真的瀏覽器一樣逾時。
function navAwarePage(start = 'reui') {
  let path = '/';
  let theme = start;
  const hasNav = () => !PAGES.some((p) => p.official && p.path.split('?')[0] === path);
  return {
    goto: async (to) => { path = to.split('?')[0]; return { ok: () => true, status: () => 200 }; },
    url: () => `https://demo.example${path}${theme === 'linear' ? '?theme=linear' : ''}`,
    locator: (selector) => ({
      count: async () => (selector.includes('data-theme') ? (theme === 'reui' ? 1 : 0) : 1),
      first: () => ({ waitFor: async () => {} }),
    }),
    getByRole: () => ({ getByRole: () => ({ click: async () => { if (!hasNav()) throw new Error('locator.click: Timeout 15000ms exceeded.'); theme = 'linear'; } }) }),
    context: () => ({ cookies: async () => [{ name: COOKIE_NAME, value: theme }] }),
    waitForFunction: async () => { if (!hasNav()) throw new Error('page.waitForFunction: Timeout 20000ms exceeded.'); },
    waitForURL: async () => {},
  };
}

test('切回 Linear 尺寸：逐頁開完之後（最後一頁是官方外框的頁）也切得回來', async () => {
  const page = navAwarePage();
  for (const spec of PAGES) await page.goto(spec.path);
  assert.equal(PAGES.at(-1).official, true, '這個情境的前提：清單最後一頁是官方外框的頁');
  await assert.rejects(switchTheme(page, 'linear'), /Timeout/, '直接在官方外框的頁上切，找不到連結（根因）');
  await switchBackToLinear(page);
  assert.equal(await page.locator('[data-theme="reui"]').count(), 0);
});

test('切回 Linear 尺寸：回到設計變數後先確認有 ReUI 主題才按；沒有時失敗，不按（#1364）', async () => {
  const page = navAwarePage('linear');
  let clicked = false;
  const getByRole = page.getByRole;
  page.getByRole = (...args) => ({ getByRole: (...inner) => ({ click: async () => { clicked = true; return getByRole(...args).getByRole(...inner).click(); } }) });
  await assert.rejects(switchBackToLinear(page), /回到設計變數後沒有 ReUI 主題/);
  assert.equal(clicked, false);
});

test('measureProblems：官方外框的頁的標題在內容區的 page-heading，字級必須和樣式檔的值相等（#1364）', () => {
  const official = loadOfficialExpected();
  const good = { headerHeight: 64, title: { inHeader: false, inHeading: true, size: 24, weight: 600 }, bodySize: 14, bodyColor: 'oklch(0.145 0 0)', buttons: [32] };
  assert.deepEqual(measureProblems(good, official), []);
  // 故意寫錯：比樣式檔大也不行（舊的判斷只要求不得小於）
  assert.match(measureProblems({ ...good, title: { ...good.title, size: 30 } }, official).join('；'), /頁面標題字級 30px，應為 24px/);
  assert.match(measureProblems({ ...good, title: { ...good.title, size: 20 } }, official).join('；'), /頁面標題字級 20px，應為 24px/);
});

// #1354：部署後驗收（run 51522092073）在登錄物件頁量到 16px。那一頁是表單，沒有卡片也沒有分頁內容，內文退到工作區容器（瀏覽器根字級 16px），不是使用者讀的字。
// 用假的 document 驗證 measureInBrowser 挑哪個元素當內文：它在瀏覽器裡執行，單元測試只能餵假的 DOM。
function fakeDom(found) {
  const element = (name, fontSize, color = 'rgb(10, 10, 10)') => ({ name, fontSize, color, dataset: {}, offsetHeight: 32, getBoundingClientRect: () => ({ width: 100, height: 20 }), closest: () => null, contains: () => false });
  const els = Object.fromEntries(Object.entries(found).map(([k, [size, color]]) => [k, element(k, size, color)]));
  const bySelector = (selector) => {
    if (selector === '[data-slot="card-content"]') return els.card ? [els.card] : [];
    if (selector === '[data-official] form [data-slot="field-label"]') return els.label ? [els.label] : [];
    if (selector === '[data-official] [data-slot="tabs-content"]') return els.tabs ? [els.tabs] : [];
    if (selector === '[data-official] [data-slot="detail-body"]') return els.detail ? [els.detail] : [];
    if (selector === '[data-scroll-region="workspace"]') return els.workspace ? [els.workspace] : [];
    return [];
  };
  globalThis.document = { querySelector: (s) => bySelector(s)[0] ?? null, querySelectorAll: bySelector };
  globalThis.getComputedStyle = (el) => ({ fontSize: `${el.fontSize}px`, color: el.color, fontWeight: '600', visibility: 'visible', display: 'block' });
  return els;
}
const withFakeDom = (found, run) => {
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  try {
    fakeDom(found);
    return run();
  } finally {
    globalThis.document = saved.document;
    globalThis.getComputedStyle = saved.getComputedStyle;
  }
};

test('measureInBrowser（#1354）：表單頁沒有卡片也沒有分頁內容時，內文量欄位標籤，不退到工作區容器的 16px', () => {
  const m = withFakeDom({ label: [14, 'rgb(1, 2, 3)'], workspace: [16, 'rgb(9, 9, 9)'] }, measureInBrowser);
  assert.equal(m.bodySize, 14);
  assert.equal(m.bodyColor, 'rgb(1, 2, 3)', '文字色量同一個元素');
  // 反例：沒有欄位標籤時仍是舊的行為（工作區），證明上面的 14 來自欄位標籤
  assert.equal(withFakeDom({ workspace: [16, 'rgb(9, 9, 9)'] }, measureInBrowser).bodySize, 16);
});

test('measureInBrowser（#1354）：卡片內容優先於欄位標籤，欄位標籤優先於分頁內容與工作區', () => {
  assert.equal(withFakeDom({ card: [14, 'rgb(1, 1, 1)'], label: [13, 'rgb(2, 2, 2)'], tabs: [15, 'rgb(3, 3, 3)'], workspace: [16, 'rgb(4, 4, 4)'] }, measureInBrowser).bodySize, 14);
  assert.equal(withFakeDom({ label: [13, 'rgb(2, 2, 2)'], tabs: [15, 'rgb(3, 3, 3)'], workspace: [16, 'rgb(4, 4, 4)'] }, measureInBrowser).bodySize, 13);
  assert.equal(withFakeDom({ tabs: [15, 'rgb(3, 3, 3)'], workspace: [16, 'rgb(4, 4, 4)'] }, measureInBrowser).bodySize, 15);
});

test('measureInBrowser（#1354）：選到欄位標籤的選擇器對得上畫面原始碼（官方外框的根節點、form、field-label）', () => {
  const source = readFileSync(join(ROOT, 'src/components/reui/templates/DashboardFormTemplate.tsx'), 'utf8');
  assert.match(source, /<form /);
  assert.match(readFileSync(join(ROOT, 'src/components/reui/official/ui/field.tsx'), 'utf8'), /data-slot="field-label"/);
  assert.match(readFileSync(join(ROOT, 'src/components/reui/templates/FormFields.tsx'), 'utf8'), /<FieldLabel /);
  assert.match(readFileSync(join(ROOT, 'src/components/reui/blocks/sidebar-07/page-shell.tsx'), 'utf8'), /data-official=""/);
});

// ---- 合併前的量測（#1387）：e2e/flows/design-system-acceptance-measure.e2e.ts 對驗收清單的每一頁跑同一支量測 ----
const E2E_MEASURE = readFileSync(join(ROOT, 'e2e/flows/design-system-acceptance-measure.e2e.ts'), 'utf8');
const ACCEPTANCE = readFileSync(join(ROOT, 'scripts/ci/demo-acceptance-design-system.mjs'), 'utf8');

/** E2E 檔從驗收腳本取出的名稱（`const { A, B } = acceptance;` 的解構）。 */
const namesTakenFromAcceptance = () => [...E2E_MEASURE.matchAll(/const \{([^}]+)\} = acceptance;/g)].flatMap((m) => m[1].split(',').map((n) => n.trim().split(':')[0].trim()).filter(Boolean));

test('合併前的量測（#1387）：型別取自驗收腳本本身，不手寫（匯出改名或改形狀時，型別檢查失敗）', () => {
  assert.doesNotMatch(E2E_MEASURE, /\btype\s+(Acceptance|PageSpec)\s*=\s*\{/, '手寫的型別不會跟著驗收腳本的匯出變動');
  assert.match(E2E_MEASURE, /typeof import\('\.\.\/\.\.\/scripts\/ci\/demo-acceptance-design-system\.mjs'\)/, '型別必須取自驗收腳本的實際匯出');
});

test('合併前的量測（#1387）：E2E 用到的名稱都是驗收腳本實際匯出的（匯出改名時這個測試也失敗）', async () => {
  const exported = await import('./demo-acceptance-design-system.mjs');
  const names = namesTakenFromAcceptance();
  assert.ok(names.length >= 6, `E2E 檔應從驗收腳本取出清單、兩份預期值、開設計變數、切換與逐頁量測，目前只有 ${names.join('、')}`);
  for (const name of names) assert.ok(name in exported, `E2E 檔用到的「${name}」不在驗收腳本的匯出裡`);
});

test('合併前的量測（#1387）：涵蓋清單的每一頁，各用它的預期值，並跑最後一步「切回 Linear 尺寸」', () => {
  const names = namesTakenFromAcceptance();
  for (const name of ['PAGES', 'loadExpected', 'loadOfficialExpected', 'visitPage', 'switchBackToLinear', 'openSwitchPage', 'switchTheme']) assert.ok(names.includes(name), `E2E 檔沒有取用 ${name}`);
  assert.doesNotMatch(E2E_MEASURE, /PAGES\.filter\(/, '清單不得篩掉任何一頁');
  assert.match(E2E_MEASURE, /spec\.official \|\| spec\.standalone\s*\?\s*officialExpected\s*:\s*expected/, '官方外框的頁與其餘的頁，各用自己的預期值（和 demo-acceptance.mjs 相同）');
  assert.match(E2E_MEASURE, /await switchBackToLinear\(/, '同一個測試要跑完最後一步');
  const demo = readFileSync(join(ROOT, 'scripts/ci/demo-acceptance.mjs'), 'utf8');
  assert.match(demo, /spec\.official \|\| spec\.standalone \? DS_OFFICIAL_EXPECTED : DS_EXPECTED/, '部署後驗收選預期值的寫法改了，E2E 檔要跟著改');
});

/** 元件檔裡 `function 名稱(` 到下一個頂層 `}` 的內容。用內容找，不用行號：元件檔多一行或少一行，結果不變。 */
function componentSource(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) return null;
  const end = src.indexOf('\n}\n', start);
  return src.slice(start, end < 0 ? undefined : end + 2);
}
const TEXT_SIZE = /\btext-(xs|sm|base|lg|xl|[2-9]xl|\[[^\]]+\])\b/;
/** 欄位標籤的字級從哪裡來：FieldLabel 包住 Label、自己不設字級，字級是 Label 設的。回傳 Label 設的字級類別；不是這個結構時回傳 null。 */
function fieldLabelSize(labelSrc, fieldSrc) {
  const fieldLabel = componentSource(fieldSrc, 'FieldLabel');
  const label = componentSource(labelSrc, 'Label');
  if (!fieldLabel || !label) return null;
  if (!/<Label\b/.test(fieldLabel) || !fieldLabel.includes('data-slot="field-label"') || TEXT_SIZE.test(fieldLabel)) return null;
  return TEXT_SIZE.exec(label)?.[0] ?? null;
}
const LABEL_TSX = 'src/components/reui/official/ui/label.tsx';
const FIELD_TSX = 'src/components/reui/official/ui/field.tsx';

test('量測腳本的說明（#1387）：欄位標籤是 14px 的出處，指到實際設定字級的元件（用內容比對，不寫行號）', () => {
  const m = /標籤是 (text-\w+)（(src\/[\w./-]+\.tsx) 的 (\w+)，FieldLabel 包住 \3）/.exec(ACCEPTANCE);
  assert.ok(m, '說明要寫出「標籤是 text-…（檔案 的 元件，FieldLabel 包住 元件）」');
  assert.deepEqual([m[2], m[3]], [LABEL_TSX, 'Label'], 'FieldLabel 包住 Label，字級在 Label 的檔，不在 field.tsx');
  assert.doesNotMatch(ACCEPTANCE, /label\.tsx 第 \d+ 行/, '說明不寫行號：元件檔多一行就錯');
  assert.equal(fieldLabelSize(readFileSync(join(ROOT, LABEL_TSX), 'utf8'), readFileSync(join(ROOT, FIELD_TSX), 'utf8')), m[1], '說明寫的字級和 Label 實際設的不同，或 FieldLabel 自己設了字級');
});

test('欄位標籤字級的比對（#1387）：元件檔多一行或少一行時結果不變；FieldLabel 自己設字級時判不符', () => {
  const label = readFileSync(join(ROOT, LABEL_TSX), 'utf8');
  const field = readFileSync(join(ROOT, FIELD_TSX), 'utf8');
  assert.equal(fieldLabelSize(label, field), 'text-sm');
  assert.equal(fieldLabelSize(`// 多一行\n${label}`, `// 多一行\n\n${field}`), 'text-sm');
  assert.equal(fieldLabelSize(label.replace('\n', ''), field.replace(/\n\n/, '\n')), 'text-sm');
  assert.equal(fieldLabelSize(label, field.replace('"group/field-label ', '"group/field-label text-base ')), null);
});

// 本機 E2E（#1387）第一次跑：開發伺服器剛編譯完，頁首的切換連結還沒 hydrate 就被點下去，只照 href 換了網址、cookie 沒寫，
// 之後逐頁開（網址不帶 theme）全部量到 Linear 的值。做法：點之前先等切換連結可以互動（頁面上查得到 React 已掛上 onClick），只點一次；
// 點完 cookie 不是要的值就失敗，不重試。這支腳本也是部署後驗收，重試會讓「點一次沒有切成功」的情況通過（審查留言 8027658747）。
test('switchTheme（#1387）：先等切換連結可以互動再點；點一次後 cookie 是要的值時通過，而且只點一次', async () => {
  const page = fakePage();
  await switchTheme(page, 'reui');
  assert.deepEqual(page.log.filter((l) => l.startsWith('click:') || l.startsWith('waitForFunction:')), [`waitForFunction:${UI.switchNav}>${UI.reui}`, `click:${UI.switchNav}>${UI.reui}`]);
  assert.deepEqual(await page.context().cookies(), [{ name: COOKIE_NAME, value: 'reui' }]);
});

test('switchTheme 反例（#1387）：點一次後 cookie 不是要的值時失敗，訊息寫出按了哪個連結與 cookie 的值，不再點第二次', async () => {
  const unwritten = fakePage({ unhydratedClicks: 1 });
  await assert.rejects(switchTheme(unwritten, 'reui'), (error) => error.message.includes(`「${UI.reui}」`) && error.message.includes(`cookie ${COOKIE_NAME} 是「（沒有）」`));
  assert.equal(unwritten.log.filter((l) => l.startsWith('click:')).length, 1);
  const wrong = fakePage({ unhydratedClicks: 1, initialCookie: 'reui' });
  await assert.rejects(switchTheme(wrong, 'linear'), (error) => error.message.includes(`「${UI.linear}」`) && error.message.includes(`cookie ${COOKIE_NAME} 是「reui」`));
  assert.equal(wrong.log.filter((l) => l.startsWith('click:')).length, 1);
});

test('switchLinkInteractive（#1387）：切換連結有 React 掛上的 onClick 才算可以互動；只有 href 的連結（還沒 hydrate）不算', () => {
  const anchor = (text, props) => ({ textContent: text, ...(props ? { __reactProps$abc123: props } : {}) });
  const withDocument = (links, fn) => {
    const saved = globalThis.document;
    globalThis.document = { querySelectorAll: (selector) => (selector === `nav[aria-label="${UI.switchNav}"] a` ? links : []) };
    try { return fn(); } finally { globalThis.document = saved; }
  };
  const arg = { nav: UI.switchNav, label: UI.reui };
  assert.equal(withDocument([anchor(UI.reui)], () => switchLinkInteractive(arg)), false, '還沒 hydrate：沒有 React 的 props');
  assert.equal(withDocument([anchor(UI.reui, { href: '?theme=reui' })], () => switchLinkInteractive(arg)), false, '有 props 但沒有 onClick');
  assert.equal(withDocument([anchor(UI.linear, { onClick: () => {} })], () => switchLinkInteractive(arg)), false, '別的連結可以互動不算');
  assert.equal(withDocument([anchor(UI.reui, { onClick: () => {} })], () => switchLinkInteractive(arg)), true);
});

// #1379：屋主看包租案件的原型只有一個頁籤，詳情版型不畫頁籤列，所以沒有分頁內容（tabs-content），內文退到工作區的 16px（PR 1430 的 CI run 51566392477）。
// 詳情版型的分區容器（detail-body）在分頁內容之後、工作區之前。
test('measureInBrowser（#1379）：詳情頁沒有分頁內容時，內文量分區容器，不退到工作區容器的 16px', () => {
  assert.equal(withFakeDom({ detail: [14, 'rgb(5, 5, 5)'], workspace: [16, 'rgb(4, 4, 4)'] }, measureInBrowser).bodySize, 14);
  assert.equal(withFakeDom({ tabs: [15, 'rgb(3, 3, 3)'], detail: [14, 'rgb(5, 5, 5)'], workspace: [16, 'rgb(4, 4, 4)'] }, measureInBrowser).bodySize, 15, '有分頁內容時仍量分頁內容');
});

// ---- 沒有後台外框的整頁（#1537）：紙本簽署確認頁 ----
test('紙本簽署確認頁登記成 standalone：不是官方外框，不量頁首；清單最後一頁仍是官方外框的頁', () => {
  const spec = PAGES.find((p) => p.key === 'prototypes-paper-confirm');
  assert.equal(spec?.path, '/settings/design-system/prototypes/paper-confirm');
  assert.equal(spec?.standalone, true);
  assert.equal(spec?.official, undefined);
  assert.equal(PAGES.at(-1).official, true);
  assert.match(STANDALONE_HEADING, /prototype-standalone/);
  assert.match(readFileSync(join(ROOT, 'src/components/reui/templates/PrototypeTemplate.tsx'), 'utf8'), /data-slot="prototype-standalone"/);
});

test('standaloneProblems：標示、後台外框、橫向捲動、h1 數量、點擊目標、內文字級與文字色，每一項不符都報', () => {
  const official = { headerHeight: 64, titleSize: 24, titleWeight: 600, bodySize: 14, buttonHeight: 32, color: 'oklch(0.145 0 0)' };
  const good = { bodySize: 14, bodyColor: 'oklch(0.145 0 0)', banner: true, backoffice: false, overflow: false, h1: 1, targets: [{ name: '這是我簽的契約', height: 44 }, { name: '勾選', height: 48 }] };
  assert.deepEqual(standaloneProblems(good, official), []);
  assert.match(standaloneProblems({ ...good, banner: false }, official).join(), /原型，假資料/);
  assert.match(standaloneProblems({ ...good, backoffice: true }, official).join(), /側欄或頁首/);
  assert.match(standaloneProblems({ ...good, overflow: true }, official).join(), /橫向捲動/);
  assert.match(standaloneProblems({ ...good, h1: 0 }, official).join(), /h1 有 0 個/);
  assert.match(standaloneProblems({ ...good, targets: [{ name: '小按鈕', height: 43 }] }, official).join(), /「小按鈕」高 43px/);
  assert.match(standaloneProblems({ ...good, bodySize: 16 }, official).join(), /內文字級 16px，應為 14px/);
  assert.match(standaloneProblems({ ...good, bodySize: null }, official).join(), /量不到內文/);
  assert.match(standaloneProblems({ ...good, bodyColor: 'lab(50 0 0)' }, official).join(), /文字主色/);
});

test('沒有後台外框的整頁必須帶預期值才能量；驗收與合併前量測都對它用官方外框的預期值', async () => {
  const spec = PAGES.find((p) => p.standalone);
  await assert.rejects(visitPage(fakePage(), spec, {}), /預期值/);
  assert.match(readFileSync(join(ROOT, 'scripts/ci/demo-acceptance.mjs'), 'utf8'), /spec\.official \|\| spec\.standalone \? DS_OFFICIAL_EXPECTED/);
  assert.match(readFileSync(join(ROOT, 'e2e/flows/design-system-acceptance-measure.e2e.ts'), 'utf8'), /spec\.official \|\| spec\.standalone \? officialExpected/);
});
