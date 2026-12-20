// 後台的品牌色（control schema，設計系統 v2）。全平台一筆設定，不屬於任何組織，不掛 RLS。
import type { ControlTableException, RlsRegistration } from './types';

const controlTables: Record<string, ControlTableException> = {
  'control.platform_theme': {
    reason:
      '後台的品牌色，全平台一筆。根版型在還沒有組織脈絡時就要讀，內容只有一個色碼。' +
      'app_rw 只能讀：寫入經 control.set_platform_brand，它檢查平台營運者身分、色碼格式，並在同一個交易寫稽核事件',
    appRw: ['SELECT'],
  },
};

export const platformThemeRls: RlsRegistration = { controlTables };
