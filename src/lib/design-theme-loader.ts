// 只給 server component 用：client bundle 不能含 node:fs，
// 所以讀檔與純解析（design-theme.ts）分成兩個模組。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDesignTheme, type DesignTheme } from './design-theme';

const DEFAULT_PATH = () => join(process.cwd(), 'src/lib/legacy-antd-theme.yaml');

export function loadDesignTheme(filePath: string = DEFAULT_PATH()): DesignTheme | undefined {
  try {
    const design = parseDesignTheme(readFileSync(filePath, 'utf8'));
    if (!design) {
      console.error(`legacy-antd-theme.yaml 缺少 front matter，改用 antd 預設 theme：${filePath}`);
      return undefined;
    }
    for (const warning of design.warnings) console.error(`legacy-antd-theme.yaml：${warning}`);
    return design;
  } catch (error) {
    console.error(`legacy-antd-theme.yaml 解析失敗，改用 antd 預設 theme：${filePath}`, error);
    return undefined;
  }
}
