import { createAccount, type Account } from '../../../auth/account-service';
import { PLATFORM_OPERATOR_EMAILS_ENV } from '../../../auth/config';
import { currentNotice, NOTICE_CATALOG } from '../../../consent';
import { getFileStore } from '../../../file-store';
import { acceptInvitation, pendingInvitationsFor } from '../../../orgs/invitations';
import { inviteMember } from '../../../orgs/members';
import { createOwnerOrg, createPracticeOrg } from '../../../orgs/onboarding';
import { withTx } from '../../../pg/database';
import { addOpsStaff, ensureOpsDepartment, ensureOpsRole } from '../../../ops-rbac/store';
import { getMyRegistration } from '../../../practice-entities/applicant';
import { listQueue } from '../../../practice-entities/desk';
import { recordCheckFlow, submitLicenseFlow, type SubmitActor } from '../../../practice-entities/flows';
import { deskTicket } from '../../../practice-entities/ticket';
import { getMyPractitioner, recordConsentFlow, recordCredentialCheckFlow, registerCertificateFlow } from '../../../practitioners';
import { REGISTRATION_APPROVED, REQUIRED_BUSINESS_ITEM_CODE, type LicenseKind } from '../../../registry-rules';
import { createOrgFor, flowDepsOf, operatorRunsOf } from './support';
import type { AccountEmail } from '../codes';
import { addDays, type SpecDate } from '../dates';
import type { Capability, OrgRec, PractitionerKind } from '../organizations';
import { ORGANIZATIONS } from '../organizations';
import { accountOf, orgOf, record, type OrgHandle, type SeedCtx } from './ctx';

// 建立順序的前五步：營運端帳號、使用者帳號、組織、成員、業別與執業人員的核對（build-order.ts）。
// 全部走正式的函式：建帳號、建組織、邀請與接受、業別證明、證書登錄與營運者核對。

const CAPABILITY_LICENSE: Record<Capability, LicenseKind> = {
  rental_management: 'management',
  master_lease_business: 'master_lease',
  brokerage: 'brokerage',
};

const CERTIFICATE_KIND: Record<PractitionerKind, 'rental_housing_manager' | 'real_estate_broker' | 'real_estate_sales_agent'> = {
  rental_manager: 'rental_housing_manager',
  broker: 'real_estate_broker',
  sales_agent: 'real_estate_sales_agent',
};

const EVIDENCE_PDF = (text: string) => new TextEncoder().encode(`%PDF-1.7\n${text}`);

/** 示範資料用的帳號是否由別的流程建立：代辦帳號由代辦申請建立，營運端帳號另有一步。 */
function isOperatorEmail(ctx: SeedCtx, email: string): boolean {
  return ctx.data.accounts.some((a) => a.email === email && 'operator' in a && a.operator);
}

export async function seedOperators(ctx: SeedCtx): Promise<void> {
  const operators = ctx.data.accounts.filter((a) => 'operator' in a && a.operator);
  const emails = operators.map((a) => a.email);
  // 營運者的成員資格由帳號第一次建立時的環境變數決定：名單只放這幾個帳號
  const list = [ctx.deps.env?.[PLATFORM_OPERATOR_EMAILS_ENV], ...emails].filter(Boolean).join(',');
  let first = true;
  for (const email of emails) {
    const existed = await partyExists(email);
    const account = await withTx({ kind: 'control' }, async (tx) => {
      const { provisionAccount } = await import('../../../auth/account-service');
      return provisionAccount(tx, { email, now: ctx.now, env: { [PLATFORM_OPERATOR_EMAILS_ENV]: list } });
    });
    ctx.accounts.set(email as AccountEmail, account);
    if (first) {
      ctx.operator = { account, runs: operatorRunsOf(account.userId) };
      first = false;
    }
    record(ctx, `營運端帳號：${email}`, !existed);
  }
  await seedOpsStaff(ctx);
}

const OPS_ROLE_NAME = { reviewer: '審核人員', review_lead: '審核主管', support: '客服人員', sysadmin: '系統管理員' } as const;

