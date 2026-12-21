// 部署後驗收的設計系統展示站（#1132）：判定規則、流程（只切換尺寸、不寫入）、整頁截圖，以及「驗收腳本的字串對得上畫面的字串」。
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { COOKIE_NAME, FORBIDDEN_TEXTS, OPERATOR_EMAIL, PAGES, UI, fullPageShot, openOverview, pageProblems, shotPath, switchTheme, visitPage } from './demo-acceptance-design-system.mjs';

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
function fakePage({ theme = true, heading = true, text = '設計系統', status = 200, redirectTo = null, viewport = { width: 1440, height: 900 }, scrollHeight = 2400 } = {}) {
  const log = [];
  let current = '/';
  let vp = { ...viewport };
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
    evaluate: async () => scrollHeight,
    viewportSize: () => vp,
    setViewportSize: async (size) => { vp = size; log.push(`viewport:${size.height}`); },
    screenshot: async ({ path, fullPage }) => { log.push(`shot:${path}:${fullPage}`); },
    setDefaultTimeout: () => {},
  };
}

// ---- 只看展示站：除了切換尺寸，不按任何會寫入的動作 ----
test('visitPage：只開頁面與截圖，不點任何東西、不填表', async () => {
  const page = fakePage();
  await visitPage(page, PAGES[0], { shotDir: '/shots' });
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

// ---- 截圖 ----
test('shotPath：檔名是 demo-design-system-<頁>.png；沒設資料夾不截', () => {
  assert.equal(shotPath('/shots', PAGES[1]), '/shots/demo-design-system-tokens.png');
  assert.equal(shotPath('', PAGES[1]), null);
  assert.equal(shotPath(undefined, PAGES[1]), null);
});

test('visitPage：有資料夾時整頁截圖，沒有時不截', async () => {
  const withDir = fakePage();
  await visitPage(withDir, PAGES[2], { shotDir: '/shots' });
  assert.ok(withDir.log.includes('shot:/shots/demo-design-system-components-button.png:true'));
  const without = fakePage();
  await visitPage(without, PAGES[2], {});
  assert.deepEqual(without.log.filter((l) => l.startsWith('shot:')), []);
});

test('visitPage 反例：被導向登入頁或 /demo/otp 時不截圖', async () => {
  for (const redirectTo of ['/login', '/demo/otp']) {
    const page = fakePage({ redirectTo });
    await assert.rejects(visitPage(page, PAGES[0], { shotDir: '/shots' }));
    assert.deepEqual(page.log.filter((l) => l.startsWith('shot:')), [], redirectTo);
  }
});

test('展示站的頁面清單都在 /settings/design-system 底下，不含登入頁與 /demo/otp', () => {
  for (const p of PAGES) assert.ok(p.path.startsWith('/settings/design-system'), p.path);
  assert.equal(PAGES.length, 8);
  assert.equal(new Set(PAGES.map((p) => p.key)).size, PAGES.length);
});

test('fullPageShot：視窗拉到內容那麼高再拍，拍完還原；截圖失敗也還原', async () => {
  const page = fakePage({ scrollHeight: 2400 });
  await fullPageShot(page, '/shots/a.png');
  assert.deepEqual(page.log, ['viewport:2400', 'shot:/shots/a.png:true', 'viewport:900']);
  const failing = fakePage({ scrollHeight: 99999 });
  failing.screenshot = async () => { throw new Error('boom'); };
  await assert.rejects(fullPageShot(failing, '/shots/b.png'), /boom/);
  assert.equal(failing.viewportSize().height, 900);
  assert.ok(failing.log.includes('viewport:16000'), '高度上限 16000');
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

// ---- workflow 與主腳本的接線 ----
test('demo-acceptance.yml：設定 DEMO_SCREENSHOT_DIR，用 upload-artifact@v7 上傳、if always、保留 7 天、沒有檔案時 warn', () => {
  const yml = readFileSync(join(ROOT, '.github/workflows/demo-acceptance.yml'), 'utf8');
  assert.match(yml, /DEMO_SCREENSHOT_DIR:/);
  assert.match(yml, /uses: actions\/upload-artifact@v7/);
  assert.match(yml, /name: demo-design-system-screenshots/);
  assert.match(yml, /if: always\(\)/);
  assert.match(yml, /retention-days: 7/);
  assert.match(yml, /if-no-files-found: warn/);
});

test('workflows-secret 的上傳規則有反例：上傳別的路徑或碰密碼的步驟，規則會抓到', () => {
  const rule = (step) => /path:[^\n]*demo-design-system-screenshots\/\*\.png\s*$/m.test(step) && !/password|secret/i.test(step);
  assert.equal(rule('uses: actions/upload-artifact@v7\n  path: ${{ runner.temp }}/demo-design-system-screenshots/*.png\n'), true);
  assert.equal(rule('uses: actions/upload-artifact@v7\n  path: ${{ runner.temp }}/x.env\n'), false);
  assert.equal(rule('uses: actions/upload-artifact@v7\n  path: ${{ runner.temp }}/demo-design-system-screenshots/*.png\n  with: ${{ steps.verify-secret.outputs.password }}'), false);
});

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
