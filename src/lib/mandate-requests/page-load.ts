import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { requestContext } from '../current-request-context';
import { getFileStore } from '../file-store';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { listPropertyGroups } from '../properties';
import { unitShortText } from '../properties/unit-display';
import { getMyRegistration } from '../practice-entities/applicant';
import { getProxyRequest, listProxyRequests, type ProxyRequestView } from '../proxy-requests/repository';
import { listOrgEmployments } from '../practitioners/applicant';
import { toDbContext, Unauthenticated } from '../request-context';
import type {
  MandateManagerCandidate,
  MandateRequestKind,
  MandateRequestLinkView,
  OwnerMandateRequest,
  OwnerRequestConsentUnit,
  PracticeMandateRequest,
  PracticeRequestCase,
  PracticeRequestPrincipal,
  PracticeRequestUnitMark,
  OwnerUnitOptions,
  PropertyGroup,
} from '../types';
import { isWellFormedRequestCode } from './code';
import { deleteTranscriptFiles } from './files';
import { listManagerCandidates } from './decision-repository';
import { getOwnerRequest, getRequestMandatorCaseId, isOwnerRequestContractSent, listOwnerRequests, listUnitOptions } from './owner-repository';
import {
  loadRequestCases,
  loadRequestManagerCertificate,
  loadRequestPrincipal,
  loadRequestUnitMarks,
  requestHasPrincipalData,
} from './practice-detail-data';
import { expireMandateRequests, getLinkView, getPracticeRequest, listPracticeRequests } from './repository';
import { requestKindsFor } from './view';

// 申請畫面的資料載入（MIL-206 畫面段）。頁面在 server component 呼叫它，client component 只管互動。
// 讀的資料與 route 相同（GET /api/mandate-requests、GET /api/mandate-requests/[id]），權限檢查也相同（request.read）。
// 沒登入時丟 Unauthenticated，由頁面導向登入。只給 server component 用；route handler 走 inOrgTxAs。
// 這個檔案沒有任何寫入屋主資料的動作。業者讀列表時順手清掉失效申請，與 GET /api/mandate-requests 相同。

export type RequestListLoad =
  // proxyRequests：業者自己的代辦申請（MIL-258）。它們也在 requests 裡，列表用這份資料加標記與階段
  | { kind: 'practice'; requests: PracticeMandateRequest[]; creatableKinds: MandateRequestKind[]; proxyRequests: ProxyRequestView[] }
  | { kind: 'owner'; requests: OwnerMandateRequest[] }
  // 不是業者或屋主的組織，或身分沒有查看申請的權限
  | { kind: 'forbidden' };

export async function loadRequestList(): Promise<RequestListLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org' || (rc.orgKind !== 'practice' && rc.orgKind !== 'owner')) return { kind: 'forbidden' };
  const now = new Date();
  let expiredKeys: string[] = [];
  try {
    const result = await withTx(toDbContext(rc), async (tx): Promise<RequestListLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'request.read', { type: 'org' });
      if (rc.orgKind === 'owner') return { kind: 'owner', requests: await listOwnerRequests(tx, now) };
      expiredKeys = await expireMandateRequests(tx, now);
      const registration = await getMyRegistration(tx);
      const verified = (registration?.licenses ?? []).filter((l) => l.state === 'verified').map((l) => l.kind);
      await authorize(tx, 'proxy_request.read', { type: 'org' });
      return {
        kind: 'practice',
        requests: await listPracticeRequests(tx, now),
        creatableKinds: requestKindsFor(verified),
        proxyRequests: await listProxyRequests(tx, now),
      };
    });
    await deleteTranscriptFiles(getFileStore('general'), expiredKeys);
    return result;
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}

export type CreatableKindsLoad = { kind: 'ok'; creatableKinds: MandateRequestKind[] } | { kind: 'forbidden' };

/** 產生連結頁用：目前業者組織已驗證的業別能產生哪些種類。只有業者組織能產生。 */
export async function loadCreatableKinds(): Promise<CreatableKindsLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org' || rc.orgKind !== 'practice') return { kind: 'forbidden' };
  try {
    return await withTx(toDbContext(rc), async (tx): Promise<CreatableKindsLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'request.create', { type: 'org' });
      const registration = await getMyRegistration(tx);
      const verified = (registration?.licenses ?? []).filter((l) => l.state === 'verified').map((l) => l.kind);
      return { kind: 'ok', creatableKinds: requestKindsFor(verified) };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}

