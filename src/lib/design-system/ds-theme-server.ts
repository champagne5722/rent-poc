import { cookies } from 'next/headers';
import { DS_THEME_COOKIE, DS_THEME_PARAM, resolveDsTheme, type DsTheme } from './ds-theme';

// 只給伺服器端用：展示站各頁決定這次用哪一組尺寸（#1132 試做）。網址參數優先，其次是 cookie，沒有是 linear。
export async function dsThemeOf(searchParams: Promise<Record<string, string | string[] | undefined>>): Promise<DsTheme> {
  const [params, jar] = await Promise.all([searchParams, cookies()]);
  return resolveDsTheme(params[DS_THEME_PARAM], jar.get(DS_THEME_COOKIE)?.value);
}