/** 營運端的部門與角色：員工放進規格的部門與角色（預設的部門與角色 migration 已建好，這裡只認名稱）。建立時間是 60 天前。 */
export async function seedOpsStaff(ctx: SeedCtx): Promise<void> {
  const at = new Date(ctx.now.getTime() - 60 * 86_400_000);
  for (const rec of ctx.data.accounts) {
    if (!('operator' in rec) || !rec.operator) continue;
    const account = ctx.accounts.get(rec.email);
    if (!account) continue;
    // 已經是營運端員工就不再呼叫寫入函式：它們帶時間的寫入每次都在稽核鏈記一筆 demo_seed.write，重跑會留下沒有資料變動的稽核事件（#1091）
    const had = await withTx({ kind: 'control' }, async (tx) => (await tx.query('SELECT 1 FROM control.ops_staff WHERE user_id = $1', [account.userId])).rows.length > 0);
    if (had) {
      record(ctx, `營運端員工：${rec.operator.dept} ${OPS_ROLE_NAME[rec.operator.role]}`, false);
      continue;
    }
    const created = await withTx({ kind: 'control' }, async (tx) => {
      const departmentId = await ensureOpsDepartment(tx, { name: rec.operator.dept }, at);
      const roleId = await ensureOpsRole(tx, { name: OPS_ROLE_NAME[rec.operator.role], functionUnits: [] }, at);
      await addOpsStaff(tx, { userId: account.userId, departmentId, roleIds: [roleId] }, at);
      return true;
    });
    record(ctx, `營運端員工：${rec.operator.dept} ${OPS_ROLE_NAME[rec.operator.role]}`, created);
  }
}

async function partyExists(email: string): Promise<boolean> {
  return withTx({ kind: 'control' }, async (tx) => (await tx.query('SELECT 1 FROM control.parties WHERE email = $1', [email])).rows.length > 0);
}

export async function seedAccounts(ctx: SeedCtx): Promise<void> {
  for (const rec of ctx.data.accounts) {
    if (isOperatorEmail(ctx, rec.email) || !rec.canLogin) continue;
    const existed = await partyExists(rec.email);
    const account = await withTx({ kind: 'control' }, async (tx) => (await createAccount(tx, { email: rec.email, now: ctx.now })).account);
    ctx.accounts.set(rec.email, account);
    record(ctx, `帳號：${rec.email}`, !existed);
  }
}

async function findOrgId(name: string): Promise<string | null> {
  return withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [name])).rows[0]?.id ?? null);
}

function adminOf(ctx: SeedCtx, org: OrgRec): Account {
  const rec = ctx.data.accounts.find((a) => a.memberships.some((m) => m.org === org.code && m.role === 'admin'));
  if (!rec) throw new Error(`組織沒有管理員：${org.code}`);
  return accountOf(ctx, rec.email);
}

export async function seedOrganizations(ctx: SeedCtx): Promise<void> {
  for (const org of ctx.data.organizations) {
    // 平台組織與代辦帳號的組織不在這裡建
    if (org.side === 'platform' || 'proxyCreatedBy' in org) continue;
    const admin = adminOf(ctx, org);
    let orgId = await findOrgId(org.name);
    const existed = orgId !== null;
    if (!existed) {
      await createOrgFor(admin, ctx.now, (token) =>
        org.side === 'owner'
          ? createOwnerOrg(token, { name: org.name }, { now: ctx.now })
          : createPracticeOrg(
              token,
              {
                name: org.name,
                taxId: org.taxId,
                // 代管與包租業別必須由公司登錄（業別規則），所以合夥商號也以公司型態登錄
                entityType: 'company',
                kinds: org.capabilities.map((c) => CAPABILITY_LICENSE[c]),
              },
              { now: ctx.now },
            ),
      );
      orgId = await findOrgId(org.name);
    }
    if (!orgId) throw new Error(`建不出組織：${org.name}`);
    const handle: OrgHandle = { orgId, admin };
    ctx.orgs.set(org.code, handle);
    if (org.side === 'owner') {
      const { assignOrgForm } = await import('../../../org-form/test-kit');
      await withTx({ kind: 'org', orgId, partyId: admin.partyId }, (tx) => assignOrgForm(tx, org.form));
    }
    record(ctx, `組織：${org.name}`, !existed);
  }
}