export type RequestDetailLoad =
  | {
      kind: 'practice';
      request: PracticeMandateRequest;
      /** 目前身分是組織管理員：只有管理員能接受、不接受與結束。其他角色畫面只顯示說明。 */
      isAdmin: boolean;
      /** 身分能擬約（admin 與 staff，動作 contract.draft_send）。viewer 畫面不放擬約的按鈕。 */
      canDraft: boolean;
      /** 身分能重新產生連結（admin 與 staff，動作 request.reissue_link，GitHub #253）。viewer 畫面不放按鈕。 */
      canReissueLink: boolean;
      /** 接受時能指派的管理人員。只有管理員、而且申請待業者接受時才讀，否則是空陣列。 */
      candidates: MandateManagerCandidate[];
      /** 已接受的申請指派的管理人員姓名。沒有或任職已不在清單時是 null。 */
      managerName: string | null;
      /** 已接受的申請指派的管理人員的證書字號。沒有或申請已失效時是 null。 */
      managerCertificateNo: string | null;
      /** 每個租賃單位的建號與委託人的權利範圍（MIL-210 畫面段）。申請已接受或已完成才讀。 */
      unitMarks: PracticeRequestUnitMark[];
      /** 委託人（MIL-210 畫面段）。只有 admin、staff，而且申請已接受或已完成才讀。 */
      principal: PracticeRequestPrincipal;
      /** 業者組織自己主辦、來源是這份申請的案件。 */
      cases: PracticeRequestCase[];
    }
  | {
      kind: 'owner';
      request: OwnerMandateRequest;
      /** 租賃單位的選單與每個單位的狀態（MIL-224）。只有能送出的能選，其餘列出並說明原因。 */
      options: OwnerUnitOptions;
      /** 屋主端結束申請限 admin 與 staff（動作 request.end）。 */
      canEnd: boolean;
      /** 業者建立的委託管理案件（MIL-252）。還沒建立、沒有讀取案件的權限或申請不是委託管理申請時是 null。 */
      caseId: string | null;
      /** 補共有人同意書的租賃單位（MIL-227 畫面段丙）。申請已接受、已完成或已結束才讀，其餘是空陣列。 */
      consentUnits: OwnerRequestConsentUnit[];
      /** 業者已送出合約。送出後申請仍是已接受，但不能再上傳共有人同意書，畫面只讀。 */
      contractSent: boolean;
    }
  // 業者自己的代辦申請，階段還沒到「已送出」（MIL-263 段一）：頁面導向進度頁 /requests/proxy/<id>。舊頁不認得代辦階段。
  | { kind: 'proxy'; id: string }
  // 不是自己的申請、不存在、或 ID 格式不合：回應相同，畫面顯示同一個「找不到」
  | { kind: 'not_found' }
  | { kind: 'forbidden' };

/** 申請送出的租賃單位，對到各自的物件與地址。找不到的單位略過，順序依申請的單位順序。 */
export function requestConsentUnits(groups: readonly PropertyGroup[], unitIds: readonly string[]): OwnerRequestConsentUnit[] {
  const found = new Map<string, OwnerRequestConsentUnit>();
  for (const group of groups) {
    for (const unit of group.units) {
      found.set(unit.rental_unit_id, {
        unitId: unit.rental_unit_id,
        propertyId: unit.id,
        label: unit.unit ? `${group.address}（${unitShortText(unit.unit)}）` : group.address,
      });
    }
  }
  return unitIds.flatMap((id) => found.get(id) ?? []);
}

