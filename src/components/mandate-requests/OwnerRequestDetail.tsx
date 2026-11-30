'use client';

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useState } from 'react';
import { Descriptions, Flex } from 'antd';
import { useRouter } from 'next/navigation';
import CoOwnerConsentPanel from '@/components/ownership/CoOwnerConsentPanel';
import DetailPage from '@/components/page/DetailPage';
import NextStep from '@/components/page/NextStep';
import SettingsSection from '@/components/page/SettingsSection';
import StatusTag from '@/components/StatusTag';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { ownerEffectiveStep, ownerPendingNextStep } from '@/lib/mandate-requests/owner-steps';
import { licenseKindTitles, ownerNextStep } from '@/lib/mandate-requests/view';
import type { OwnerMandateRequest, OwnerRequestConsentUnit, OwnerUnitOptions } from '@/lib/types';
import OwnerRequestFlow from './OwnerRequestFlow';

// 屋主的申請詳情（MIL-206 畫面段）。頁首寫明是哪一家業者的哪一種申請。內容與操作在 OwnerRequestFlow，與登入前連結頁登入後的畫面相同。
// caseId 是業者建立的委託管理案件（MIL-252），有值時申請內容下方顯示「前往案件」。
// canEnd 是「身分不是 viewer」（admin 與 staff），也同時決定能不能對告知表態（MIL-210 畫面段）。
// 共有人同意書（MIL-227 畫面段丙）：申請送出的每個租賃單位各有一個面板，放在申請內容下方。
// 申請是「已接受」而且合約還沒送出時能上傳。合約已送出、已完成與已結束只顯示已有的同意書。面板自己讀同意書，單獨所有的單位不顯示。
// 資料由 server component 載入。確認、送出、收回之後，這裡更新畫面並請 server component 重新載入。

interface OwnerRequestDetailProps {
  initial: OwnerMandateRequest;
  options: OwnerUnitOptions;
  canEnd?: boolean;
  caseId?: string | null;
  /** 補共有人同意書的租賃單位。沒有時不顯示面板。 */
  consentUnits?: OwnerRequestConsentUnit[];
  /** 業者已送出合約。已接受的申請在送出後，面板改成只讀。 */
  contractSent?: boolean;
}

export default function OwnerRequestDetail({ initial, options, canEnd = true, caseId = null, consentUnits = [], contractSent = false }: OwnerRequestDetailProps) {
  const router = useRouter();
  const [request, setRequest] = useState(initial);
  const [lastInitial, setLastInitial] = useState(initial);
  if (lastInitial !== initial) {
    setLastInitial(initial);
    setRequest(initial);
  }
  // 待屋主確認時，下一步依步驟寫（等核對、修正謄本、選單位送出）。步驟的位置來自資料段的 progress
  const step = request.status === 'pending_owner' ? ownerPendingNextStep(ownerEffectiveStep(request, options.states)) : ownerNextStep(request);

  return (
    <DetailPage
      header={{
        title: `${request.practice.name} 的${request.kind_label}`,
        tag: <StatusTag kind="mandateRequest" value={request.status} />,
        back: { href: '/requests', label: backTo(NAV_LABEL.requests) },
      }}
      nextStep={<NextStep headline={step.headline} owner={step.owner} detail={step.detail} tone={step.tone} />}
      aside={
        <SettingsSection title="業者與申請">
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: 'practice', label: '業者', children: request.practice.name },
              { key: 'tax', label: '統編', children: request.practice.tax_id },
              { key: 'kinds', label: '已驗證的業別', children: licenseKindTitles(request.practice.verified_kinds).join('、') || '—' },
              { key: 'kind', label: '申請的種類', children: request.kind_label },
              { key: 'created', label: '建立時間', children: formatTaipeiDateTime(request.created_at) },
              ...(request.status === 'pending_owner' && request.deadline ? [{ key: 'deadline', label: '連結失效時間', children: formatTaipeiDateTime(request.deadline) }] : []),
            ]}
          />
        </SettingsSection>
      }
    >
      <OwnerRequestFlow
        request={request}
        options={options}
        showPractice={false}
        canEnd={canEnd}
        canConsent={canEnd}
        caseId={caseId}
        onChange={(next) => {
          setRequest(next);
          router.refresh();
        }}
      />
      {consentUnits.length > 0 && (
        <Flex vertical gap="middle">
          {consentUnits.map((unit) => (
            <CoOwnerConsentPanel
              key={unit.unitId}
              propertyId={unit.propertyId}
              request={{ requestId: request.id, unitId: unit.unitId, open: request.status === 'accepted' && !contractSent, unitLabel: consentUnits.length > 1 ? unit.label : undefined }}
            />
          ))}
        </Flex>
      )}
    </DetailPage>
  );
}
