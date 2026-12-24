#!/usr/bin/env node
// 換官方外觀的指令（#1372、ADR-0119）：給一組 shadcn/ui 官方設定代碼，用官方元件做的頁整批換成那組外觀。
// 用法：npm run ui:preset -- <官方設定代碼>     例如 npm run ui:preset -- b27GcrRo
//
// 做法：官方工具（shadcn apply、shadcn add）只在系統暫存目錄的小專案執行，不在這個 repo 執行，
// 所以共用的工具檔、根目錄的套件與鎖定檔都不會被改，專用目錄也不會留下 node_modules/ 與 package-lock.json。
// 全部檢查通過後才寫回 repo；任何一步失敗都不改任何檔，並寫出原因。
// 寫回的檔：專用目錄的元件與 hooks、components.json 的樣式欄位、官方樣式檔與設定紀錄（fixtures/）、字型檔、
// 元件雜湊（fixtures/hashes.json）、主題檔 theme-official.css 裡由指令產生的區段。
// 只能從 CI 取得的東西（畫面尺寸的量測值、官方原樣的截圖、截圖基準）印出接下來的步驟。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePreset, isValidPreset } from 'shadcn/preset';
import { hashesOf } from './official-components.mjs';
import { deriveOfficialTheme, renderThemeBlock, replaceThemeBlock } from './official-preset.mjs';

export const OFFICIAL = 'src/components/reui/official';
export const THEME = 'src/components/reui/theme-official.css';
const PRESET_CSS = `${OFFICIAL}/fixtures/preset.css`;
const MANIFEST = `${OFFICIAL}/fixtures/preset.json`;
/**
 * 定案外觀的固定紀錄（目前只有 b27GcrRo）：字型的版本與字型檔的雜湊、元件檔的雜湊。指令只讀、不寫，所以換成別組設定再換回時，
 * 字型取的是原本那一版，不是 fontsource 的最新版。官方元件庫的原始碼沒有版本鎖定：換回時元件檔和紀錄不同，指令寫出是哪些檔，
 * 守門測試（src/lib/ui-structure/official-components.guard.test.ts）失敗。字型由 official-theme.guard.test.ts 守住。
 */
export const PINS = 'scripts/ui/preset-pins.json';
/** components.json 裡跟著官方設定變的欄位。其餘欄位（路徑、別名）是專用目錄自己的，不動。 */
const CONFIG_FIELDS = ['style', 'baseColor', 'iconLibrary', 'menuColor', 'menuAccent'];

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

class Stop extends Error {
  /** changed：失敗時 repo 已有檔被改（還原沒有成功），不能說「沒有改任何檔」。 */
  constructor(message, changed = false) {
    super(message);
    this.changed = changed;
  }
}

/**
 * 寫檔階段：每個要改或刪的檔，第一次動之前記下原本的內容；任何一步失敗時，改過與刪掉的檔寫回原本的內容，
 * 這次新增的檔與資料夾移除。回傳 write、remove 與 rollback。
 */
function transaction(root) {
  const at = (rel) => path.join(root, rel);
  /** @type {Map<string, Buffer | null>} 相對路徑 → 原本的內容；null 是這次新增的檔 */
  const touched = new Map();
  const madeDirs = [];
  const remember = (rel) => {
    if (!touched.has(rel)) touched.set(rel, existsSync(at(rel)) ? readFileSync(at(rel)) : null);
  };
  const ensureDir = (dir) => {
    const missing = [];
    for (let d = dir; !existsSync(d); d = path.dirname(d)) missing.unshift(d);
    mkdirSync(dir, { recursive: true });
    madeDirs.push(...missing);
  };
  return {
    write(rel, data) {
      remember(rel);
      ensureDir(path.dirname(at(rel)));
      writeFileSync(at(rel), data);
    },
    remove(rel) {
      remember(rel);
      rmSync(at(rel));
    },
    rollback() {
      const result = { restored: 0, removed: 0, failed: [] };
      for (const [rel, original] of [...touched].reverse()) {
        try {
          if (original === null) {
            rmSync(at(rel), { force: true });
            result.removed += 1;
          } else {
            mkdirSync(path.dirname(at(rel)), { recursive: true });
            writeFileSync(at(rel), original);
            result.restored += 1;
          }
        } catch (error) {
          result.failed.push(`${rel}（${error.message}）`);
        }
      }
      for (const dir of madeDirs.reverse()) {
        try {
          rmdirSync(dir);
        } catch {
          // 資料夾裡還有沒還原掉的檔：留著，已列在 failed
        }
      }
      return result;
    },
  };
}

