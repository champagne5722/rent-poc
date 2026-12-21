'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { businessOptions, chooseSource, type BusinessContext, creationPermissionNotice, mandateSources, masterLeaseSources, sourceKeyOf as keyOf, type MandateSource, type RequestLite } from '@/lib/case-create/businesses';
import { assetChoices, submitNewCase, type AssetChoice, type PropertyGroupLite } from '@/lib/case-create/submit';
import { isRequestSourcedKind, type NewCaseKind } from '@/lib/property-case-entry';
import CreateCaseForm, { type BlockedNotice, type RequestSourceView } from './CreateCaseForm';

// 建立案件的對話框（#946 租賃、#947 包租與轉租、#948 委託管理與委託租賃）。三個入口共用：資產列表的列選單、資產詳情的動作、案件列表頁首。
// 送出打 POST /api/contracts，案件與第一份合約草稿同一個動作建出，成功後導到新版文件頁（/contracts/<id>）。
// 包租必須有已接受的住宅包租申請：沒有申請時不列包租。轉租必須連到生效且簽完的包租案件：沒有時列出轉租並寫明原因。
// 委託管理與委託租賃必須有已接受的對應申請涵蓋這件資產：沒有時列出並寫明原因與去處。委託人、受託人與標的由申請帶入，這裡不讓使用者改。
// 資產沒有核對時，建立前就寫出原因與去處，按鈕停用；伺服端仍會再檢查，被擋下時顯示伺服端的原因。

export const NEW_CASE_TITLE = '新增案件';
/** 同一個動作在所有入口、對話框與按鈕的字樣：「新增」加案件種類名稱，例如「新增租賃案件」。 */
export const newCaseLabel = (kindLabel: string) => `新增${kindLabel}`;

export interface CreateCaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 資產已知。沒帶時讓使用者從自己的資產選。 */
  asset?: { id: string; title: string };
  /** 打開時先選的案件種類。沒帶是租賃。 */
  initialKind?: NewCaseKind;
  /** 打開時先選的來源申請（包租、委託管理、委託租賃）。 */
  initialRequestId?: string;
  /** 這個成員能不能建立案件。唯讀成員是 false：對話框寫出權限不足，按鈕停用（#1249）。沒給時當作可以，送出時伺服端仍會檢查。 */
  canCreate?: boolean;
  /** 已經有進行中的同種案件的租賃單位編號。預設帶入的來源跳過這些單位（#1249）。入口沒有資產資料（案件列表）時不給。 */
  occupiedUnitIds?: { management?: readonly string[]; letting_mandate?: readonly string[] };
}

const dateOf = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : null);

