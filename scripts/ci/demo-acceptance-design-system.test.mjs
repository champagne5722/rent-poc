// 部署後驗收的設計系統展示站（#1132）：判定規則、流程（只切換尺寸、不寫入、不存截圖），以及「驗收腳本的字串對得上畫面的字串」。
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { COOKIE_NAME, FORBIDDEN_TEXTS, HEADING_SELECTOR, OPERATOR_EMAIL, PAGES, UI, expectedFromCss, loadExpected,
  loadOfficialExpected, measureDetail, measureProblems, openOverview, pageProblems, readThemeTokens, sameColor, switchTheme, toOklab, visitPage } from './demo-acceptance-design-system.mjs';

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
function fakePage({ theme = true, heading = true, text = '設計系統', status = 200, redirectTo = null, measured = null } = {}) {
  const log = [];
  let current = '/';
  const locator = (selector) => ({
    count: async () => (selector.includes('data-theme') ? (theme ? 1 : 0) : heading ? 1 : 0),
    first: () => ({ waitFor: async () => { if (selector.includes('data-theme') ? !theme : !heading) throw new Error('timeout'); } }),
    innerText: async () => text,
  });
  const link = (name) => ({ click: async () => void log.push(`click:${name}`) });
  return {
    log,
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

test('openOverview：不帶參數開總覽；被導向登入頁時失敗', async () => {
  const page = fakePage();
  await openOverview(page);
  assert.deepEqual(page.log, ['goto:/settings/design-system']);
  await assert.rejects(openOverview(fakePage({ redirectTo: '/login' })), /導向登入/);
  await assert.rejects(openOverview(fakePage({ status: 500 })), /回應 500/);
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
  assert.equal(PAGES.length, 10);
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

test('官方外框的 2 頁（#1222）：預期值取自 theme-official.css，頁首 64、標題 24／600、內文 14、按鈕 32、文字色是官方的中性色', () => {
  const official = { headerHeight: 64, titleSize: 24, titleWeight: 600, bodySize: 14, buttonHeight: 32, color: 'oklch(0.145 0 0)' };
  assert.deepEqual(loadOfficialExpected(), official);
  assert.deepEqual(PAGES.filter((p) => p.official).map((p) => p.key), ['compositions-shell', 'compositions-list']);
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

test('sameColor：同一個顏色的不同寫法算相同，差一點點的顏色算不同', () => {
  // 每一組都是同一個顏色：官方設定的文字色與次要文字色（瀏覽器回報的 lab 值）、展示站的文字色、有彩度的紅色
  for (const [a, b] of [
    ['oklch(0.145 0 0)', 'lab(2.75381 0 0)'],
    ['oklch(0.145 0 0)', 'rgb(10, 10, 10)'],
    ['oklch(0.556 0 0)', 'lab(48.496 0 0)'],
    ['#1d1d1f', 'rgb(29, 29, 31)'],
    ['oklch(0.627955 0.257683 29.2339)', '#ff0000'],
    ['lab(54.29 80.8 69.89)', '#ff0000'],
    ['oklab(0.145 0 0)', 'oklch(0.145 0 0)'],
  ]) assert.ok(sameColor(a, b) && sameColor(b, a), `${a} 與 ${b} 應相同`);
  for (const [a, b] of [
    ['oklch(0.145 0 0)', '#1d1d1f'],
    ['oklch(0.145 0 0)', 'lab(4 0 0)'],
    ['oklch(0.145 0 0)', 'rgb(0, 0, 0)'],
    ['oklch(0.53 0 0)', 'oklch(0.556 0 0)'],
    ['oklch(0.5 0.1 20)', 'oklch(0.5 0.1 40)'],
  ]) assert.ok(!sameColor(a, b), `${a} 與 ${b} 應不同`);
  // 認不得或半透明的寫法不得當成相同
  for (const bad of ['', 'red', 'rgba(10, 10, 10, 0.5)', 'color(srgb 0 0 0)']) {
    assert.equal(toOklab(bad), null, bad);
    assert.equal(sameColor(bad, bad), false, bad);
  }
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

test('展示站的頁面對得到 src/app 的路由；元件頁的代號在元件目錄裡', () => {
  const catalog = readFileSync(join(ROOT, 'src/lib/design-system/catalog.ts'), 'utf8');
  for (const p of PAGES) {
    const route = new URL(p.path, 'https://x').pathname.replace(/^\/settings\/design-system\/components\/([^/]+)$/, (_m, id) => {
      assert.ok(catalog.includes(`ui('${id}'`), `元件目錄沒有 ${id}`);
      return '/settings/design-system/components/[id]';
    });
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
