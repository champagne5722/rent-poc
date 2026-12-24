// 換官方外觀的指令（scripts/ui/apply-preset.mjs）用的官方工具與網路介面（#1372）。
// 官方工具只在系統暫存目錄的小專案執行：這個 repo 不得直接執行 shadcn init 或 shadcn apply（docs/agents/ui.md）。
// 暫存目錄在結束時整個刪掉，成功或失敗都一樣。
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const OFFICIAL = 'src/components/reui/official';
const TIMEOUT_MS = 180_000;

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: TIMEOUT_MS, ...options });
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-8).join('\n');
    throw new Error(`${[command, ...args].slice(0, 3).map((a) => path.basename(a)).join(' ')} 結束碼 ${result.status ?? result.signal}${result.error ? `（${result.error.message}）` : ''}\n${output}`);
  }
  return result.stdout;
}

function withTemp(prefix, work) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    return work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const readTree = (dir) =>
  Object.fromEntries(['ui', 'hooks'].flatMap((sub) => readdirSync(path.join(dir, sub)).map((name) => [`${sub}/${name}`, readFileSync(path.join(dir, sub, name), 'utf8')])));

export const realTool = {
  /** node_modules 裡官方工具的版本。 */
  version: (root) => JSON.parse(readFileSync(path.join(root, 'node_modules/shadcn/package.json'), 'utf8')).version,

  /** 連得到官方元件庫時回 null，連不到時回原因。 */
  async checkNetwork() {
    try {
      const response = await fetch('https://ui.shadcn.com/r/index.json', { signal: AbortSignal.timeout(10_000) });
      return response.ok ? null : `HTTP ${response.status}`;
    } catch (error) {
      return error.cause?.code ?? error.message;
    }
  },

  /**
   * 在暫存的小專案：先用 apply 套用官方設定（取得樣式檔與 components.json 的樣式欄位），
   * 再把樣式檔還原成專用目錄的樣子，用 add --overwrite 重裝同一批元件。
   * 第二步讓結果等於在專用目錄用 add 安裝（docs/agents/ui.md「使用官方元件」第 4 步）：apply 會依它剛寫的樣式檔替幾個標題加 font-heading，專用目錄的樣式檔沒有這個代號。
   * 套件不安裝（npm 的 dry run），根目錄已有的套件由指令檢查。
   */
  async stage({ root, code, componentsJson, files }) {
    const cli = path.join(root, 'node_modules/shadcn/dist/index.js');
    return withTemp('ui-preset-', (dir) => {
      const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'ui-preset-stage', private: true, dependencies: pkg.dependencies, devDependencies: pkg.devDependencies }, null, 2));
      writeFileSync(path.join(dir, 'next.config.mjs'), 'export default {};\n');
      writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/*'] } } }));
      writeFileSync(path.join(dir, 'components.json'), componentsJson.replace(/("css"\s*:\s*")[^"]*(")/, '$1src/app/globals.css$2'));
      mkdirSync(path.join(dir, 'src/app'), { recursive: true });
      mkdirSync(path.join(dir, 'src/lib'), { recursive: true });
      cpSync(path.join(root, 'src/lib/utils.ts'), path.join(dir, 'src/lib/utils.ts'));
      for (const [file, source] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, OFFICIAL, file)), { recursive: true });
        writeFileSync(path.join(dir, OFFICIAL, file), source);
      }
      const css = path.join(dir, 'src/app/globals.css');
      const env = { ...process.env, npm_config_dry_run: 'true' };
      writeFileSync(css, '@import "tailwindcss";\n');
      run(process.execPath, [cli, 'apply', code, '-y'], { cwd: dir, env });
      const themeCss = readFileSync(css, 'utf8');
      const config = JSON.parse(readFileSync(path.join(dir, 'components.json'), 'utf8'));
      writeFileSync(css, readFileSync(path.join(root, OFFICIAL, 'theme.css'), 'utf8'));
      const names = Object.keys(files).filter((f) => f.startsWith('ui/')).map((f) => path.basename(f, '.tsx'));
      run(process.execPath, [cli, 'add', ...names, '--overwrite', '-y'], { cwd: dir, env });
      return { css: themeCss, componentsJson: config, files: readTree(path.join(dir, OFFICIAL)) };
    });
  },

  /** fontsource 的可變字型：拉丁字母的字型檔、授權與 @font-face 需要的值。沒給版本時取最新版。 */
  async fetchFont(id, version) {
    const name = `@fontsource-variable/${id}`;
    return withTemp('ui-font-', (dir) => {
      run('npm', ['pack', version ? `${name}@${version}` : name, '--silent'], { cwd: dir });
      const tgz = readdirSync(dir).find((f) => f.endsWith('.tgz'));
      run('tar', ['xzf', tgz], { cwd: dir });
      const pkgDir = path.join(dir, 'package');
      const meta = JSON.parse(readFileSync(path.join(pkgDir, 'metadata.json'), 'utf8'));
      const packed = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;
      const file = `${id}-latin-wght-normal.woff2`;
      const block = new RegExp(`/\\* ${id}-latin-wght-normal \\*/\\s*@font-face \\{([^}]*)\\}`).exec(readFileSync(path.join(pkgDir, 'wght.css'), 'utf8'));
      if (!block) throw new Error(`${name} 沒有拉丁字母的可變字型（${file}）`);
      const prop = (p) => new RegExp(`${p}:\\s*([^;]+);`).exec(block[1])?.[1].trim();
      return {
        id,
        family: meta.family,
        package: name,
        version: packed,
        category: meta.category,
        weight: prop('font-weight'),
        unicodeRange: prop('unicode-range').split(',').map((s) => s.trim()).join(', '),
        file,
        woff2: readFileSync(path.join(pkgDir, 'files', file)),
        license: readFileSync(path.join(pkgDir, 'LICENSE')),
      };
    });
  },
};
