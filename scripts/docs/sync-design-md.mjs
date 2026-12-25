// 把 legacy-antd-theme.yaml 的 colors 與 rounded.lg 從現行主題檔重新產生（#1132）。
// 用法：npm run design:sync。legacy-antd-theme.yaml 與主題檔不一致時，src/lib/ui-structure/theme-sync.guard.test.ts 會失敗，執行這個指令修正。
// 現行主題在 src/lib/ui-structure/design-sync.ts 的 DESIGN_THEME_FILES，只改那一處。
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerTsHooks } from '../ts-hooks.mjs';

registerTsHooks();
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { DESIGN_THEME_FILES, withGeneratedDesign } = await import(pathToFileURL(path.join(root, 'src/lib/ui-structure/design-sync.ts')).href);
const { LEGACY_THEME_DATA_FILE } = await import(pathToFileURL(path.join(root, 'src/lib/ui-structure/theme-file.ts')).href);
const file = path.join(root, LEGACY_THEME_DATA_FILE);
const themes = DESIGN_THEME_FILES.map((f) => readFileSync(path.join(root, f), 'utf8'));
writeFileSync(file, withGeneratedDesign(readFileSync(file, 'utf8'), themes));
