"use client";

// 合約詳情頁的畫面與操作（規格 §8，MIL-175、ADR-0090）。資料由 server component（contracts/[id]/(detail)/page.tsx）載入後傳進來。
// 版面用 DetailPage（#259）：頁首（標題、狀態、返回連結、下載）、至多一個提醒、「下一步」區塊，其下是三個頂層頁籤。
// 頁籤是「簽署」「合約內容」「文件與歷程」，網址的 tab 參數記住目前的頁籤，不畫側欄。主要動作只在「下一步」區塊。
// 草稿不在此頁編輯欄位，編輯一律回建約 wizard（規格 §7、MIL-12 決議）。
// 狀態變更（撤回、模擬拒簽）用 optimistic update：按下就先顯示新狀態，失敗時還原並顯示原因與下一步。

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useEffect, useState, useTransition } from "react";
import {
  App as AntApp,
  Button,
  Card,
  Descriptions,
  Flex,
  Popconfirm,
  Steps,
  Table,
  Tag,
  Timeline,
  Typography,
} from "antd";
import {
  ArrowRightOutlined,
  CopyOutlined,
  DownloadOutlined,
  EditOutlined,
  FileDoneOutlined,
  FileProtectOutlined,
  ReloadOutlined,
  RollbackOutlined,
} from "@ant-design/icons";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ContractDetailData } from "@/lib/contract-detail-load";
import type { LeaseContract, ContractStatus, ManagementContractFields } from "@/lib/types";
import { CONTRACT_STATUS_LABELS, isSigningStatus } from "@/lib/types";
import { documentNameOf, signerRoleTitle } from "@/lib/labels";
import StatusTag from "@/components/StatusTag";
import CardNote from "@/components/page/CardNote";
import DetailPage, { DetailTabs } from "@/components/page/DetailPage";
import WorkspaceFrame from "@/components/workspace/WorkspaceFrame";
import { contractDetailFacts, contractSigningAsideSteps } from "@/lib/workspace-aside";
import { CoOwnerConsentBody } from "@/components/ownership/CoOwnerConsentNotice";
import ContractNotice, { type NoticeItem } from "@/components/ContractNotice";
import CoOwnerConsentPanel from "@/components/ownership/CoOwnerConsentPanel";
import { PANEL_ANCHOR_ID } from "@/lib/co-owner-consent/panel-text";
import NextStep from "@/components/page/NextStep";
import { DisplayCode } from "@/components/DisplayCode";
import SignatureFieldEditor from "@/components/SignatureFieldEditor";
import { contractSigningSteps } from "@/lib/contract-list";
import {
  contractChainNodes,
  contractEventEntries,
  contractFileDownloadHref,
  contractFileRows,
  detailActions,
  equipmentAnnexSummary,
  mockAdvanceActions,
  signingOrdinalText,
  type ContractFileRow,
} from "@/lib/contract-detail";
import { managementSummaryRows } from "@/lib/contract-detail-management";
import { contractNextStep, headerActionKeys } from "@/lib/contract-next-step";
import { shortUlid } from "@/lib/pg/ulid";
import { evaluateRouting } from "@/lib/signature-routing";
import {
  signingStepStateLabel,
  type SigningStepState,
} from "@/lib/signing-steps";
import {
  STATUS_ANNEX_TITLE,
  statusAnnexOf,
  statusAnnexSummary,
} from "@/lib/status-annex";
import { signatureRecordCards } from "@/lib/signature-records/view";
import { earliestSendText, formatFullDate } from "@/lib/labels/review-period-labels";
import { reviewGateApplies, reviewSignableOn } from "@/lib/review-period";
import ReviewDeliverySection, { type ReviewDeliveryValue } from "@/components/review-delivery/ReviewDeliverySection";
import { lapseAlerts } from "@/lib/signing-lapse/view";
import { PAPER_NEXT_STEP } from "@/lib/labels/paper-signing-labels";
import PaperSigningSection from "@/components/paper-signing/PaperSigningSection";
import { usePaperSigning } from "@/components/paper-signing/usePaperSigning";
import SignLinkControl from "@/components/SignLinkControl";
import styles from "./ContractDetail.module.css";

