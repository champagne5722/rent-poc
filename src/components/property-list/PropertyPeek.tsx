'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronDown, Pencil } from 'lucide-react';
import ArchivePropertyButton from '@/components/property/ArchivePropertyButton';
import { Button } from '@/components/reui/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/reui/ui/dropdown-menu';
import { formatEquipmentItem } from '@/lib/equipment';
import { anchorSummary } from '@/lib/properties/anchor-display';
import type { ListedPropertyStage } from '@/lib/properties/group-list';
import { stageLabel } from '@/lib/properties/list-view';
import { isSourceLocked, masterLeaseRequestId, SOURCE_FIELD_LABEL, SOURCE_LOCKED_NOTE, sourceHref, sourceTagText } from '@/lib/properties/source-display';
import { unitShortText } from '@/lib/properties/unit-display';
import { createCaseLabel, newCaseHref, orderedCaseKinds } from '@/lib/property-case-entry';
import type { PropertyCaseKind, PropertyGroup, PropertyGroupUnit } from '@/lib/types';
import StageIcon from './StageIcon';

// 物件列表（#778，#832 起是唯一的版本）的側邊詳情：物件的屬性與它底下的租賃單位，以及每個單位的編輯、封存、建立案件與來源申請。
// 建立案件只在租賃單位上，只有階段是 property 的物件才有（#272、ADR-0029 決議 1）。能建的種類打開選單時才查。
// 有來源申請的單位唯讀，不顯示編輯與封存，寫出原因（MIL-210）。所有權已變更的物件唯讀，只留封存（MIL-221）。
// 封存的確認沿用 antd 的 ArchivePropertyButton，和詳情頁共用同一段確認文字；詳情頁換完框架前兩套共存。
// 來源（MIL-210 畫面段）：物件與每個租賃單位都有「來自委託管理申請」「來自住宅包租申請」連結，連到申請；不寫屋主。

