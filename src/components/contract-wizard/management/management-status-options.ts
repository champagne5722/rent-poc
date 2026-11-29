// 委託管理現況確認書每一列能選的狀態與用字（MIL-212 畫面段甲）。純函式，給共用的 StatusAnnexEditor 用。
// 「有瑕疵」的用字依項目不同（例如「有」「未設置」「有積欠」）。項目沒有定義有瑕疵用字時，不能選有瑕疵，
// 與送簽前檢核（managementStatusAnnexIssues）一致。

import { MANAGEMENT_STATUS_ANNEX_ITEMS, type StatusAnnexRow } from '@/lib/status-annex';
import { defaultStatusOptions, type StatusOption } from '../StatusAnnexEditor';

export function managementStatusOptions(row: Pick<StatusAnnexRow, 'id'>): StatusOption[] {
  const item = MANAGEMENT_STATUS_ANNEX_ITEMS.find((candidate) => candidate.id === row.id);
  if (!item) return defaultStatusOptions();
  const options: StatusOption[] = [{ value: 'normal', label: item.statusLabels.normal }];
  if (item.statusLabels.defect) options.push({ value: 'defect', label: item.statusLabels.defect });
  options.push({ value: 'not_applicable', label: item.statusLabels.not_applicable });
  return options;
}