// 頁籤的網址值（#259）。與頁面的 ?tab= 參數對應，提醒裡的連結也用它
const TAB_SIGN = "sign";
const TAB_CONTENT = "content";
const TAB_FILES = "files";

const FILE_ICONS = {
  signed_pdf: <FileDoneOutlined />,
  audit_trail: <FileProtectOutlined />,
};

const STEP_STATUS = {
  signed: "finish",
  current: "process",
  waiting: "wait",
  declined: "error",
} as const satisfies Record<
  SigningStepState,
  "finish" | "process" | "wait" | "error"
>;

function formatSize(bytes: number | null): string {
  if (bytes == null) return "";
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
}

// 金額固定用 en-US 分組：server component 先渲染一次，伺服器與瀏覽器的語系不同時，文字才不會不一致
function formatMoney(value: number | null | undefined): string {
  return value != null ? `$${value.toLocaleString("en-US")}` : "—";
}

/** 操作失敗後留在畫面上的說明：原因與下一步。畫面已還原成操作前的狀態。 */
interface ActionFailure {
  title: string;
  reason: string;
  next: string;
}

const CHECK_STATUS_NEXT =
  "畫面已還原成操作前的狀態。請重新整理頁面確認合約狀態，再決定是否重試。";

function Lines({ lines }: { lines: string[] }) {
  return (
    <Flex vertical>
      {lines.map((line) => (
        <Typography.Text key={line}>{line}</Typography.Text>
      ))}
    </Flex>
  );
}

/** 合約歷程卡片的說明。含法律舉證的範圍，不得刪。放在卡片內容之後，不放在標題下方。 */
export const HISTORY_NOTE =
  "此為活動歷程（只記里程碑事件）。草稿編輯與下載、查看不記錄。法律舉證以點點簽 Audit Trail File 為準（ADR-0007）。";

/** 簽章紀錄卡片的說明。含法律舉證的範圍，不得刪。放在所有執業人員的紀錄之後。 */
export const RECORDS_NOTE =
  "送簽與簽署當下的執業人員資料留存，只供查看。法律舉證以點點簽的 Audit Trail File 為準。";

/** 版型：classic 是原本的詳情頁，next 是工作區加資訊區（#786，網址帶 ?ui=next 時試用）。 */
export type ContractDetailLayout = "classic" | "next";

