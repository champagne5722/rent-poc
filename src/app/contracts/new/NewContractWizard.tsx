'use client';

// 建約精靈第一步（MIL-209、MIL-205，ADR-0029 決議 1）：物件與案件種類由入口帶入，精靈不再選物件。
// 入口參數 `/contracts/new?property=<物件 ID>&kind=<案件種類>` 由 page.tsx 解析，這裡拿到的已是合法的參數與已載入的物件。
// 合約類型與業務類型由案件種類決定，使用者不選。只有「是否有經紀業者居間」由使用者填。
// 居間選項照 MIL-200 的規則顯示：屋主組織與沒有經紀業別的組織不顯示，經紀業別未驗證時顯示成不能選，已驗證才能勾。伺服端另外擋下，不信前端。
// 按「下一步」建立草稿：POST /api/contracts 帶 case_kind。伺服端回 409 時，顯示伺服端的原因與下一步的連結，不顯示錯誤碼。
// 版型用 WorkspaceFrame（#877）：步驟列成「送簽前要完成」清單，動作在屬性欄上方，整體錯誤是標題下的一行。
// 範本區單範本時只是說明，不做選擇（ADR-0005）；選用條款在草稿建立後的第①步勾選。
// 包租案件有來源申請時（MIL-210 畫面段，入口帶 `request`），送出的 body 多一個 `request_id`。
// 回 409 source_request_invalid 或 request_principal_unavailable 時，顯示伺服端的固定訊息，並提供「回到申請」。

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useState } from 'react';
import { Alert, Button, Card, Flex, Typography } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DRAFT_STATE_TEXT, TemplateNotice } from '@/components/contract-wizard';
import PropertySummary from '@/components/contract-wizard/PropertySummary';
import RoutingConditionsPanel from '@/components/RoutingConditionsPanel';
import StatusTag from '@/components/StatusTag';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import { businessTypeForNewCase } from '@/lib/cases';
import { contractTypeDefinition } from '@/lib/contract-types';
import { contractTypeForCaseKind } from '@/lib/contract-types/case-kind';
import { wizardStepsFor } from '@/lib/contract-wizard';
import type { BrokerChoice } from '@/lib/practitioner-assignment/broker-choice';
import { creationBlockedNext, newCaseBody, PROPERTY_LIST_HREF, type CreationBlockedNext } from '@/lib/property-case-entry';
import type { OrgKind } from '@/lib/request-context';
import { evaluateRouting } from '@/lib/signature-routing';
import { statusPresentation } from '@/lib/status-presentation';
import type { ContractRoutingConditions, Property, PropertyCaseKind } from '@/lib/types';

export interface NewContractWizardProps {
  property: Property;
  kind: PropertyCaseKind;
  orgKind: Exclude<OrgKind, 'platform'>;
  /** 居間選項的狀態，由伺服端依自家組織的經紀業別算出（MIL-200）。屋主組織與沒有經紀業別的組織是 hidden。 */
  brokerChoice: BrokerChoice;
  /** 來源的住宅包租申請 ID（網址的 `request`）。只有包租案件用。 */
  requestId?: string;
}

interface Blocked {
  message: string;
  /** 下一步的連結。沒有時只顯示原因。 */
  next?: CreationBlockedNext;
}

export default function NewContractWizard({ property, kind, orgKind, brokerChoice, requestId }: NewContractWizardProps) {
  const router = useRouter();
  const [brokerMediated, setBrokerMediated] = useState(false);
  const [creating, setCreating] = useState(false);
  const [blocked, setBlocked] = useState<Blocked | null>(null);

  const contractType = contractTypeForCaseKind(kind);
  const caseKindLabel = statusPresentation('caseKind', kind).label;
  const documentName = contractTypeDefinition(contractType).documentName;
  // 快照的案件種類與租賃案件的業務類型由案件種類決定，與伺服端的 routingForNewCase 相同。組織種類不能建這種案件時，伺服端回 409
  const routing: ContractRoutingConditions =
    kind === 'lease'
      ? { caseKind: 'lease', businessType: businessTypeForNewCase(orgKind, kind) ?? 'self_managed', brokerMediated }
      : { caseKind: kind, brokerMediated };

  const createDraft = async () => {
    // 規則未定義的分流條件擋下一步，原因也顯示在分流條件區
    const evaluation = evaluateRouting(routing, contractType);
    if (!evaluation.ok) {
      setBlocked({ message: evaluation.reason });
      return;
    }
    setCreating(true);
    setBlocked(null);
    const res = await fetch('/api/contracts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // 只送「是否有經紀業者居間」。業務類型與包租業者旗標由案件種類決定，送了伺服端也忽略
      body: JSON.stringify(newCaseBody({ propertyId: property.id, kind, brokerMediated, requestId })),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      // replace：草稿已建立，回上一頁不該再回到空白的建約起點
      router.replace(`/contracts/${json.data.id}/edit`);
      return;
    }
    setCreating(false);
    if (res.status === 409) {
      setBlocked({
        message: json.error ?? '目前不能建立這個案件',
        next: creationBlockedNext(json.code, property.id, requestId),
      });
    } else if (res.status === 404) {
      setBlocked({
        message: json.error ?? '物件不存在',
        next: { href: PROPERTY_LIST_HREF, label: backTo(NAV_LABEL.properties) },
      });
    } else {
      setBlocked({ message: json.error ?? '建立草稿失敗' });
    }
  };

  return (
    <WorkspaceFrame
      title={`新的${documentName}`}
      parent={{ label: NAV_LABEL.contracts, href: '/contracts' }}
      context={`屬於 ${property.name}`}
      status={DRAFT_STATE_TEXT[creating ? 'saving' : 'none']}
      aside={{
        stepsTitle: '送簽前要完成',
        steps: wizardStepsFor(contractType).map((step, index) => ({ key: step.key, title: step.title, state: index === 0 ? 'current' : 'todo' })),
        facts: [
          { label: '案件種類', value: caseKindLabel },
          { label: '合約', value: documentName },
          { label: '物件', value: property.name },
        ],
      }}
      error={
        blocked && (
          <>
            {blocked.message}
            {blocked.next && (
              <Link href={blocked.next.href} className="ml-2 underline">
                {blocked.next.label}
              </Link>
            )}
          </>
        )
      }
      actions={
        <>
          <Button type="primary" loading={creating} onClick={() => void createDraft()}>
            下一步 <RightOutlined />
          </Button>
          <Link href={`${PROPERTY_LIST_HREF}/${property.id}`}>
            <Button disabled={creating}>返回物件</Button>
          </Link>
        </>
      }
    >
      <Card size="small" title="案件與物件">
        <Flex vertical gap="small">
          <Flex align="center" gap="small" wrap>
            <Typography.Text strong>案件種類</Typography.Text>
            <StatusTag kind="caseKind" value={kind} />
            <Typography.Text type="secondary">合約：{documentName}</Typography.Text>
          </Flex>
          <Typography.Text strong>出租物件</Typography.Text>
          <PropertySummary property={property} />
        </Flex>
      </Card>

      <Card size="small">
        <Flex vertical gap="middle">
          <RoutingConditionsPanel
            value={routing}
            onChange={(next) => setBrokerMediated(next.brokerMediated)}
            disabled={creating}
            brokerChoice={brokerChoice}
          />
          <Alert
            type="info"
            showIcon
            title={`建立合約後，案件列表會多一個${caseKindLabel}。撤回或拒簽後複製的新草稿，會留在同一個案件。`}
          />
          <TemplateNotice contractType={contractType} />
        </Flex>
      </Card>
    </WorkspaceFrame>
  );
}
