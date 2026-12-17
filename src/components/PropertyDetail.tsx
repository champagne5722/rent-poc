'use client';

// 物件詳情頁（MIL-143、MIL-145、MIL-196、MIL-177）：詳情頁版型，主要內容用三個分頁：基本資料／建號與核對／單位。
// 資料由 server component 載入後傳進來，操作成功後呼叫 router.refresh() 重新載入。
// 核對狀態只來自 verification_status，不讀內部狀態。鍵有沒有與別的組織重複，畫面看不出來（ADR-0028 決議 1）。
// 階段用 stage 判斷（MIL-221）：property 是一般的物件。ownership_changed 是所有權已變更的物件，唯讀：
// 頁首用 StatusTag 顯示「所有權登記已變更」，不出現新增分租單位、補建號、修正建號、上傳謄本與建立案件。
// 封存（MIL-233）：property 與 ownership_changed 的頁首都有「封存」，確認文字與列表共用。封存後回到物件列表。
// 登錄申請不走這一頁，/properties/[id] 會導到 /registrations/[id]。
// 所有權部區塊（MIL-223）：已成立而且自己的節點已核對時顯示共有的類型、人數與每一列，roster 是 null 時不畫。
// 來源（MIL-210 畫面段）：業者因為屋主的申請持有的物件，頁首狀態旁有「來自委託管理申請」「來自住宅包租申請」標籤，
// 側欄「物件屬性」有「來源」一列，都連到申請。這樣的物件唯讀，頁首不放「封存」。
// 刊登區（#763）：案件區之後。沒有刊登時建立，有刊登時顯示狀態並能修改、發布、下架。封存與所有權已變更的物件唯讀。
// 單位分頁列出同一個物件下自己組織的租賃單位，並可新增分租單位（ADR-0025 決議 13）。
// 顯示編碼不含建號，是畫面上識別單位的短編碼（決議 12）。頁首只有一顆 primary（新增分租單位），面板的按鈕都是 default。

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useState, useTransition } from 'react';
import { App as AntApp, Button, Card, Descriptions, Flex, Tabs, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { DisplayCode } from '@/components/DisplayCode';
import OwnershipPanel from '@/components/OwnershipPanel';
import DetailPage from '@/components/page/DetailPage';
import NextStep from '@/components/page/NextStep';
import AnchorPanel from '@/components/property/AnchorPanel';
import ArchivePropertyButton from '@/components/property/ArchivePropertyButton';
import CasesPanel from '@/components/property/CasesPanel';
import ListingPanel, { type ListingPlace } from '@/components/property/ListingPanel';
import SourceTag from '@/components/property/SourceTag';
import OwnershipRosterPanel from '@/components/property/OwnershipRosterPanel';
import SubletModal from '@/components/property/SubletModal';
import UnitsPanel from '@/components/property/UnitsPanel';
import StatusTag from '@/components/StatusTag';
import { formatEquipmentItem } from '@/lib/equipment';
import { listingAreaOf } from '@/lib/listings/address';
import { listerBlockedReason } from '@/lib/listings/display';
import { shortUlid } from '@/lib/pg/ulid';
import type { PropertyDetailData } from '@/lib/property-detail-load';
import { PROPERTIES_LIST_HREF } from '@/lib/properties/archive-display';
import { propertyNextStep } from '@/lib/property-next-step';
import { isSourceLocked, masterLeaseRequestId, sourceHref, sourceTagText, SOURCE_FIELD_LABEL } from '@/lib/properties/source-display';
import { unitFullText } from '@/lib/properties/unit-display';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

/** 標刊登的位置時，地圖先移到物件的行政區。物件有座標時當作建議，不改物件的座標（ADR-0109 決議 1）。 */
function listingPlace(property: PropertyDetailData['property']): ListingPlace {
  const area = listingAreaOf(property.address);
  const { latitude = null, longitude = null } = property.anchor ?? {};
  return { area: area && `${area.city}${area.district}`, suggestion: latitude === null || longitude === null ? null : { lat: latitude, lng: longitude } };
}

function BasicPanel({ property }: Pick<PropertyDetailData, 'property'>) {
  return (
    <Descriptions
      column={1}
      size="small"
      bordered
      items={[
        { key: 'name', label: '名稱', children: property.name },
        { key: 'type', label: '型態', children: property.type },
        { key: 'size', label: '坪數', children: property.size ?? '—' },
        { key: 'rent', label: '預設租金', children: property.default_rent != null ? `$${property.default_rent.toLocaleString('en-US')}` : '—' },
        {
          key: 'equipment',
          label: '設備',
          children: property.equipment.length ? (
            <Flex wrap gap="var(--space-xxs)">
              {property.equipment.map((e) => (
                <Tag key={e.name}>{formatEquipmentItem(e)}</Tag>
              ))}
            </Flex>
          ) : (
            '—'
          ),
        },
        { key: 'note', label: '備註', children: property.note || '—' },
      ]}
    />
  );
}

function PropertyDetailInner({ property, units, ownership, roster, cases, availableCaseKinds, rekey, listing, canManageListing, orgKind }: PropertyDetailData) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [subletOpen, setSubletOpen] = useState(false);
  const archived = Boolean(property.archived_at);
  const ownershipChanged = property.stage === 'ownership_changed';
  const reload = () => startRefresh(() => router.refresh());

  const next = propertyNextStep({
    archived,
    ownershipChanged,
    hasKey: ownership.has_key,
    verificationStatus: property.verification_status,
    nodeStatus: ownership.node_status,
    messages: ownership.messages,
  });

  return (
    <>
      <DetailPage
        header={{
          title: property.name,
          tag: (
            <Flex align="center" gap="small">
              {ownershipChanged ? (
                <StatusTag kind="propertyStage" value="ownership_changed" />
              ) : (
                <StatusTag kind="propertyVerification" value={property.verification_status} />
              )}
              {archived && <Tag>已封存</Tag>}
              <SourceTag source={property.source} />
            </Flex>
          ),
          // 已成立的物件（property 與 ownership_changed）都能封存，封存後回到物件列表（MIL-233）。
          // 所有權已變更的物件唯讀，頁首只有封存。一般的物件頁首只有一顆 primary（新增分租單位），封存是預設按鈕
          extra: !archived && (
            <Flex align="center" gap="small">
              {!ownershipChanged && (
                <Button type="primary" icon={<PlusOutlined />} onClick={() => setSubletOpen(true)}>
                  新增分租單位
                </Button>
              )}
              {!isSourceLocked(property.source) && (
                <ArchivePropertyButton id={property.id} name={property.name} variant="default" onArchived={() => router.push(PROPERTIES_LIST_HREF)} />
              )}
            </Flex>
          ),
          back: { href: '/properties', label: backTo(NAV_LABEL.properties) },
        }}
        nextStep={<NextStep headline={next.headline} owner={next.owner} detail={next.detail} tone={next.tone} />}
        aside={
          <Card size="small" title="物件屬性">
            <Descriptions
              column={1}
              size="small"
              items={[
                { key: 'display-code', label: '顯示編碼', children: <DisplayCode code={property.unit?.display_code} /> },
                ...(property.unit
                  ? [
                      { key: 'unit', label: '單位', children: unitFullText(property.unit) },
                      ...(property.unit.floor ? [{ key: 'floor', label: '樓層', children: property.unit.floor }] : []),
                    ]
                  : []),
                { key: 'address', label: '地址', children: property.address },
                ...(property.source
                  ? [{ key: 'source', label: SOURCE_FIELD_LABEL, children: <Link href={sourceHref(property.source)}>{sourceTagText(property.source)}</Link> }]
                  : []),
                {
                  key: 'id',
                  label: '物件 ID 末碼',
                  children: (
                    <Typography.Text type="secondary" code title={property.id}>
                      {shortUlid(property.id)}
                    </Typography.Text>
                  ),
                },
              ]}
            />
          </Card>
        }
      >
        <CasesPanel
          cases={cases}
          verified={property.stage === 'property'}
          propertyId={property.id}
          availableCaseKinds={ownershipChanged ? [] : availableCaseKinds}
          ownershipChanged={ownershipChanged}
          requestId={masterLeaseRequestId(property.source)}
        />
        <ListingPanel
          propertyId={property.id}
          place={listingPlace(property)}
          listing={listing}
          canManage={canManageListing && !archived && !ownershipChanged}
          canRemovePhotos={canManageListing}
          blockedReason={listerBlockedReason(orgKind, property.source)}
        />
        <OwnershipRosterPanel roster={roster} />
        <Tabs
          items={[
            { key: 'basic', label: '基本資料', children: <BasicPanel property={property} /> },
            {
              key: 'anchor',
              label: '建號與核對',
              children: (
                <Flex vertical gap="large">
                  <AnchorPanel property={property} onChanged={reload} readOnly={ownershipChanged} rekey={rekey ?? null} consent={ownership.consent} />
                  <OwnershipPanel ownership={ownership} archived={archived} ownershipChanged={ownershipChanged} onChanged={reload} />
                </Flex>
              ),
            },
            { key: 'units', label: '單位', children: <UnitsPanel currentId={property.id} units={units} /> },
          ]}
        />
      </DetailPage>
      <SubletModal
        property={property}
        open={subletOpen}
        onClose={() => setSubletOpen(false)}
        onCreated={() => {
          setSubletOpen(false);
          reload();
        }}
      />
    </>
  );
}

export default function PropertyDetail(props: PropertyDetailData) {
  return (
    <AntApp>
      <PropertyDetailInner {...props} />
    </AntApp>
  );
}