/** 元件檔和固定紀錄的雜湊不同的檔：內容不同、紀錄沒有（多出來）、紀錄有但這次沒有（少掉）。 */
function componentDrift(files, recorded) {
  const hashes = Object.fromEntries(Object.entries(files).map(([file, source]) => [file, sha256(source).slice(0, 16)]));
  return [...new Set([...Object.keys(hashes), ...Object.keys(recorded)])]
    .sort()
    .flatMap((file) => (!(file in recorded) ? [`${file}（紀錄沒有這個檔）`] : !(file in hashes) ? [`${file}（這次沒有這個檔）`] : hashes[file] !== recorded[file] ? [file] : []));
}

/** 元件匯入的套件（不含相對路徑與 @/ 別名）。 */
function importedPackages(source) {
  const out = new Set();
  for (const m of source.matchAll(/(?:from|import)\s*["']([^"'./][^"']*)["']/g)) {
    if (m[1].startsWith('@/')) continue;
    const parts = m[1].split('/');
    out.add(m[1].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
  }
  return out;
}

/** 只換 components.json 裡指定欄位的值，保留原本的排版，換回原代碼時逐字相同。 */
function updateConfig(text, staged) {
  const values = { ...staged, baseColor: staged.tailwind?.baseColor };
  return CONFIG_FIELDS.reduce((out, field) => {
    if (values[field] === undefined) return out;
    const re = new RegExp(`("${field}"\\s*:\\s*")[^"]*(")`);
    if (!re.test(out)) throw new Stop(`專用目錄的 components.json 沒有 ${field} 欄位`);
    return out.replace(re, `$1${values[field]}$2`);
  }, text);
}

/**
 * 執行換外觀。回傳結束碼：0 成功，1 失敗（不改任何檔）。
 * tool 是官方工具與網路的介面（真的實作在 scripts/ui/shadcn-stage.mjs），測試換成假的。
 */
export async function applyPreset({ root, code, tool, log = console.log }) {
  const started = Date.now();
  const at = (rel) => path.join(root, rel);
  try {
    if (!code || !isValidPreset(code)) throw new Stop(`代碼不存在：${code ?? '（沒有給）'}（格式不對或解不出設定）。代碼在 https://ui.shadcn.com/create 產生`);
    const pkg = JSON.parse(readFileSync(at('package.json'), 'utf8'));
    const locked = pkg.devDependencies?.shadcn ?? pkg.dependencies?.shadcn;
    const installed = tool.version(root);
    if (installed !== locked) throw new Stop(`官方工具的版本是 ${installed}，package.json 鎖定 ${locked}。先執行 npm install 讓兩者相同`);
    const preset = decodePreset(code);
    if (preset.fontHeading !== 'inherit') throw new Stop(`這組設定的標題另用字型 ${preset.fontHeading}，指令還不支援（後台沒有標題字型的代號）`);
    const offline = await tool.checkNetwork();
    if (offline) throw new Stop(`連不到官方元件庫（https://ui.shadcn.com）：${offline}`);

    const current = Object.fromEntries(Object.keys(hashesOf(at(OFFICIAL))).map((file) => [file, readFileSync(at(`${OFFICIAL}/${file}`), 'utf8')]));
    log(`官方工具 ${installed}：在暫存目錄套用 ${code}，再重裝 ${Object.keys(current).length} 個元件檔……`);
    let staged;
    try {
      staged = await tool.stage({ root, code, componentsJson: readFileSync(at(`${OFFICIAL}/components.json`), 'utf8'), files: current });
    } catch (error) {
      throw new Stop(`官方工具執行失敗：${error.message}`);
    }

    const known = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {}), 'react', 'react-dom']);
    const missing = [...new Set(Object.values(staged.files).flatMap((src) => [...importedPackages(src)]))].filter((name) => !known.has(name)).sort();
    if (missing.length) throw new Stop(`新外觀的元件用到根目錄的 package.json 沒有這些套件：${missing.join('、')}。先在根目錄安裝（npm install ${missing.join(' ')}），再執行一次`);

    // 字型的版本：定案外觀取固定紀錄（PINS）；不是定案外觀、但字型和目前相同時取 preset.json 記的版本；其餘取最新版。
    // 有紀錄的版本時，下載到的字型檔必須和紀錄的雜湊相同，換回原代碼時字型檔逐位元相同
    const pinned = JSON.parse(readFileSync(at(PINS), 'utf8'))[code];
    const pin = pinned?.font;
    if (pin && pin.id !== preset.font) throw new Stop(`${PINS} 記的 ${code} 字型是 ${pin.id}，官方設定解出來是 ${preset.font}，兩者不同`);
    const previous = JSON.parse(readFileSync(at(MANIFEST), 'utf8'));
    const wanted = pin
      ? { version: pin.version, sha256: pin.sha256, source: PINS }
      : previous.font?.id === preset.font
        ? { version: previous.font.version, sha256: previous.sha256?.font, source: MANIFEST }
        : undefined;
    let font;
    try {
      font = await tool.fetchFont(preset.font, wanted?.version);
    } catch (error) {
      throw new Stop(`取不到字型 ${preset.font}：${error.message}`);
    }
    const fontHash = sha256(font.woff2);
    if (wanted?.sha256 && fontHash !== wanted.sha256) {
      throw new Stop(`字型 ${preset.font} ${wanted.version} 的字型檔雜湊 ${fontHash} 和紀錄的 ${wanted.sha256}（${wanted.source}）不同。上游的檔案可能被換過，先查明原因，不要改紀錄`);
    }

    // 定案外觀：元件檔和固定紀錄的雜湊比對。不同時照樣寫入（官方元件庫沒有版本鎖定，沒有舊版可取），最後寫出是哪些檔
    const drift = pinned?.components ? componentDrift(staged.files, pinned.components) : [];

    const theme = deriveOfficialTheme(staged.css);
    if (theme.problems.length) throw new Stop(`加深的顏色對比不合格：\n${theme.problems.map((p) => `  - ${p}`).join('\n')}\n改法：調整 scripts/ui/official-preset.mjs 的 DARKER（加深的規則），或改用別組設定`);

    const { woff2, license, ...fontInfo } = font;
    const manifest = { code, shadcn: installed, style: staged.componentsJson.style, font: fontInfo, sha256: { css: sha256(staged.css), font: fontHash } };
    const config = updateConfig(readFileSync(at(`${OFFICIAL}/components.json`), 'utf8'), staged.componentsJson);
    const themeCss = replaceThemeBlock(readFileSync(at(THEME), 'utf8'), renderThemeBlock(staged.css, manifest));

    // 以下才寫檔：前面的檢查都通過了。任何一步失敗時全部還原，不留半套檔案
    const tx = transaction(root);
    try {
      for (const file of Object.keys(current)) if (!(file in staged.files)) tx.remove(`${OFFICIAL}/${file}`);
      for (const [file, source] of Object.entries(staged.files)) tx.write(`${OFFICIAL}/${file}`, source);
      tx.write(`${OFFICIAL}/components.json`, config);
      tx.write(PRESET_CSS, staged.css);
      tx.write(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
      for (const name of readdirSync(at(`${OFFICIAL}/fonts`))) if (name.endsWith('.woff2') && name !== fontInfo.file) tx.remove(`${OFFICIAL}/fonts/${name}`);
      tx.write(`${OFFICIAL}/fonts/${fontInfo.file}`, woff2);
      tx.write(`${OFFICIAL}/fonts/LICENSE`, license);
      tx.write(THEME, themeCss);
      tx.write(`${OFFICIAL}/fixtures/hashes.json`, `${JSON.stringify(hashesOf(at(OFFICIAL)), null, 2)}\n`);
    } catch (error) {
      const undo = tx.rollback();
      const done = `已還原：改過或刪掉的 ${undo.restored} 個檔寫回原本的內容，這次新增的 ${undo.removed} 個檔已移除`;
      if (undo.failed.length) throw new Stop(`寫檔途中失敗：${error.message}\n${done}，但下列檔沒有還原成功，用 git status 查看：\n${undo.failed.map((f) => `  - ${f}`).join('\n')}`, true);
      throw new Stop(`寫檔途中失敗：${error.message}\n${done}。repo 的檔和執行前相同。`);
    }

    const driftNote = drift.length ? `；有 ${drift.length} 個元件檔和固定紀錄不同，見下方的注意` : '';
    log(`已換成官方設定 ${code}（樣式 ${manifest.style}，字型 ${fontInfo.family}${driftNote}），耗時 ${((Date.now() - started) / 1000).toFixed(1)} 秒。`);
    for (const c of theme.checks) log(`  ${c.name}：${c.officialValue} 加深為 ${c.value}，在${c.on}上 ${c.ratio.toFixed(2)}:1`);
    if (drift.length) {
      log(
        [
          `注意：下列 ${drift.length} 個元件檔和 ${PINS} 記的 ${code} 雜湊不同（官方元件庫的原始碼沒有版本鎖定，上游可能已經更新）：`,
          ...drift.map((d) => `  - ${OFFICIAL}/${d}`),
          '  src/lib/ui-structure/official-components.guard.test.ts 會失敗。先用 git diff 看差異：接受上游的改動時執行 node scripts/ui/official-components.mjs --update（同時更新固定紀錄）；不接受時用 git checkout 還原這些檔與 fixtures/hashes.json。',
        ].join('\n'),
      );
    }
    log(
      [
        '接下來在本機做：',
        '  1. 執行 git status 看改了哪些檔；npm run typecheck、npm run lint -- --max-warnings=0、npm test -- src/lib/ui-structure 必須通過。',
        '接下來在 CI 做（只能從 CI 取得，開發機不產生）：',
        '  2. 推上 PR，等 CI 的 usability 工作跑完。展示站的截圖比對會因為外觀改變而失敗，這是預期的。',
        '  3. 在 CI 產物 design-system-screenshots 看過候選圖，再執行 npm run e2e:baseline:update -- <run id>，確認列出的頁後加 --force（docs/agents/ui.md「展示站的截圖基準」）。',
        `  4. 畫面尺寸的量測值：e2e/flows/design-system-reui.e2e.ts 的 officialPartProblems 對照值取自官方原樣，換外觀後要在官方空白專案（repo 外）用 ${code} 重新量，並更新 e2e/references/ 的官方原樣截圖。`,
        '  5. 部署後驗收讀的代號（scripts/ci/demo-acceptance-design-system.mjs）照新外觀核對。',
      ].join('\n'),
    );
    return 0;
  } catch (error) {
    const reason = error instanceof Stop ? error.message : `意外的錯誤：${error.stack ?? error}`;
    log(error instanceof Stop && error.changed ? reason : `${reason}\n沒有改任何檔。`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = process.argv[2];
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { realTool } = await import('./shadcn-stage.mjs');
  process.exitCode = await applyPreset({ root, code, tool: realTool });
}