function ContractDetailInner({ layout = "classic", ...data }: ContractDetailData & { layout?: ContractDetailLayout }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  // 狀態變更送出期間，所有會改變狀態的按鈕停用：畫面已先顯示新狀態，但伺服器還沒確認，這時再操作會對不上
  const [changing, startTransition] = useTransition();
  const contract = data.contract as LeaseContract;
  const id = contract.id;
  const {
    relations,
    signingProgress,
    events,
    files,
    practitioners,
    practitionerBadges,
    signatureRecords,
    signingLapses,
    displayCode,
    mock,
    coOwnerConsent,
    mandateItems,
  } = data;

  // optimistic 狀態連同它建立當下的伺服器狀態一起存：伺服器狀態一變（router.refresh 載入新資料），就不再套用
  const [optimistic, setOptimistic] = useState<{
    forStatus: ContractStatus;
    status: ContractStatus;
  } | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [signLinkState, setSignLinkState] = useState<{
    forStatus: ContractStatus;
    link: string;
  } | null>(null);
  const [linkLoading, setLinkLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [refetching, setRefetching] = useState(false);
  const [copying, setCopying] = useState(false);
  // 交付契約全文的日期（MIL-242）。草稿在這裡記錄，記錄後以這份狀態顯示，不等頁面重新載入
  const [review, setReview] = useState<ReviewDeliveryValue>({
    deliveredOn: data.contract.review_delivered_on ?? null,
    deliveredAt: data.contract.review_delivered_at ?? null,
  });

  const serverStatus = contract.status;
  const status =
    optimistic?.forStatus === serverStatus ? optimistic.status : serverStatus;
  const view = { ...contract, status };

  // 簽署中每 5 秒重新載入一次，讓 webhook 更新反映到畫面
  useEffect(() => {
    if (!isSigningStatus(serverStatus)) return;
    const timer = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(timer);
  }, [serverStatus, router]);

  async function post<T = Record<string, string>>(
    path: string,
    body?: object,
  ): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: json.error ?? "操作失敗" };
      return { ok: true, data: json.data };
    } catch {
      return { ok: false, error: "無法連線到伺服器" };
    }
  }

  // 先顯示新狀態，再送出請求。失敗時還原並顯示原因與下一步，成功時重新載入
  function changeStatus(options: {
    to: ContractStatus;
    path: string;
    body?: object;
    failTitle: string;
    success: string;
  }) {
    setFailure(null);
    setOptimistic({ forStatus: serverStatus, status: options.to });
    startTransition(async () => {
      const result = await post(options.path, options.body);
      if (!result.ok) {
        setOptimistic(null);
        setFailure({
          title: options.failTitle,
          reason: result.error,
          next: CHECK_STATUS_NEXT,
        });
        return;
      }
      message.success(options.success);
      router.refresh();
    });
  }

  const routing = evaluateRouting(
    contract.fields.routing,
    contract.contract_type,
  );
  const isDraft = status === "draft";
  const isSigning = isSigningStatus(status);
  // 紙本簽署（MIL-250）：不是草稿就讀一次，結案之後仍讀得到每位對方的確認時間。只有簽署中才輪詢。
  // 線上送簽的合約讀到 409，這一區與下面的紙本文字都不出現，畫面不變
  const paper = usePaperSigning(id, isDraft, isSigning, serverStatus);
  const paperTask = isSigning && paper.state.kind === "paper";
  const paperStage = paper.state.kind === "paper" ? paper.state.status.stage : null;
  const signer = signingProgress?.currentSigner ?? null;
  const declinedRole =
    signingProgress?.signers.find((s) => s.status === "declined")?.role ?? null;
  const signingSteps = contractSigningSteps(view, signingProgress);
  const mockActions = mockAdvanceActions(status, signingProgress, contract.contract_type);
  const signLink =
    signLinkState?.forStatus === status ? signLinkState.link : null;
  const eventEntries = contractEventEntries(events, contract.contract_type);
  const fileRows = contractFileRows(view, files, { mock });
  const annexSummary = equipmentAnnexSummary(contract.fields);
  // 現況確認附件（MIL-71）：草稿依分流條件顯示，送簽後只顯示凍結的內容，舊的包租合約沒有就不顯示
  const statusAnnex = statusAnnexOf(
    status,
    contract.contract_type,
    contract.fields,
  );
  const statusAnnexLines = statusAnnex ? statusAnnexSummary(statusAnnex) : [];
  const chain = contractChainNodes(view, relations);
  const recordCards = signatureRecordCards(signatureRecords, contract.contract_type);
  const lapseNotices = lapseAlerts(signingLapses, status);
  const voidAction = detailActions("awaiting_tenant", { mock }).find(
    (a) => a.key === "void",
  );
  const copyAction = detailActions("voided", { mock }).find(
    (a) => a.key === "copy",
  );
  const nextStep = contractNextStep({
    status,
    contractType: contract.contract_type,
    currentSigner: signer,
    declinedRole,
    declinedReason: contract.declined_reason ?? null,
    mock,
  });

  const paperNextStep =
    paperTask && (paperStage === "awaiting_scan" || paperStage === "awaiting_confirmation")
      ? PAPER_NEXT_STEP[paperStage]
      : null;

  const voidContract = () =>
    changeStatus({
      to: "voided",
      path: `/api/contracts/${id}/void`,
      failTitle: "撤回失敗",
      success: "已撤回",
    });

  const copyAsDraft = async () => {
    setCopying(true);
    const result = await post(`/api/contracts/${id}/copy`);
    setCopying(false);
    if (!result.ok) {
      setFailure({
        title: "複製為新草稿失敗",
        reason: result.error,
        next: "合約沒有變動。請稍後再按一次「複製為新草稿」。",
      });
      return;
    }
    message.success("已複製為新草稿");
    router.push(`/contracts/${result.data.id}`);
  };

  const fetchSignLink = async () => {
    setLinkLoading(true);
    const res = await fetch(`/api/contracts/${id}/sign-link`);
    const json = await res.json().catch(() => ({}));
    setLinkLoading(false);
    if (!res.ok) {
      message.error(json.error ?? "取得簽署連結失敗");
      return;
    }
    setSignLinkState({ forStatus: status, link: json.data.sign_link });
  };

  const resend = async () => {
    setResending(true);
    const result = await post(`/api/contracts/${id}/resend`);
    setResending(false);
    if (result.ok) message.success(`已重寄簽署通知至 ${result.data.resent_to}`);
    else message.error(result.error);
  };

  const mockAdvance = (event: string, label: string) =>
    changeStatus({
      // 只有拒簽的結果一定是已拒簽。其他事件的下一個狀態由簽署序列決定，等伺服器回應再更新
      to: event === "declined" ? "declined" : serverStatus,
      path: "/api/mock/advance",
      body: { contract_id: id, event },
      failTitle: "模擬簽署失敗",
      success: label,
    });

  // 補抓：完成當下抓檔失敗（點點簽暫時性錯誤、連結過期）時的補救
  const refetchFiles = async () => {
    setRefetching(true);
    const res = await fetch(`/api/contracts/${id}/files`, { method: "POST" });
    const json = await res.json().catch(() => ({}));
    setRefetching(false);
    if (!res.ok) {
      message.error(json.error ?? "補抓文件失敗");
      return;
    }
    const failed = (json.data.results ?? []).filter(
      (r: { ok: boolean }) => !r.ok,
    );
    if (failed.length)
      message.warning("部分文件仍保存失敗，詳見文件區的錯誤訊息");
    else message.success("已補抓文件");
    router.refresh();
  };

  const voidButton = (size?: "small") => (
    <Popconfirm title={voidAction?.confirm} onConfirm={voidContract}>
      <Button
        danger
        size={size}
        icon={<RollbackOutlined />}
        disabled={changing}
      >
        撤回
      </Button>
    </Popconfirm>
  );

  const headerExtra = headerActionKeys(status, { mock }).map((key) => {
    switch (key) {
      case "signed_pdf":
        return (
          <Button
            key={key}
            icon={<DownloadOutlined />}
            href={contractFileDownloadHref(id, "signed_pdf")}
          >
            下載已簽 PDF
          </Button>
        );
      case "audit_trail":
        return (
          <Button
            key={key}
            icon={<DownloadOutlined />}
            href={contractFileDownloadHref(id, "audit_trail")}
          >
            下載 Audit Trail File
          </Button>
        );
    }
  });

  const nextStepActions = nextStep.actionKeys.map((key) => {
    if (key === "void") return <span key={key}>{voidButton()}</span>;
    // 草稿的主要動作：回建約流程繼續編輯（#259，從頁首移到這裡）
    if (key === "edit")
      return (
        <Link key={key} href={`/contracts/${id}/edit`}>
          <Button type="primary" icon={<EditOutlined />}>
            繼續編輯
          </Button>
        </Link>
      );
    return (
      <Button
        key={key}
        type="primary"
        icon={<CopyOutlined />}
        loading={copying}
        disabled={changing}
        onClick={() => void copyAsDraft()}
      >
        {copyAction?.label ?? "複製為新草稿"}
      </Button>
    );
  });

  const fileAction = (row: ContractFileRow) => {
    switch (row.state) {
      case "saved":
        return (
          <Flex align="center" gap="small">
            <Typography.Text type="secondary" className="type-caption">
              {formatSize(row.file?.byte_size ?? null)}
            </Typography.Text>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              href={row.downloadHref}
            >
              下載
            </Button>
          </Flex>
        );
      case "failed":
        return (
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={refetching}
            onClick={() => void refetchFiles()}
          >
            補抓
          </Button>
        );
      case "pending":
        return status === "completed" ? (
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={refetching}
            onClick={() => void refetchFiles()}
          >
            補抓
          </Button>
        ) : (
          <Typography.Text type="secondary">尚未產生</Typography.Text>
        );
      case "unavailable":
        return <Typography.Text type="secondary">不適用</Typography.Text>;
    }
  };

  // 提醒合併成同一個 Alert（#259）：共有人同意書、操作失敗、簽署中失效警示。撤回按鈕留在失效警示那一項裡
  const noticeItems: NoticeItem[] = [
    ...(isDraft && coOwnerConsent
      ? [
          {
            key: "co-owner-consent",
            type: "warning" as const,
            title: coOwnerConsent.title,
            body: (
              <div data-consent-code={coOwnerConsent.code}>
                <CoOwnerConsentBody
                  notice={coOwnerConsent}
                  uploadHref={`/contracts/${id}?tab=${TAB_SIGN}#${PANEL_ANCHOR_ID}`}
                />
              </div>
            ),
          },
        ]
      : []),
    ...(failure
      ? [
          {
            key: "failure",
            type: "error" as const,
            title: failure.title,
            body: <Typography.Text>{`原因：${failure.reason}。${failure.next}`}</Typography.Text>,
            action: (
              <Button size="small" aria-label="關閉操作失敗提醒" onClick={() => setFailure(null)}>
                關閉
              </Button>
            ),
          },
        ]
      : []),
    ...lapseNotices.map((notice) => ({
      key: notice.key,
      type: notice.type,
      title: notice.title,
      body: <Typography.Text>{notice.description}</Typography.Text>,
      action: notice.canVoid ? voidButton("small") : undefined,
    })),
  ];
  const notices = <ContractNotice items={noticeItems} />;

  const nextStepBlock = (
    <NextStep
      headline={paperNextStep?.headline ?? nextStep.headline}
      owner={nextStep.owner}
      detail={paperNextStep?.detail ?? nextStep.detail}
      tone={nextStep.tone}
      actions={nextStepActions.length > 0 ? nextStepActions : undefined}
    >
      {isSigning && signer && !mock && !paperTask && (
        <SignLinkControl
          link={signLink}
          loading={linkLoading}
          onFetch={() => void fetchSignLink()}
        >
          <Button
            size="small"
            loading={resending}
            onClick={() => void resend()}
          >
            重寄簽署通知
          </Button>
        </SignLinkControl>
      )}
      {mock && isSigning && !paperTask && (
        <Flex align="center" gap="small" wrap="wrap">
          <Typography.Text type="secondary">模擬 webhook：</Typography.Text>
          {mockActions.map((action) => (
            <Button
              key={`${action.event}-${action.label}`}
              size="small"
              danger={action.danger}
              disabled={changing}
              onClick={() => mockAdvance(action.event, action.message)}
            >
              {action.label}
            </Button>
          ))}
        </Flex>
      )}
    </NextStep>
  );

  const progressItems = [
    ...signingSteps.steps.map((step) => ({
      title: `待${step.fullLabel}簽署`,
      content: `${step.name ?? "（尚未指定）"}・${signingStepStateLabel(step.state)}`,
      status: STEP_STATUS[step.state],
    })),
    {
      title: "完成",
      content: undefined,
      status: signingSteps.completed ? ("finish" as const) : ("wait" as const),
    },
  ];

  const attributes = (
    <Card size="small" title="合約屬性">
      <Descriptions
        column={1}
        size="small"
        items={[
          {
            key: "id",
            label: "合約編號",
            children: (
              <Typography.Text copyable={{ text: contract.id }}>
                {shortUlid(contract.id)}
              </Typography.Text>
            ),
          },
          // 委託管理合約沒有物件與出租人，摘要改列委託人、受託人、委託期間與委託標的（MIL-212）
          ...(data.contract.contract_type === "management"
            ? managementSummaryRows(
                data.contract.fields as ManagementContractFields,
                mandateItems ?? [],
              ).map((row) => ({
                key: row.key,
                label: row.label,
                children: <Lines lines={row.lines} />,
              }))
            : [
              {
                key: "property",
                label: "物件",
                children: contract.fields.propertyName,
              },
              ...(displayCode === undefined
                ? []
                : [
                    {
                      key: "display-code",
                      label: "顯示編碼",
                      children: <DisplayCode code={displayCode} />,
                    },
                  ]),
              {
                key: "address",
                label: "地址",
                children: contract.fields.propertyAddress,
              },
              {
                key: "landlord",
                label: signerRoleTitle("party_a", contract.contract_type),
                children: `${contract.fields.landlordName}（${contract.fields.landlordEmail}）`,
              },
              {
                key: "tenant",
                label: signerRoleTitle("party_b", contract.contract_type),
                children: `${contract.fields.tenantName}（${contract.fields.tenantEmail}）`,
              },
            ]),
          // 送簽之後交付日凍結，在屬性卡唯讀顯示。草稿在「簽署」頁籤的「交付契約全文的日期」卡片記錄
          ...(!isDraft && review.deliveredOn
            ? [
                {
                  key: "review-delivered-on",
                  label: "交付日",
                  children: formatFullDate(review.deliveredOn),
                },
                ...(reviewGateApplies(contract.contract_type)
                  ? [
                      {
                        key: "review-signable-on",
                        label: "可簽日",
                        children: earliestSendText(reviewSignableOn(review.deliveredOn)),
                      },
                    ]
                  : []),
              ]
            : []),
          ...(Object.keys(practitioners).length > 0
            ? [
                {
                  key: "practitioners",
                  label: "執業人員",
                  children: (
                    <Flex vertical>
                      {Object.entries(practitioners).map(([slot, p]) => {
                        const badge = practitionerBadges[slot];
                        return (
                          <Flex key={slot} wrap gap={8} align="baseline">
                            <Typography.Text>
                              {`${p.name}${p.title ? `（${p.title}）` : ""}・${p.entityName}`}
                            </Typography.Text>
                            {badge ? (
                              <Typography.Text type="secondary">
                                {badge.display}
                              </Typography.Text>
                            ) : null}
                          </Flex>
                        );
                      })}
                    </Flex>
                  ),
                },
              ]
            : []),
        ]}
      />
    </Card>
  );

  const history = (
    <Card size="small" title="合約歷程">
      <Flex vertical gap="middle">
        {eventEntries.length === 0 ? (
          <Typography.Text type="secondary">尚無歷程事件</Typography.Text>
        ) : (
          <Timeline
            mode="start"
            items={eventEntries.map((e) => ({
              key: e.key,
              color: e.color,
              title: e.time,
              content: (
                <Flex vertical>
                  <Typography.Text strong>{e.label}</Typography.Text>
                  <Typography.Text type="secondary" className="type-caption">
                    行為者：{e.actorLabel}
                  </Typography.Text>
                  {e.note && (
                    <Typography.Text type="secondary" className="type-caption">
                      {e.note}
                    </Typography.Text>
                  )}
                </Flex>
              ),
            }))}
          />
        )}
        <CardNote>{HISTORY_NOTE}</CardNote>
      </Flex>
    </Card>
  );

  const documents = (
    <Card size="small" title="文件">
      <Flex vertical gap="middle">
        {fileRows.map((row) => (
          <Flex key={row.kind} align="flex-start" gap="middle">
            <span className={styles.fileIcon} aria-hidden>
              {FILE_ICONS[row.kind]}
            </span>
            <Flex vertical className={styles.fileBody}>
              <Typography.Text>{row.label}</Typography.Text>
              <Typography.Text type="secondary" className="type-caption">
                {row.hint}
              </Typography.Text>
              {row.state === "failed" && row.error && (
                <Typography.Text type="danger" className="type-caption">
                  {row.error}
                </Typography.Text>
              )}
            </Flex>
            {fileAction(row)}
          </Flex>
        ))}
      </Flex>
    </Card>
  );

  const signatureRecordsCard = recordCards.length > 0 && (
    <Card size="small" title="簽章紀錄">
      <Flex vertical gap="large">
        {recordCards.map((card) => (
          <Flex key={card.key} vertical gap="middle">
            <h3 className="type-section-title">{card.title}</h3>
            <Descriptions
              column={{ xs: 1, md: 2 }}
              size="small"
              items={card.summary.map((item) => ({
                key: item.label,
                label: item.label,
                children: item.value,
              }))}
            />
            <Table
              size="middle"
              rowKey="key"
              pagination={false}
              scroll={{ x: "max-content" }}
              dataSource={card.snapshotRows}
              columns={[
                { title: "證書快照", dataIndex: "label" },
                { title: "送簽時", dataIndex: "atSend", width: "38%" },
                { title: "簽署時", dataIndex: "atSign", width: "38%" },
              ]}
            />
          </Flex>
        ))}
        <CardNote>{RECORDS_NOTE}</CardNote>
      </Flex>
    </Card>
  );

  // 「簽署」頁籤：草稿才有的動作表單卡片排最上面，其下是簽署進度與簽章紀錄
  const signTab = (
    <>
      {/* 共有人同意書（MIL-227）：只有租賃合約的草稿。面板自己讀狀態，不需要上傳時自己隱藏。送出按鈕用 default：這個畫面的主要動作是「下一步」區的繼續編輯 */}
      {isDraft && contract.contract_type === "lease" && contract.property_id && (
        <CoOwnerConsentPanel contractId={id} propertyId={contract.property_id} submitType="default" />
      )}
      {isDraft && (
        <ReviewDeliverySection
          contractId={id}
          contractType={contract.contract_type}
          deliveredOn={review.deliveredOn}
          deliveredAt={review.deliveredAt}
          onRecorded={setReview}
          statusId="review-delivery-status"
          submitType="default"
        />
      )}
      {!isDraft && <PaperSigningSection contractId={id} handle={paper} />}
      {/* 新版型的簽署進度在右側資訊區（#786），不在頁籤裡重複 */}
      {!isDraft && layout !== "next" && (
        <Card size="small" title="簽署進度">
          <Steps
            orientation="vertical"
            size="small"
            items={progressItems.map(({ title, content, status: s }) => ({
              title,
              content,
              status: s,
            }))}
          />
        </Card>
      )}
      {signatureRecordsCard}
    </>
  );

  // 「合約內容」頁籤：合約屬性、租賃條件、條款與附件、關聯合約、合約預覽，至多 5 張卡片
  const contentTab = (
    <>
      {attributes}
      {/* 委託管理合約的期間與報酬在屬性卡，沒有租金、押金與租期（MIL-212） */}
      {data.contract.contract_type !== "management" && (
        <Card size="small" title="租賃條件">
          <Descriptions
            column={1}
            size="small"
            items={[
              {
                key: "rent",
                label: "月租金",
                children: formatMoney(contract.fields.rent),
              },
              {
                key: "deposit",
                label: "押金",
                children: formatMoney(contract.fields.deposit),
              },
              {
                key: "lease",
                label: "租期",
                children: `${contract.fields.startDate} ~ ${contract.fields.endDate}`,
              },
            ]}
          />
        </Card>
      )}

      <Card size="small" title="條款與附件">
        <Descriptions
          column={1}
          size="small"
          items={[
            {
              key: "template",
              label: "範本",
              children: contract.fields.templateVersion
                ? `${documentNameOf(contract.contract_type)} v${contract.fields.templateVersion}（平台提供）`
                : `${documentNameOf(contract.contract_type)}（未綁定版本，MIL-26 之前建立）`,
            },
            {
              key: "clauses",
              label: "選用條款",
              children: contract.fields.clauses?.length
                ? contract.fields.clauses.map((c) => c.title).join("、")
                : "無",
            },
            ...(data.contract.contract_type === "management"
              ? []
              : [
                  {
                    key: "equipmentAnnex",
                    label: "設備附件",
                    children: annexSummary.length ? (
                      <Lines lines={annexSummary} />
                    ) : (
                      "無附屬設備"
                    ),
                  },
                ]),
            ...(statusAnnexLines.length > 0
              ? [
                  {
                    key: "statusAnnex",
                    label: STATUS_ANNEX_TITLE,
                    children: <Lines lines={statusAnnexLines} />,
                  },
                ]
              : []),
            {
              key: "extra",
              label: "其他約定事項",
              children: contract.fields.extra || "無",
            },
          ]}
        />
      </Card>

      {chain.length > 0 && (
        <Card size="small" title="關聯合約">
          <Flex align="center" gap="middle" wrap="wrap">
            {chain.map((node, i) => (
              <Flex key={node.id} align="center" gap="middle">
                {i > 0 && <ArrowRightOutlined aria-hidden />}
                <Flex vertical className={styles.chainNode}>
                  <Flex align="center" gap="small">
                    {node.href ? (
                      <Link href={node.href} title={node.id}>
                        合約 #{shortUlid(node.id)}
                      </Link>
                    ) : (
                      <Typography.Text strong title={node.id}>
                        合約 #{shortUlid(node.id)}
                      </Typography.Text>
                    )}
                    <StatusTag kind="contract" value={node.status} contractType={contract.contract_type} />
                  </Flex>
                  <Typography.Text type="secondary" className="type-caption">
                    {node.note}
                  </Typography.Text>
                </Flex>
              </Flex>
            ))}
          </Flex>
        </Card>
      )}

      <Card
        size="small"
        title={isDraft ? "合約預覽（唯讀）" : "合約內容與簽署區域"}
      >
        <SignatureFieldEditor
          pdfUrl={`/api/contracts/${id}/pdf`}
          value={contract.signature_fields}
          readOnly
          seats={routing.ok ? routing.seats : undefined}
          contractType={contract.contract_type}
        />
      </Card>
    </>
  );

  const ordinal = isSigning ? signingOrdinalText(signingSteps) : null;

  const tabItems = [
    { key: TAB_SIGN, label: "簽署", children: signTab },
    { key: TAB_CONTENT, label: "合約內容", children: contentTab },
    { key: TAB_FILES, label: "文件與歷程", children: (
      <>
        {documents}
        {history}
      </>
    ) },
  ];
  const statusTags = (
    <>
      <StatusTag kind="contract" value={status} contractType={contract.contract_type} />
      {ordinal && <Tag>{ordinal}</Tag>}
      {mock && <Tag>mock 模式</Tag>}
    </>
  );

  if (layout === "next") {
    const method = paper.state.kind === "paper" ? "paper" : (contract.signing_method ?? "online");
    return (
      <WorkspaceFrame
        title={`合約 #${shortUlid(contract.id)}`}
        tag={statusTags}
        back={<Link href="/contracts">{backTo(NAV_LABEL.contracts)}</Link>}
        actions={headerExtra.length > 0 ? <Flex gap="small">{headerExtra}</Flex> : undefined}
        aside={{
          stepsTitle: "簽署進度",
          steps: isDraft ? undefined : contractSigningAsideSteps(signingSteps.steps, signingSteps.completed),
          facts: contractDetailFacts(
            { contractType: contract.contract_type, fields: contract.fields, signatureFields: contract.signature_fields },
            method,
            CONTRACT_STATUS_LABELS[status],
          ),
        }}
      >
        {notices}
        {nextStepBlock}
        {/* 簽署進度已在資訊區，「簽署」頁籤剩下的區塊（審閱期、紙本、簽章紀錄）直接放在「下一步」之下，不另開頁籤 */}
        {signTab}
        <DetailTabs items={tabItems.filter((item) => item.key !== TAB_SIGN)} />
      </WorkspaceFrame>
    );
  }

  return (
    <DetailPage
      header={{
        title: `合約 #${shortUlid(contract.id)}`,
        tag: statusTags,
        extra: headerExtra.length > 0 ? headerExtra : undefined,
        back: { href: "/contracts", label: backTo(NAV_LABEL.contracts) },
      }}
      notices={notices}
      nextStep={nextStepBlock}
      tabs={{ items: tabItems }}
    />
  );
}

export default function ContractDetail(props: ContractDetailData & { layout?: ContractDetailLayout }) {
  return (
    <AntApp>
      <ContractDetailInner {...props} />
    </AntApp>
  );
}