export default function PropertyPeek({
  group,
  showArchived,
  onEdit,
  onChanged,
}: {
  group: PropertyGroup;
  showArchived: boolean;
  onEdit: (unit: PropertyGroupUnit) => void;
  onChanged: () => void;
}) {
  const units = showArchived ? group.units : group.units.filter((u) => !u.archived_at);
  const source = sourceTagText(group.source);
  const stage = group.stage as ListedPropertyStage;
  return (
    <div className="space-y-8">
      <dl className="grid grid-cols-[88px_1fr] gap-x-4 gap-y-2.5 text-sm">
        <dt className="text-muted-foreground">狀態</dt>
        <dd className="flex items-center gap-1.5">
          <StageIcon stage={stage} className="size-3.5" />
          {stageLabel(stage)}
        </dd>
        <dt className="text-muted-foreground">地址</dt>
        <dd>{group.address}</dd>
        <dt className="text-muted-foreground">建號</dt>
        <dd>{anchorSummary(group.anchor)}</dd>
        <dt className="text-muted-foreground">{SOURCE_FIELD_LABEL}</dt>
        <dd>
          {group.source && source ? (
            <Link href={sourceHref(group.source)} className="underline-offset-2 hover:underline">
              {source}
            </Link>
          ) : (
            '自己登錄'
          )}
        </dd>
      </dl>

      <section>
        <h2 className="mb-2 flex items-center gap-2 text-sm font-medium">
          租賃單位<span className="text-muted-foreground tabular-nums">{units.length}</span>
        </h2>
        {stage === 'ownership_changed' && <p className="mb-2 text-xs text-muted-foreground">所有權登記已變更，這個物件唯讀，只能封存。</p>}
        <ul className="divide-y rounded-lg border">
          {units.map((unit) => (
            <li key={unit.id} className="space-y-2 px-4 py-3">
              <div className="flex items-center gap-3 text-sm">
                <Link href={`/properties/${unit.id}`} className="min-w-0 flex-1 truncate font-medium underline-offset-2 hover:underline">
                  {unit.name}
                </Link>
                {unit.archived_at && <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">已封存</span>}
                {unit.source && (
                  <Link href={sourceHref(unit.source)} className="shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground underline-offset-2 hover:underline">
                    {sourceTagText(unit.source)}
                  </Link>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="font-mono">{unit.unit?.display_code ?? '—'}</span>
                <span>{unit.unit ? unitShortText(unit.unit) : '—'}</span>
                <span>{unit.type}</span>
                <span className="tabular-nums">{unit.size != null ? `${unit.size} 坪` : '—'}</span>
                <span className="tabular-nums text-foreground">{unit.default_rent != null ? `$${unit.default_rent.toLocaleString('en-US')}` : '—'}</span>
                {unit.equipment.length > 0 && <span className="min-w-0 truncate">{unit.equipment.map(formatEquipmentItem).join('、')}</span>}
              </div>
              <UnitActions group={group} unit={unit} onEdit={onEdit} onChanged={onChanged} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function UnitActions({
  group,
  unit,
  onEdit,
  onChanged,
}: {
  group: PropertyGroup;
  unit: PropertyGroupUnit;
  onEdit: (unit: PropertyGroupUnit) => void;
  onChanged: () => void;
}) {
  if (unit.archived_at) return <p className="text-xs text-muted-foreground">已封存，唯讀</p>;
  if (group.stage === 'ownership_changed') {
    return (
      <div className="pt-1">
        <ArchivePropertyButton id={unit.id} name={unit.name} variant="default" onArchived={onChanged} />
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {group.stage === 'property' && <CreateCaseMenu propertyId={unit.id} name={unit.name} requestId={masterLeaseRequestId(unit.source)} />}
      {isSourceLocked(unit.source) ? (
        <span className="text-xs text-muted-foreground">{SOURCE_LOCKED_NOTE}</span>
      ) : (
        <>
          <Button variant="outline" size="sm" onClick={() => onEdit(unit)} aria-label={`編輯${unit.name}`}>
            <Pencil />
            編輯
          </Button>
          <ArchivePropertyButton id={unit.id} name={unit.name} variant="default" onArchived={onChanged} />
        </>
      )}
    </div>
  );
}

type Lookup = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; kinds: PropertyCaseKind[] } | { state: 'failed' };

/** 建立案件的選單。種類不預先查，打開才查，查過的結果留著；失敗時下次打開再查（和物件詳情的 CreateCaseEntry 相同）。 */
function CreateCaseMenu({ propertyId, name, requestId }: { propertyId: string; name: string; requestId?: string }) {
  const router = useRouter();
  const [lookup, setLookup] = useState<Lookup>({ state: 'idle' });
  const load = async () => {
    setLookup({ state: 'loading' });
    try {
      const res = await fetch(`/api/properties/${propertyId}`);
      const json = await res.json();
      if (!res.ok) throw new Error('lookup failed');
      setLookup({ state: 'ready', kinds: orderedCaseKinds(json.data?.available_case_kinds ?? []) });
    } catch {
      setLookup({ state: 'failed' });
    }
  };
  return (
    <DropdownMenu onOpenChange={(open) => open && (lookup.state === 'idle' || lookup.state === 'failed') && void load()}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" aria-label={`為${name}建立案件`}>
          建立案件
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        {lookup.state === 'ready' ? (
          lookup.kinds.length > 0 ? (
            lookup.kinds.map((kind) => (
              <DropdownMenuItem key={kind} onSelect={() => router.push(newCaseHref(propertyId, kind, requestId))}>
                {createCaseLabel(kind)}
              </DropdownMenuItem>
            ))
          ) : (
            <DropdownMenuItem disabled>目前沒有可建立的案件種類</DropdownMenuItem>
          )
        ) : lookup.state === 'failed' ? (
          <DropdownMenuItem disabled>查詢失敗，請再打開一次</DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled>查詢中…</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