export async function loadRequestDetail(id: string): Promise<RequestDetailLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org' || (rc.orgKind !== 'practice' && rc.orgKind !== 'owner')) return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  const now = new Date();
  try {
    return await withTx(toDbContext(rc), async (tx): Promise<RequestDetailLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'request.read', { type: 'org' });
      if (rc.orgKind === 'owner') {
        const request = await getOwnerRequest(tx, id, now);
        if (!request) return { kind: 'not_found' };
        // 租賃單位的選單：屋主自己登錄的租賃單位與狀態，只有物件已成立而且自己的節點已核對的能選（MIL-224）。
        // 要有物件讀取權限，沒有時當作沒有物件
        let options: OwnerUnitOptions = { groups: [], states: {} };
        try {
          await authorize(tx, 'property.read', { type: 'org' });
          options = await listUnitOptions(tx);
        } catch (error) {
          if (!(error instanceof Forbidden)) throw error;
        }
        // 業者建立案件後，申請頁顯示案件連結（MIL-252）。要有案件列表的權限（case.list），沒有時當作沒有案件
        let caseId: string | null = null;
        if (request.kind === 'management' && (request.status === 'accepted' || request.status === 'completed')) {
          try {
            await authorize(tx, 'case.list', { type: 'org' });
            caseId = await getRequestMandatorCaseId(tx, id);
          } catch (error) {
            if (!(error instanceof Forbidden)) throw error;
          }
        }
        // 共有人同意書的面板要每個單位所在的物件與地址。不依選單的狀態列（送出後的單位可能不在選單裡）
        let consentUnits: OwnerRequestConsentUnit[] = [];
        if (['accepted', 'completed', 'ended'].includes(request.status) && request.unit_ids.length > 0) {
          try {
            await authorize(tx, 'property.read', { type: 'org' });
            consentUnits = requestConsentUnits(await listPropertyGroups(tx, { scope: 'all' }), request.unit_ids);
          } catch (error) {
            if (!(error instanceof Forbidden)) throw error;
          }
        }
        const contractSent = request.status === 'accepted' ? await isOwnerRequestContractSent(tx, id, now) : false;
        return { kind: 'owner', request, options, canEnd: rc.role !== 'viewer', caseId, consentUnits, contractSent };
      }
      // 代辦申請在待屋主確認、核對中與核對未通過時導向進度頁。已送出之後進入一般的業者接受流程，舊頁是對的。
      // getProxyRequest 只回自己組織的代辦申請，所以這裡不新增可讀的資料，也不透露別的組織有沒有這份申請
      // 動作表上 proxy_request.read 與 request.read 的角色相同（都是全部角色）。萬一沒有權限，當作不是代辦申請，照舊頁處理
      try {
        await authorize(tx, 'proxy_request.read', { type: 'org' });
        const proxy = await getProxyRequest(tx, id, now);
        if (proxy && proxy.stage !== 'submitted') return { kind: 'proxy', id };
      } catch (error) {
        if (!(error instanceof Forbidden)) throw error;
      }
      const request = await getPracticeRequest(tx, id, now);
      if (!request) return { kind: 'not_found' };
      const isAdmin = rc.role === 'admin';
      let candidates: MandateManagerCandidate[] = [];
      if (isAdmin && request.status === 'pending_practice') {
        await authorize(tx, 'request.manager_candidates', { type: 'org' });
        candidates = await listManagerCandidates(tx, now, request.kind);
      }
      let managerName: string | null = null;
      if (request.manager_employment_id) {
        const employments = await listOrgEmployments(tx);
        managerName = employments.find((employment) => employment.id === request.manager_employment_id)?.displayName ?? null;
      }
      const hasData = requestHasPrincipalData(request.status);
      const unitMarks = hasData ? await loadRequestUnitMarks(tx, id) : [];
      const managerCertificateNo = request.manager_employment_id && hasData ? await loadRequestManagerCertificate(tx, id) : null;
      const principal = await loadRequestPrincipal(tx, id, { role: rc.role, status: request.status });
      const cases = hasData ? await loadRequestCases(tx, id) : [];
      return { kind: 'practice', request, isAdmin, canDraft: rc.role !== 'viewer', canReissueLink: rc.role !== 'viewer', candidates, managerName, managerCertificateNo, unitMarks, principal, cases };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}

/**
 * 連結頁（登入前就能開）的狀態：
 * - invalid：所有無效的原因都是這一種，畫面完全相同。
 * - anonymous：還沒登入。
 * - no_identity：登入了但帳號還沒有任何身分，畫面請他填屋主名稱。
 * - owner：屋主組織，畫面自動綁定。
 * - not_owner：業者、平台或其他類型的身分。連結頁的資料與登入前相同，另外說明要改用屋主帳號。
 * 連結頁只帶業者的名稱、統編、已驗證的業別與申請的種類，不帶任何物件資料。
 */
export type LinkPageLoad =
  | { kind: 'invalid' }
  | { kind: 'anonymous' | 'no_identity' | 'owner' | 'not_owner'; view: MandateRequestLinkView };

export async function loadLinkPage(code: string): Promise<LinkPageLoad> {
  if (!isWellFormedRequestCode(code)) return { kind: 'invalid' };
  const now = new Date();
  let kind: 'anonymous' | 'no_identity' | 'owner' | 'not_owner' = 'anonymous';
  let ctx: Parameters<typeof withTx>[0] = { kind: 'control' };
  try {
    const rc = await requestContext();
    if (rc.kind === 'org' && rc.orgKind === 'owner') {
      kind = 'owner';
      ctx = toDbContext(rc);
    } else {
      // 業者與平台的組織當作登入前處理（與 GET /api/mandate-requests/link/[code] 相同），看不出綁定與否
      kind = 'not_owner';
      if (rc.kind === 'org') ctx = { kind: 'control' };
    }
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    if (error.reason === 'no_identity') kind = 'no_identity';
  }
  const view = await withTx(ctx, (tx) => getLinkView(tx, code, now));
  return view ? { kind, view } : { kind: 'invalid' };
}
