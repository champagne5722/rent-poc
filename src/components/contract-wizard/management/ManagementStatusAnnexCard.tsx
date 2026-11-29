'use client';

// 委託管理標的現況確認書的編輯卡（MIL-212 畫面段甲，公告應記載事項第八點第一項的附件）。
// 十二個項目由平台定義，業者逐項選狀態、有瑕疵時填備註。編輯表格與租賃的現況確認附件共用同一個元件（StatusAnnexEditor），
// 差別只有每列能選的狀態與用字。

import { Alert, Card, Flex, Typography } from 'antd';
import { MANAGEMENT_WIZARD_CARDS } from '@/lib/labels/management-wizard-labels';
import { defaultManagementStatusAnnex, managementStatusAnnexIssues, type StatusAnnex } from '@/lib/status-annex';
import type { ManagementContractFields } from '@/lib/types';
import StatusAnnexEditor from '../StatusAnnexEditor';
import { managementStatusOptions } from './management-status-options';

interface Props {
  fields: ManagementContractFields;
  onChange: (annex: StatusAnnex) => void;
}

export default function ManagementStatusAnnexCard({ fields, onChange }: Props) {
  const annex = fields.statusAnnex ?? defaultManagementStatusAnnex();
  const issues = managementStatusAnnexIssues(annex);
  return (
    <Card size="small" title={MANAGEMENT_WIZARD_CARDS.statusAnnex}>
      <Flex vertical gap="middle">
        <Typography.Text type="secondary" className="type-caption">
          逐項選擇現況。選了有瑕疵的項目，必須在備註說明。送簽前十二項都必須填完。
        </Typography.Text>
        <StatusAnnexEditor annex={annex} onChange={onChange} statusOptionsOf={managementStatusOptions} />
        {issues.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title="現況確認書還有未完成的項目"
            description={
              <Flex vertical>
                {issues.map((issue) => (
                  <Typography.Text key={issue}>{issue}</Typography.Text>
                ))}
              </Flex>
            }
          />
        )}
      </Flex>
    </Card>
  );
}