const ROLE_OF: Record<'admin' | 'staff' | 'readonly', 'admin' | 'staff' | 'viewer'> = { admin: 'admin', staff: 'staff', readonly: 'viewer' };

export async function seedMemberships(ctx: SeedCtx): Promise<void> {
  for (const rec of ctx.data.accounts) {
    if (!rec.canLogin) continue;
    const account = accountOf(ctx, rec.email);
    for (const m of rec.memberships) {
      if (m.role === 'admin') continue;
      const org = orgOf(ctx, m.org);
      const isMember = await withTx({ kind: 'control' }, async (tx) =>
        (await tx.query('SELECT 1 FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [org.orgId, account.userId])).rows.length > 0,
      );
      if (!isMember) {
        const invited = await withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, (tx) =>
          inviteMember(tx, { orgId: org.orgId, userId: org.admin.userId, role: 'admin' }, { email: rec.email, role: ROLE_OF[m.role], now: ctx.now }),
        );
        if (invited.status !== 'invited' && invited.status !== 'already_invited') throw new Error(`邀請 ${rec.email} 加入 ${m.org} 失敗：${invited.status}`);
        const pending = (await withTx({ kind: 'control' }, (tx) => pendingInvitationsFor(tx, rec.email))).filter((i) => i.orgId === org.orgId);
        for (const invitation of pending) {
          await withTx({ kind: 'org', orgId: org.orgId, partyId: account.partyId, membership: 'joining' }, (tx) => acceptInvitation(tx, { invitation, userId: account.userId, now: ctx.now }));
        }
      }
      record(ctx, `成員：${rec.email} 在 ${m.org}`, !isMember);
    }
  }
}

/** 部署時用環境變數指定的登入帳號：各自加入一個示範組織當管理員，讓部署的人用自己的 email 登入就看得到示範資料。 */
export const DEMO_LOGIN_ENV: ReadonlyArray<{ env: string; org: OrgRec['code']; label: string }> = [
  { env: 'DEMO_SEED_OWNER_EMAIL', org: 'OW-LIN', label: '屋主（林小姐）' },
  { env: 'DEMO_SEED_MANAGER_EMAIL', org: 'A', label: '代管業者（安家）' },
  { env: 'DEMO_SEED_MASTER_LESSOR_EMAIL', org: 'B', label: '包租業者（好室）' },
];

export async function seedDemoLogins(ctx: SeedCtx): Promise<void> {
  for (const { env, org: code, label } of DEMO_LOGIN_ENV) {
    const raw = ctx.deps.env?.[env]?.trim();
    if (!raw) continue;
    const email = raw.toLowerCase();
    const org = orgOf(ctx, code);
    const existed = await partyExists(email);
    const account = await withTx({ kind: 'control' }, async (tx) => (await createAccount(tx, { email, now: ctx.now })).account);
    const isMember = await withTx({ kind: 'control' }, async (tx) =>
      (await tx.query('SELECT 1 FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [org.orgId, account.userId])).rows.length > 0,
    );
    if (!isMember) {
      const invited = await withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, (tx) =>
        inviteMember(tx, { orgId: org.orgId, userId: org.admin.userId, role: 'admin' }, { email, role: 'admin', now: ctx.now }),
      );
      if (invited.status !== 'invited' && invited.status !== 'already_invited') throw new Error(`邀請登入帳號加入 ${code} 失敗：${invited.status}`);
      const pending = (await withTx({ kind: 'control' }, (tx) => pendingInvitationsFor(tx, email))).filter((i) => i.orgId === org.orgId);
      for (const invitation of pending) {
        await withTx({ kind: 'org', orgId: org.orgId, partyId: account.partyId, membership: 'joining' }, (tx) => acceptInvitation(tx, { invitation, userId: account.userId, now: ctx.now }));
      }
    }
    // 不把 email 寫進輸出：步驟名稱只放角色
    record(ctx, `部署指定的登入帳號：${label}`, !existed || !isMember);
  }
}

/** 業別證明的文件字號：每家組織、每個業別各一個，值是明顯的示範字號。 */
function permitNoOf(org: Pick<OrgRec, 'code'>, kind: LicenseKind): string {
  const nn = String(ORGANIZATIONS.findIndex((o) => o.code === org.code) + 1).padStart(4, '0');
  const name = kind === 'management' ? '代管' : kind === 'master_lease' ? '包租' : '經紀';
  return `示範${name}字第 ${nn} 號`;
}

export async function ensureLicenseVerified(ctx: SeedCtx, org: Pick<OrgRec, 'code' | 'taxId'>, kind: LicenseKind, orgHandle?: OrgHandle): Promise<boolean> {
  const handle = orgHandle ?? orgOf(ctx, org.code);
  const operator = ctx.operator!;
  const flowDeps = flowDepsOf({ now: ctx.now, store: ctx.deps.store, mailer: ctx.deps.mailer });
  const orgCtx = { kind: 'org', orgId: handle.orgId, partyId: handle.admin.partyId } as const;
  const licenseOf = async () => (await withTx(orgCtx, (tx) => getMyRegistration(tx)))?.licenses.find((l) => l.kind === kind) ?? null;
  const before = await licenseOf();
  if (before?.state === 'verified') return false;
  if (before?.phase !== 'awaiting_review') {
    const actor: SubmitActor = { orgId: handle.orgId, hasPracticeEntity: true, role: 'admin', userId: handle.admin.userId, partyId: handle.admin.partyId };
    const submitted = await submitLicenseFlow(
      actor,
      { kind, permitNo: permitNoOf(org, kind), files: [{ fileName: '示範業別證明.pdf', contentType: 'application/pdf', bytes: EVIDENCE_PDF('示範資料，不是真實的業別證明。') }] },
      flowDeps,
    );
    if (submitted.status !== 'submitted') throw new Error(`${org.code} ${kind} 業別證明送出失敗：${submitted.status}`);
  }
  const items = await operator.runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', ctx.now));
  const item = items.find((i) => i.type === 'license' && i.summary.taxId === org.taxId && i.summary.kind === kind);
  if (!item) throw new Error(`${org.code} ${kind}：找不到待核對的審核項目`);
  const checked = await recordCheckFlow(
    operator.runs.platform,
    item.id,
    {
      channel: 'gcis_manual',
      querySource: '示範種子：商工登記查詢',
      note: '示範資料，種子判定相符',
      result: 'match',
      businessItemCodes: [REQUIRED_BUSINESS_ITEM_CODE[kind]],
      registrationStatus: REGISTRATION_APPROVED,
    },
    flowDeps,
  );
  if (checked.status !== 'recorded') throw new Error(`${org.code} ${kind} 核對失敗：${checked.status}`);
  return true;
}

export async function seedLicenses(ctx: SeedCtx): Promise<void> {
  for (const org of ctx.data.organizations) {
    for (const capability of org.capabilities) {
      const created = await ensureLicenseVerified(ctx, org, CAPABILITY_LICENSE[capability]);
      record(ctx, `業別核對：${org.code} ${CAPABILITY_LICENSE[capability]}`, created);
    }
  }
}

/** 證書序號：全部帳號各一個，從 900001 起，與規格帳號清單的順序一致。 */
function serialOf(ctx: SeedCtx, email: AccountEmail): string {
  const index = ctx.data.accounts.filter((a) => 'practitioner' in a && a.practitioner).findIndex((a) => a.email === email);
  return String(900001 + index);
}

function isoOf(date: SpecDate): string {
  return date;
}

export async function seedPractitioners(ctx: SeedCtx): Promise<void> {
  const operator = ctx.operator!;
  const flowDeps = flowDepsOf({ now: ctx.now, store: ctx.deps.store ?? getFileStore('general'), mailer: ctx.deps.mailer });
  const today = ctx.now.toISOString().slice(0, 10) as SpecDate;
  // 規格的歷史最早到 2023 年（P-06 的申請），執業人員的任職必須涵蓋當時，所以發證日與到職日放在 1300 天前，效期跟著發證日加 4 年
  const issuedOn = isoOf(addDays(today, -1300));
  const validUntil = isoOf(addDays(today, 160));
  for (const rec of ctx.data.accounts) {
    if (!('practitioner' in rec) || !rec.practitioner) continue;
    const practitioner = rec.practitioner;
    const account = accountOf(ctx, rec.email);
    const membership = rec.memberships[0];
    const org = orgOf(ctx, membership.org);
    const orgCtx = { kind: 'org', orgId: org.orgId, partyId: account.partyId } as const;
    const certificateKind = CERTIFICATE_KIND[practitioner.kind];
    const actor: SubmitActor = {
      orgId: org.orgId,
      hasPracticeEntity: true,
      role: membership.role === 'admin' ? 'admin' : 'staff',
      userId: account.userId,
      partyId: account.partyId,
    };
    const load = async () => {
      const mine = await withTx(orgCtx, (tx) => getMyPractitioner(tx));
      const cert = mine.certificates.find((c) => c.kind === certificateKind) ?? null;
      return { cert, employment: cert ? (mine.employments.find((e) => e.practitionerId === cert.id) ?? null) : null };
    };
    let state = await load();
    const wantEmployment = practitioner.employment === 'verified';
    if (state.cert?.state === 'verified' && (!wantEmployment || state.employment?.state === 'verified')) {
      record(ctx, `執業人員核對：${rec.email}`, false);
      continue;
    }
    if (!state.cert) {
      const consent = await recordConsentFlow(actor, { decision: 'agree', version: currentNotice(NOTICE_CATALOG, 'certificate_pii').version });
      if (consent.status !== 'recorded') throw new Error(`${rec.email} 同意告知失敗：${consent.status}`);
      const registered = await registerCertificateFlow(
        actor,
        {
          certificateKind,
          certYear: '999',
          certWord: '示範',
          certSerial: serialOf(ctx, rec.email),
          issuedOn,
          validUntil,
          startedOn: issuedOn,
          files: [{ fileName: '示範證書.pdf', contentType: 'application/pdf', bytes: EVIDENCE_PDF('示範資料，不是真實的證書。') }],
        },
        flowDeps,
      );
      if (registered.status !== 'registered') throw new Error(`${rec.email} 證書登錄失敗：${registered.status}`);
      state = await load();
    }
    const { cert, employment } = state;
    if (!cert || !employment) throw new Error(`${rec.email} 找不到證書或任職`);
    const items = await operator.runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', ctx.now));
    const check = async (type: 'certificate' | 'employment', subjectId: string, form: Record<string, unknown>) => {
      const item = items.find((i) => i.type === type && i.subjectId === subjectId);
      if (!item) throw new Error(`${rec.email} 找不到待核對的${type}項目`);
      const result = await recordCredentialCheckFlow(operator.runs.platform, item.id, { ...form, result: 'match', note: '示範資料，種子判定相符' }, flowDeps);
      if (result.status !== 'recorded') throw new Error(`${rec.email} ${type} 核對失敗：${result.status}`);
    };
    if (cert.state !== 'verified') await check('certificate', cert.id, { channel: 'resim_manual', querySource: '示範種子：resim 證書查詢', validUntil });
    // 待核對的任職（a.pm3）只核證書，任職留給營運端的審核台
    if (wantEmployment && employment.state !== 'verified') await check('employment', employment.id, { channel: 'resim_manual', querySource: '示範種子：resim 任職查詢' });
    record(ctx, `執業人員核對：${rec.email}`, true);
  }
}
