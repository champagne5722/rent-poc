'use client';

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { App as AntApp, Alert, Button, Card, Descriptions, Flex, Form, Input, Modal, Tag, Typography } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import NextStep from '@/components/page/NextStep';
import DetailPage, { DETAIL_TAB_PARAM, DetailTabs } from '@/components/page/DetailPage';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import { caseLifecycleSteps, type AsideFact } from '@/lib/workspace-aside';
import { CASE_STATE_LABELS } from '@/lib/labels/case-labels';
import ListTable from '@/components/page/ListTable';
import EmptyState from '@/components/page/EmptyState';
import type { CaseContractRow, CaseEventRecord, CaseMemberRecord } from '@/lib/case-store';
import type { CaseDetailData } from '@/lib/case-detail-load';
import { abandonPanelView } from '@/lib/case-abandon-view';
import { caseNextStep } from '@/lib/case-next-step';
import { CASE_TAB, caseTabsPlan, type CaseTabKey } from '@/lib/case-detail-tabs';
import { ownerCaseOperateLink } from '@/lib/owner-case-operate-link';
import { isTenantRelation } from '@/lib/cases';
import { caseKindLabel, eventDescription, formatTaipei, leaseBusinessTypeLabel, leasePeriodLabel, monthlyRentLabel } from '@/lib/case-display';
import { CASE_MEMBER_RELATION_LABELS } from '@/lib/labels/case-labels';
import { SETTLEMENT_TAB_LABEL } from '@/lib/labels/case-settlement-labels';
import { MASTER_LEASE_DOWNLOAD_TEXT, OWNER_NOTICE_RECORD_TEXT } from '@/lib/labels/lease-family-labels';
import { hasActionableSection, releasePanelView, showOwnerSettlement, showTerminatePanel, type MandateEndViewInput } from '@/lib/mandate-end-view';
import { masterLeaseDownloadAvailable, masterLeaseDownloadUrl, showMasterLeaseDownloadColumn } from '@/lib/master-lease-download-view';
import { shortUlid } from '@/lib/pg/ulid';
import type { ContractStatus } from '@/lib/types';
import CaseLedgerPanel from './CaseLedgerPanel';
import CaseInspectionPanel from './inspection/CaseInspectionPanel';
import CaseRepairPanel from './repairs/CaseRepairPanel';
import CaseMoveOutPanel from './inspection/CaseMoveOutPanel';
import MandatorContactPanel from './mandator-contact/MandatorContactPanel';
import CaseAbandonPanel from './case-abandon/CaseAbandonPanel';
import CaseReleasePanel from './mandate-end/CaseReleasePanel';
import MandateTerminatePanel from './mandate-end/MandateTerminatePanel';
import CaseSettlementPanel from './settlement/CaseSettlementPanel';
import SubleaseOwnerNoticePanel from './sublease-notice/SubleaseOwnerNoticePanel';
import StatusTag from './StatusTag';
import styles from './CaseDetail.module.css';

// 案件詳情（MIL-115、MIL-184、#260）：套用詳情頁版型。資料由 server component 載入後傳進來，這裡只管版面與操作。
// 由上而下：頁首（案件狀態）、至多一個提示、下一步，接著是依階段分的頂層頁籤。頁籤的清單與預設頁籤在 case-detail-tabs。
// 概況：委託人資料（屋主）、案件屬性、通知屋主、案件成員、合約，最後是危險動作（終止委託、結束此案件、放棄案件）。
// 帳務、點交（租賃是點交與修繕）、結算、事件各一個頁籤。沒有內容或沒有權限的頁籤不顯示。
// readOnly 是案件成員的唯讀版本，屋主從資產總覽進入（MIL-94）。主辦組織的管理員與業務人員另有加入共同承租人。
// 加入成員或更新 email 成功後呼叫 router.refresh()，讓 server component 重新載入資料。

// 加入共同承租人的表單 id：Modal 的送出按鈕用 form 屬性指向它，保留原生的送出按鈕
const ADD_MEMBER_FORM_ID = 'case-add-member-form';