export default function CreateCaseDialog({ open, onOpenChange, asset, initialKind = 'lease', initialRequestId, canCreate, occupiedUnitIds }: CreateCaseDialogProps) {
  const router = useRouter();
  const [choices, setChoices] = useState<AssetChoice[] | null>(null);
  const [requests, setRequests] = useState<RequestLite[] | null>(null);
  // 申請清單讀失敗時，委託管理與委託租賃不能說「沒有申請」，要說讀不到
  const [requestsFailed, setRequestsFailed] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 資產清單讀失敗時不記住：下次打開再讀一次
  const [choicesFailed, setChoicesFailed] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [kind, setKind] = useState<NewCaseKind>(initialKind);
  const [sourceKey, setSourceKey] = useState('');
  const [kindsOf, setKindsOf] = useState<{ id: string; kinds: string[]; hostRole?: 'owner' | 'practice'; blocks?: BusinessContext['caseBlocks']; failed?: boolean } | null>(null);
  // 讀這件資產的資料失敗後重試：改變它就重讀
  const [kindsTry, setKindsTry] = useState(0);
  const [serverNotice, setServerNotice] = useState<BlockedNotice | null>(null);
  const [pending, setPending] = useState(false);

  // 每次打開都從入口指定的種類開始（在畫面更新時調整狀態，不用 effect）
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setKind(initialKind);
      setSourceKey('');
    }
  }

  // 資產清單：要選資產，或要用租賃單位對照包租申請時讀
  useEffect(() => {
    if (!open || choices !== null) return;
    let cancelled = false;
    fetch('/api/properties?group=object')
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { data?: PropertyGroupLite[]; error?: string };
        if (cancelled) return;
        if (!res.ok || !body.data) {
          if (!asset) setLoadError(body.error ?? '載入資產失敗，請關閉後再試一次');
          setChoicesFailed(true);
          setChoices([]);
        } else setChoices(assetChoices(body.data));
      })
      .catch(() => {
        if (cancelled) return;
        if (!asset) setLoadError('網路連線失敗，請檢查連線後再試');
        setChoicesFailed(true);
        setChoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, asset, choices]);

  // 申請清單：每次打開重讀，申請可能剛被接受。讀不到時當作沒有申請，租賃仍能建立
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch('/api/mandate-requests')
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { data?: RequestLite[] };
        if (cancelled) return;
        setRequestsFailed(!(res.ok && Array.isArray(body.data)));
        setRequests(res.ok && Array.isArray(body.data) ? body.data : []);
      })
      .catch(() => {
        if (cancelled) return;
        setRequestsFailed(true);
        setRequests([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const targetId = asset?.id ?? selectedId;
  const target = useMemo(() => choices?.find((c) => c.id === targetId) ?? null, [choices, targetId]);
  const unitIds = useMemo(() => (targetId ? (target?.unitIds ?? [targetId]) : null), [targetId, target]);

  // 伺服端說這件資產能建哪些案件，轉租的原因靠它
  useEffect(() => {
    if (!open || !targetId) return;
    let cancelled = false;
    fetch(`/api/properties/${encodeURIComponent(targetId)}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { data?: { available_case_kinds?: string[]; host_role?: 'owner' | 'practice'; case_blocks?: BusinessContext['caseBlocks'] } };
        if (cancelled) return;
        // HTTP 錯誤也是讀取失敗：不能當成「這件資產沒有能建的案件」（#1255）
        setKindsOf(res.ok ? { id: targetId, kinds: body.data?.available_case_kinds ?? [], hostRole: body.data?.host_role, blocks: body.data?.case_blocks } : { id: targetId, kinds: [], failed: true });
      })
      .catch(() => {
        if (!cancelled) setKindsOf({ id: targetId, kinds: [], failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [open, targetId, kindsTry]);

  const ready = choices !== null && requests !== null;
  const kindsFailed = kindsOf !== null && kindsOf.id === targetId && kindsOf.failed === true;
  const availableKinds = kindsOf && kindsOf.id === targetId && !kindsOf.failed ? kindsOf.kinds : null;
  const hostRole = kindsOf && kindsOf.id === targetId ? (kindsOf.hostRole ?? null) : null;
  const caseBlocks = kindsOf && kindsOf.id === targetId ? (kindsOf.blocks ?? null) : null;
  const options = useMemo(
    () => (ready ? businessOptions({ requests: requests ?? [], assetId: targetId || null, unitIds, availableKinds, hostRole, caseBlocks }) : businessOptions({ requests: [], assetId: null, unitIds: null, availableKinds: null }).slice(0, 1)),
    [ready, requests, targetId, unitIds, availableKinds, hostRole, caseBlocks],
  );
  const option = options.find((o) => o.kind === kind) ?? options[0]!;
  const effectiveKind = option.kind;

  const sources = useMemo<MandateSource[]>(() => {
    if (!unitIds) return [];
    if (effectiveKind === 'master_lease') return masterLeaseSources(requests ?? [], unitIds);
    if (effectiveKind === 'management' || effectiveKind === 'letting_mandate') return mandateSources(effectiveKind, requests ?? [], unitIds);
    return [];
  }, [effectiveKind, requests, unitIds]);
  const occupied = useMemo(() => new Set(effectiveKind === 'management' || effectiveKind === 'letting_mandate' ? (occupiedUnitIds?.[effectiveKind] ?? []) : []), [effectiveKind, occupiedUnitIds]);
  const source = chooseSource(sources, sourceKey, initialRequestId, occupied);
  const sourceViews: RequestSourceView[] = sources.map((s) => {
    const date = `${dateOf((requests ?? []).find((r) => r.id === s.requestId)?.accepted_at) ?? '已'} 接受`;
    return { key: keyOf(s), unitCount: s.unitCount, ...(s.unitName ? { unitName: s.unitName } : {}), label: s.unitName ? `${date}・${s.unitName}` : date };
  });

  // 要選資產時，包租只列有已接受申請涵蓋的資產
  const visibleChoices = useMemo(
    () => (choices && effectiveKind === 'master_lease' ? choices.filter((c) => masterLeaseSources(requests ?? [], c.unitIds).length > 0) : choices),
    [choices, effectiveKind, requests],
  );

  // 關閉時清掉上一次的選擇與錯誤，下次打開是乾淨的
  const changeOpen = (next: boolean) => {
    if (!next) {
      setServerNotice(null);
      setLoadError(null);
      setPending(false);
      setSelectedId('');
      // 下次打開重讀申請與這件資產能建的種類，不用舊資料
      setRequests(null);
      setKindsOf(null);
      if (choicesFailed) {
        setChoices(null);
        setChoicesFailed(false);
      }
    }
    onOpenChange(next);
  };

  // 建立前就知道會被擋下的原因：轉租沒有生效的包租；要選資產時，未核對的資產
  const known = effectiveKind === 'lease' || effectiveKind === 'master_lease' ? (!asset ? (target?.blocked ?? null) : null) : null;
  const mandateLoadFailed = requestsFailed && (effectiveKind === 'management' || effectiveKind === 'letting_mandate');
  const preBlocked = creationPermissionNotice(canCreate) ?? (mandateLoadFailed ? { message: '載入申請失敗，請關閉後再試一次。' } : (option.blocked ?? known));
  const retryKinds = () => {
    setKindsOf(null);
    setKindsTry((n) => n + 1);
  };
  // 讀取中與讀取失敗都在送出前寫出來，不讓使用者看到別的原因（例如沒有生效的包租案件）
  const waitingForKinds = !!targetId && availableKinds === null && !kindsFailed;
  const kindsNotice: BlockedNotice | null = kindsFailed ? { message: '讀取這件資產的資料失敗。', retry: retryKinds } : waitingForKinds ? { message: '正在讀取這件資產的資料。', pending: true } : null;
  const notice: BlockedNotice | null = serverNotice ?? (loadError ? { message: loadError } : (kindsNotice ?? preBlocked));
  const needsSource = isRequestSourcedKind(effectiveKind) && source === null;

  const submit = async () => {
    if (!targetId || pending) return;
    setPending(true);
    setServerNotice(null);
    // 委託管理與委託租賃不綁單一物件：只送申請（與租賃單位），當事人與標的由伺服端依申請帶入
    const mandate = effectiveKind === 'management' || effectiveKind === 'letting_mandate';
    const propertyId = effectiveKind === 'master_lease' && source ? source.propertyId : targetId;
    const result = await submitNewCase(
      mandate ? { kind: effectiveKind, requestId: source?.requestId, rentalUnitId: source?.rentalUnitId } : { propertyId, kind: effectiveKind, requestId: source?.requestId },
    );
    if (result.ok) {
      router.push(result.href);
      return;
    }
    setPending(false);
    setServerNotice({ message: result.message, next: result.next });
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{NEW_CASE_TITLE}</DialogTitle>
          <DialogDescription>建立後進入合約草稿，在草稿填寫內容。</DialogDescription>
        </DialogHeader>
        <CreateCaseForm
          fixedAsset={asset}
          choices={visibleChoices}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            setServerNotice(null);
          }}
          notice={notice}
          disabled={pending}
          options={options}
          kind={effectiveKind}
          onKind={(next) => {
            setKind(next);
            setServerNotice(null);
          }}
          sources={sourceViews}
          sourceKey={source ? keyOf(source) : undefined}
          onSource={(key) => {
            setSourceKey(key);
            setServerNotice(null);
          }}
        />
        <DialogFooter>
          <DialogClose asChild>
            <Button size="sm" variant="outline">
              取消
            </Button>
          </DialogClose>
          <Button size="sm" disabled={!ready || !targetId || pending || preBlocked !== null || waitingForKinds || kindsFailed || needsSource} onClick={() => void submit()}>
            {pending ? '新增中' : newCaseLabel(option.label)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