export interface CaseDetailProps {
  caseId: string;
  detail: CaseDetailData;
  readOnly?: boolean;
  backHref: string;
  backLabel?: string;
  /** 版型：classic 是原本的詳情頁，next 是工作區加資訊區（#787，網址帶 ?ui=next 時試用）。 */
  layout?: 'classic' | 'next';
}

export default function CaseDetail(props: CaseDetailProps) {
  return (
    <AntApp>
      <CaseDetailBody {...props} />
    </AntApp>
  );
}

function CaseDetailBody({ caseId, detail, readOnly = false, backHref, backLabel = backTo(NAV_LABEL.cases), layout = 'classic' }: CaseDetailProps) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  // 加入共同承租人只有姓名與 email 兩個欄位，用 Modal
  const [addOpen, setAddOpen] = useState(false);
  const [form] = Form.useForm<{ name: string; email: string }>();
  // 更新承租人 email（MIL-121）：正在更新哪一位成員。null 表示 Modal 關閉
  const [replacing, setReplacing] = useState<CaseMemberRecord | null>(null);
  const [replacingBusy, setReplacingBusy] = useState(false);
  const [replaceForm] = Form.useForm<{ email: string }>();

  const { case: record } = detail;
  const canEdit = !readOnly && detail.isHost && detail.canManageMembers;
  const showLedger = detail.isHost || readOnly;
  // 終止委託與結束此案件（MIL-245、MIL-246、MIL-257）：顯示條件集中在 mandate-end-view。屋主頁的 readOnly 不擋這兩區，只看權限
  const endView: MandateEndViewInput = {
    caseKind: record.caseKind,
    businessType: record.businessType,
    state: record.state,
    isHost: detail.isHost,
    canTerminate: detail.canTerminate,
    canRelease: detail.canRelease,
    mandateEnded: detail.mandateEnded,
    masterLeaseRelease: detail.masterLeaseRelease,
  };
  // 前往物件（MIL-263 段二）：只給主辦組織的後台頁。屋主端（readOnly）沒有物件頁，所以不傳物件 ID
  const next = caseNextStep({
    state: record.state,
    isHost: detail.isHost,
    hasCurrentContract: Boolean(record.currentContractId),
    mandateEnded: detail.mandateEnded,
    caseKind: record.caseKind,
    businessType: record.businessType,
    propertyId: readOnly ? null : record.propertyId,
    masterLeaseRelease: detail.masterLeaseRelease,
    canTerminateMandate: showTerminatePanel(endView),
    canOperate: !readOnly,
  });
  // 案件在這一頁進入結算中時，把焦點移到結算區段的標題。第一次載入不搶焦點（MIL-263 段二）。結算頁籤沒開過時沒有標題，不移焦點
  const settlementTitleRef = useRef<HTMLSpanElement>(null);
  const previousState = useRef(record.state);
  useEffect(() => {
    if (previousState.current !== record.state && record.state === 'settling') settlementTitleRef.current?.focus();
    previousState.current = record.state;
  }, [record.state]);
  const releaseView = releasePanelView(endView);
  // 放棄案件（MIL-253）：草稿的按鈕與簽署中的順序說明。條件在 POST /abandon 再判定一次
  const abandonView = abandonPanelView({ state: record.state, isHost: detail.isHost, readOnly, canAbandon: detail.canAbandon, abandonNeedsWithdraw: detail.abandonNeedsWithdraw });
  const showMasterLeaseDownload = showMasterLeaseDownloadColumn({ caseKind: record.caseKind, isHost: detail.isHost });
  // 前往操作（MIL-268）：屋主端的唯讀頁，屋主的組織是主辦組織時，連到後台能操作的案件頁
  const operateLink = ownerCaseOperateLink({ caseId, readOnly, isHost: detail.isHost });
  const activeMembers = detail.members.filter((m) => m.validUntil === null).length;

  const addMember = async (values: { name: string; email: string }) => {
    setAdding(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      const json = await res.json();
      if (!res.ok) {
        message.error(json.error ?? '加入失敗');
        return;
      }
      message.success('已加入共同承租人');
      form.resetFields();
      setAddOpen(false);
      router.refresh();
    } finally {
      setAdding(false);
    }
  };

  const replaceEmail = async (values: { email: string }) => {
    if (!replacing) return;
    setReplacingBusy(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/members/${replacing.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: values.email }),
      });
      const json = await res.json();
      if (!res.ok) {
        message.error(json.error ?? '更新失敗');
        return;
      }
      message.success('已更新 email，舊 email 已失效');
      setReplacing(null);
      replaceForm.resetFields();
      router.refresh();
    } finally {
      setReplacingBusy(false);
    }
  };

  const businessType = leaseBusinessTypeLabel(record.caseKind, record.businessType);
  // 結算頁籤：主辦組織的可寫入版本（委託管理案件沒有結算，MIL-243），或屋主頁在代管租賃案件的委託已無效時（MIL-246）。
  // 元件自己讀 canClose，屋主只在能記錄時看到表單
  const showSettlement = (detail.isHost && !readOnly && record.caseKind !== 'management') || showOwnerSettlement(endView);
  const plan = caseTabsPlan({ caseKind: record.caseKind, state: record.state, showLedger, showSettlement, hasEvents: detail.events.length > 0 });
  const gotoLabel = next.linkToTab ? plan.tabs.find((t) => t.key === next.linkToTab)?.label : undefined;
  const gotoTab = next.linkToTab && gotoLabel ? (
    <Link href={`?${DETAIL_TAB_PARAM}=${next.linkToTab}`}>
      <Button>{`前往${gotoLabel}`}</Button>
    </Link>
  ) : null;

  const overview = (
    <>
      {/* 委託人填自己的三個欄位（MIL-212 畫面段乙）：只在屋主的委託管理案件。元件自己讀 API，不是委託人時（404）不畫任何東西 */}
      {readOnly && record.caseKind === 'management' && <MandatorContactPanel caseId={caseId} />}

      {/* 新版型的案件屬性在右側資訊區（#787），不在概況重複 */}
      {layout !== 'next' && (
        <>
      <Card size="small" title="案件屬性">
        <Descriptions
          column={2}
          size="small"
          items={[
            { key: 'kind', label: '案件種類', children: caseKindLabel(record.caseKind, record.businessType) },
            ...(businessType ? [{ key: 'type', label: '業務類型', children: businessType }] : []),
            // 委託管理案件沒有租期，不列這一列
            ...(record.caseKind === 'management' ? [] : [{ key: 'period', label: '租期', children: leasePeriodLabel(record.leaseStart, record.leaseEnd) }]),
            { key: 'rent', label: '月租金', children: monthlyRentLabel(record.monthlyRent) },
            { key: 'social', label: '社宅代管', children: record.socialHousing ? '是' : '否' },
            { key: 'org', label: '主辦', children: detail.isHost ? '本組織' : (detail.orgName ?? '—') },
            { key: 'created', label: '建立時間', children: formatTaipei(record.createdAt) },
          ]}
        />
      </Card>
        </>
      )}

      {/* 通知屋主（MIL-211 畫面段甲）：轉租案件的主辦組織。元件自己讀 API，applicable 是假或沒有權限時不畫。屋主與承租人不呼叫 */}
      {detail.isHost && record.caseKind === 'sublease' && <SubleaseOwnerNoticePanel caseId={caseId} canSend={detail.canSendOwnerNotice} canRecord={detail.canRecordOwnerNotice} />}

      {(detail.members.length > 0 || canEdit) && (
        <Card size="small" title={`案件成員 ${activeMembers}`} extra={canEdit ? <Button onClick={() => setAddOpen(true)}>加入共同承租人</Button> : undefined}>
          <ListTable<CaseMemberRecord>
            table={{
              rowKey: 'id',
              dataSource: detail.members,
              scroll: { x: 'max-content' },
              columns: [
                { title: '關係', width: 110, render: (_, m) => CASE_MEMBER_RELATION_LABELS[m.relation] },
                { title: '姓名', dataIndex: 'displayName' },
                { title: 'Email', dataIndex: 'email' },
                { title: '加入時間', width: 150, render: (_, m) => formatTaipei(m.validFrom) },
                { title: '狀態', width: 80, render: (_, m) => (m.validUntil === null ? '有效' : '已結束') },
                ...(canEdit
                  ? [
                      {
                        title: '操作',
                        width: 110,
                        fixed: 'right' as const,
                        render: (_: unknown, m: CaseMemberRecord) =>
                          m.validUntil === null && isTenantRelation(m.relation) ? (
                            <Button type="link" size="small" onClick={() => setReplacing(m)}>
                              更新 email
                            </Button>
                          ) : null,
                      },
                    ]
                  : []),
              ],
            }}
            emptyNode={<EmptyState description="沒有可顯示的成員" />}
          />
          {/* 填的是別人的資料：autocomplete 用 section 前綴，瀏覽器不把使用者自己的資料填進去 */}
          <Modal
            open={addOpen}
            title="加入共同承租人"
            onCancel={() => setAddOpen(false)}
            footer={
              <Flex justify="flex-end" gap="small">
                <Button onClick={() => setAddOpen(false)}>取消</Button>
                <Button type="primary" htmlType="submit" form={ADD_MEMBER_FORM_ID} loading={adding}>
                  加入
                </Button>
              </Flex>
            }
            destroyOnHidden
          >
            <Form id={ADD_MEMBER_FORM_ID} form={form} layout="vertical" validateTrigger="onBlur" onFinish={(values) => void addMember(values)}>
              <Form.Item name="name" label="姓名" rules={[{ required: true, message: '請填寫姓名' }]}>
                <Input autoComplete="section-cotenant name" />
              </Form.Item>
              <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email', message: '請填寫有效的 email' }]}>
                <Input type="email" inputMode="email" autoComplete="section-cotenant email" />
              </Form.Item>
            </Form>
          </Modal>
          <Modal
            open={replacing !== null}
            title={`更新${replacing ? CASE_MEMBER_RELATION_LABELS[replacing.relation] : ''}的 email`}
            okText="更新 email"
            cancelText="取消"
            confirmLoading={replacingBusy}
            onOk={() => replaceForm.submit()}
            onCancel={() => setReplacing(null)}
            destroyOnHidden
          >
            <Flex vertical gap="small">
              <Typography.Text>
                更新後，{replacing?.displayName}目前的 email 立即失去這個案件的存取權，新的 email 取得相同的關係。合約內記載的 email 不會改變。
              </Typography.Text>
              <Form form={replaceForm} layout="vertical" onFinish={(values) => void replaceEmail(values)}>
                <Form.Item name="email" label="新的 email" rules={[{ required: true, type: 'email', message: '請填寫有效的 email' }]}>
                  <Input autoComplete="off" />
                </Form.Item>
              </Form>
            </Flex>
          </Modal>
        </Card>
      )}

      {detail.contracts.length > 0 && (
        <Card size="small" title={`合約 ${detail.contracts.length}`}>
          <ListTable<CaseContractRow>
            table={{
              rowKey: 'id',
              dataSource: detail.contracts,
              columns: [
                {
                  title: 'ID 末碼',
                  width: 100,
                  render: (_, c) => (detail.isHost ? <Link href={`/contracts/${c.id}`}>{shortUlid(c.id)}</Link> : shortUlid(c.id)),
                },
                { title: '狀態', width: 110, render: (_, c) => <StatusTag kind="contract" value={c.status as ContractStatus} contractType={record.caseKind} /> },
                { title: '目前合約', width: 100, render: (_, c) => (c.isCurrent ? <Tag color="processing">目前</Tag> : '—') },
                { title: '衍生自', width: 100, render: (_, c) => (c.derivedFrom ? shortUlid(c.derivedFrom) : '—') },
                { title: '建立時間', width: 150, render: (_, c) => formatTaipei(c.createdAt) },
                // 屋主讀已簽包租合約（MIL-211 畫面段甲）：包租案件、非主辦組織、目前而且已完成的合約。route 另有檢查，讀不到一律 404
                ...(showMasterLeaseDownload
                  ? [
                      {
                        title: MASTER_LEASE_DOWNLOAD_TEXT.column,
                        width: 130,
                        render: (_: unknown, c: CaseContractRow) =>
                          masterLeaseDownloadAvailable(c) ? <a href={masterLeaseDownloadUrl(caseId)}>{MASTER_LEASE_DOWNLOAD_TEXT.link}</a> : '—',
                      },
                    ]
                  : []),
              ],
            }}
            emptyNode={<EmptyState description="這個案件下沒有可顯示的合約" />}
          />
        </Card>
      )}

      {/* 危險動作排在概況的最後，確認的方式不變 */}
      {/* 終止委託（MIL-245 畫面段）：委託管理案件生效中，受託的管理員與委託人都有。授權在 POST /terminate */}
      {showTerminatePanel(endView) && <MandateTerminatePanel caseId={caseId} />}

      {/* 結束此案件（MIL-246 畫面段）：代管租賃案件的委託已無效，屋主頁與主辦組織頁各有說明。條件在 POST /release 再判定一次 */}
      {releaseView && <CaseReleasePanel caseId={caseId} view={releaseView} />}

      {/* 放棄案件（MIL-253）：草稿有按鈕，簽署中說明要先撤回送簽。委託已無效的代管租賃案件也一樣能放棄 */}
      {abandonView && <CaseAbandonPanel caseId={caseId} view={abandonView} />}
    </>
  );

  // 帳務設定（MIL-123）：主辦組織與唯讀的屋主版本看得到。能不能編輯由 API 回傳的旗標決定。面板內部的區段不重排（#260）
  const billing = (
    <Card size="small" title="帳務設定">
      <CaseLedgerPanel caseId={caseId} />
    </Card>
  );

  // 點交與修繕：入住點交、退租點交（MIL-136）、修繕紀錄。委託管理案件沒有點交與修繕，這個頁籤不顯示（case-detail-tabs）
  const handover = (
    <>
      <Card size="small" title="入住點交">
        <CaseInspectionPanel caseId={caseId} caseKind={record.caseKind} caseState={record.state} businessType={record.businessType} canWrite={!readOnly && detail.isHost} members={detail.members} />
      </Card>
      <Card size="small" title="退租點交">
        <CaseMoveOutPanel caseId={caseId} caseKind={record.caseKind} caseState={record.state} businessType={record.businessType} canWrite={!readOnly && detail.isHost} members={detail.members} />
      </Card>
      <Card size="small" title="修繕紀錄">
        <CaseRepairPanel caseId={caseId} caseState={record.state} readOnly={readOnly} members={detail.members} />
      </Card>
    </>
  );

  // 系統外結算（MIL-243）。屋主頁在代管租賃案件的委託已無效時也放這一區（MIL-246）
  const settlement = (
    <Card
      size="small"
      title={
        <span ref={settlementTitleRef} tabIndex={-1} className={styles.settlementTitle}>
          {SETTLEMENT_TAB_LABEL}
        </span>
      }
    >
      <CaseSettlementPanel caseId={caseId} caseState={record.state} />
    </Card>
  );

  const events = (
    <Card size="small" title={`案件事件 ${detail.events.length}`}>
      <ListTable<CaseEventRecord>
        table={{
          rowKey: 'id',
          dataSource: detail.events,
          columns: [
            { title: '時間', width: 160, render: (_, e) => formatTaipei(e.occurredAt) },
            { title: '事件', render: (_, e) => eventDescription(e) },
          ],
        }}
        emptyNode={<EmptyState description="沒有可顯示的案件事件" />}
      />
    </Card>
  );

  const panes: Record<CaseTabKey, ReactNode> = {
    [CASE_TAB.overview]: overview,
    [CASE_TAB.billing]: billing,
    [CASE_TAB.handover]: handover,
    [CASE_TAB.settlement]: settlement,
    [CASE_TAB.events]: events,
  };

  const common = {
    header: {
      title: record.title || '（未命名案件）',
      tag: (
        <Flex gap="small" align="center">
          <StatusTag kind="case" value={record.state} />
          {readOnly && <Tag>{hasActionableSection(endView) ? '檢視' : '唯讀'}</Tag>}
        </Flex>
      ),
      extra: operateLink ? <Button href={operateLink.href}>{operateLink.label}</Button> : undefined,
      back: { href: backHref, label: backLabel },
    },
    // 屋主只看到「業者已記錄書面通知」與通知日期（MIL-259）。備註、通知方式與憑證不給屋主。提示至多一個，放在頁首之下
    notices:
      !detail.isHost && record.caseKind === 'sublease' && detail.ownerNoticeRecordedOn ? (
        <Alert type="success" showIcon title={OWNER_NOTICE_RECORD_TEXT.ownerSees(detail.ownerNoticeRecordedOn)} />
      ) : undefined,
    nextStep: (
      <NextStep
        headline={next.headline}
        owner={next.owner}
        detail={next.detail}
        tone={next.tone}
        actions={
          next.linkToContract && record.currentContractId ? (
            <>
              <Link href={`/contracts/${record.currentContractId}`}>
                <Button>前往目前合約</Button>
              </Link>
              {gotoTab}
            </>
          ) : next.linkToProperty && record.propertyId ? (
            <Link href={`/properties/${record.propertyId}`}>
              <Button>前往物件</Button>
            </Link>
          ) : (
            (gotoTab ?? undefined)
          )
        }
      />
    ),
  };

  if (layout === 'next') {
    const facts: AsideFact[] = [
      { label: '狀態', value: CASE_STATE_LABELS[record.state] },
      { label: '案件種類', value: caseKindLabel(record.caseKind, record.businessType) },
      ...(businessType ? [{ label: '業務類型', value: businessType }] : []),
      ...(record.caseKind === 'management' ? [] : [{ label: '租期', value: leasePeriodLabel(record.leaseStart, record.leaseEnd) }]),
      { label: '月租金', value: monthlyRentLabel(record.monthlyRent) },
      { label: '社宅代管', value: record.socialHousing ? '是' : '否' },
      { label: '主辦', value: detail.isHost ? '本組織' : (detail.orgName ?? '—') },
      { label: '建立時間', value: formatTaipei(record.createdAt) },
    ];
    return (
      <WorkspaceFrame
        title={common.header.title}
        tag={common.header.tag}
        back={<Link href={backHref}>{backLabel}</Link>}
        actions={common.header.extra}
        aside={{ stepsTitle: '案件階段', steps: caseLifecycleSteps(record.caseKind === 'management' ? 'management' : 'lease', record.state), facts }}
      >
        {common.notices}
        {common.nextStep}
        {plan.tabs.length < 2 ? overview : <DetailTabs items={plan.tabs.map((t) => ({ key: t.key, label: t.label, children: panes[t.key] }))} defaultKey={plan.defaultKey} />}
      </WorkspaceFrame>
    );
  }

  // 只有概況一個頁籤時（沒有帳務與點交的權限，也沒有結算與事件），不畫只有一個項目的頁籤列
  if (plan.tabs.length < 2) {
    return (
      <DetailPage {...common} aside={null}>
        {overview}
      </DetailPage>
    );
  }
  return <DetailPage {...common} tabs={{ items: plan.tabs.map((t) => ({ key: t.key, label: t.label, children: panes[t.key] })), defaultKey: plan.defaultKey }} />;
}
