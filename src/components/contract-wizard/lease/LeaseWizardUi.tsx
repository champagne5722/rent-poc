'use client';

// 租賃合約的建約 wizard 畫面（MIL-73）：第①步的物件與範本、第②步的欄位表單與設備附件、
// 確認頁摘要與押金警告。從原本的 ContractWizard 搬出來，畫面與文字不變。
// 步驟、儲存、簽署區與送簽的共用流程留在 ContractWizard，不判斷合約類型。

import { useState, useEffect } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Col,
  DatePicker,
  Card,
  Descriptions,
  Flex,
  Form,
  Input,
  InputNumber,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import type {
  ContractPartyRole,
  EquipmentAnnexRow,
  EquipmentVocabularyItem,
  LeaseFamilyTerms,
  LeaseTermsFields,
  MasterLeaseContractFields,
} from '@/lib/types';
import { REPAIR_RESPONSIBILITIES, REPAIR_RESPONSIBILITY_LABELS } from '@/lib/types';
import type { ContractType } from '@/lib/labels';
import { contractEquipmentAnnex, formatEquipmentItem, newAnnexRow } from '@/lib/equipment';
import { depositWarning, type DepositWarning } from '@/lib/deposit-warning';
import {
  clauseSnapshots,
  reselectClauses,
  selectedClauseIds,
  templateLabel,
  upgradeNotice,
} from '@/lib/clause-library';
import { extraClauseLabel, usesEquipmentAnnex } from '@/lib/contract-clauses';
import { equipmentAnnexSummary } from '@/lib/contract-detail';
import { mergeEditableFields, upgradeDraftFields } from '@/lib/contract-types';
import { TERMS, documentNameOf } from '@/lib/labels';
import {
  STATUS_ANNEX_TITLE,
  STATUS_ANNEX_LEGAL_NAME,
  STATUS_ANNEX_VERSION,
  defaultStatusAnnex,
  statusAnnexOf,
  statusAnnexRequired,
  statusAnnexSummary,
  type StatusAnnex,
} from '@/lib/status-annex';
import { LEASE_FAMILY_EXTRA_CLAUSE_LABELS } from '@/lib/lease-family-clauses';
import { currentTemplate, optionalClausesFor } from '@/lib/template-registry';
import type { FieldsStepProps, PropertyStepProps, SingleFieldsWizardUi, SummaryContext, WizardTypeUi } from '../types';
import StatusAnnexEditor from '../StatusAnnexEditor';
import { LeaseScopeCard, SubleaseMailingAddressField } from './LeaseFamilyTermsEditor';
import { hasLeaseScope, hasSubleaseAddress, leaseTermsFormValuesOf, mergeLeaseTerms, type LeaseTermsFormValues } from './lease-terms-form';
import { LEASE_SCOPE_TEXT, SUBLEASE_MAILING_ADDRESS_LABEL, wizardPartyBLabel } from '@/lib/labels/lease-family-labels';
import { conditionAnnexFromEquipment, conditionAnnexIssues } from '@/lib/master-lease-annex';
import { blankRepairAnnex, repairAnnexIssues } from '@/lib/master-lease-annex/repair';
import { usesConditionAnnex } from '@/lib/master-lease-clauses';
import { ConditionAnnexCard, RepairAnnexCard } from './MasterLeaseAnnexCards';
import { TemplateNotice } from '../TemplateNotice';
import styles from '../steps.module.css';

const OPTIONAL_CLAUSES = optionalClausesFor('lease');

/**
 * 這個畫面服務的欄位形狀：租賃類合約（租賃、包租、轉租）共用的欄位，加上只有轉租合約與租賃合約才有的現況確認附件。
 * 包租合約與轉租合約沿用同一個畫面（MIL-199），只有標籤與條件依合約類型取，版面不變。
 */
export type LeaseUiFields = LeaseTermsFields & { statusAnnex?: StatusAnnex; terms?: LeaseFamilyTerms } & Pick<MasterLeaseContractFields, 'contractDate' | 'conditionAnnex' | 'repairAnnex'>;

/** 租賃合約的畫面，沒有帶合約類型時的預設。 */
const LEASE_TYPE: ContractType = 'lease';


/**
 * 選用條款勾選清單（規格 §12）：平台提供的條款逐約勾選，勾選當下就把條文快照進合約。
 * 勾選結果隨草稿保存（按「下一步」自動存），之後平台改版不動這份快照。
 */
function OptionalClauseChecklist({
  fields,
  onChange,
}: {
  fields: LeaseUiFields;
  onChange: (clauses: LeaseUiFields['clauses']) => void;
}) {
  const checked = selectedClauseIds(fields);
  const toggle = (id: string, on: boolean) => {
    onChange(reselectClauses(fields, on ? [...checked, id] : checked.filter((x) => x !== id)));
  };
  return (
    <Flex vertical gap="small">
      <Typography.Text strong>選用條款（逐約勾選，併入合約條款區）</Typography.Text>
      {OPTIONAL_CLAUSES.map((clause) => (
        <Checkbox
          key={clause.id}
          checked={checked.includes(clause.id)}
          onChange={(e) => toggle(clause.id, e.target.checked)}
        >
          <Typography.Text strong>{clause.title}</Typography.Text>
          <Typography.Paragraph type="secondary" className={`type-caption ${styles.note}`}>
            {clause.body}
          </Typography.Paragraph>
        </Checkbox>
      ))}
    </Flex>
  );
}

/**
 * 設備附件編輯表格（ADR-0008）：建約時由物件的設備清單帶入，之後逐約增刪列、改數量、
 * 切修繕責任、填備註，送簽時隨合約凍結為快照。可從設備詞彙庫加列。
 * 同名允許多列（例如同型冷氣分屬不同修繕責任），所以一律以列索引操作。
 */
function EquipmentAnnexEditor({
  rows,
  onChange,
}: {
  rows: EquipmentAnnexRow[];
  onChange: (rows: EquipmentAnnexRow[]) => void;
}) {
  const [vocabulary, setVocabulary] = useState<EquipmentVocabularyItem[]>([]);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/equipment-vocabulary')
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((j) => setVocabulary(j.data ?? []))
      .catch(() => setVocabulary([]));
  }, []);

  const patch = (index: number, values: Partial<EquipmentAnnexRow>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...values } : row)));

  const addRow = () => {
    if (!picked) return;
    onChange([...rows, newAnnexRow(picked)]);
    setPicked(null);
  };

  return (
    <Flex vertical gap="small">
      <Table<EquipmentAnnexRow & { key: string }>
        size="small"
        rowKey="key"
        // 同名允許多列，用列索引當 key（antd 已棄用 rowKey 函式的 index 參數）
        dataSource={rows.map((row, index) => ({ ...row, key: String(index) }))}
        pagination={false}
        locale={{ emptyText: '沒有設備附件列，合約條文會寫「本房屋無附屬設備」' }}
        columns={[
          {
            title: '項目',
            render: (_, row, index) => (
              <Input size="small" value={row.name} onChange={(e) => patch(index, { name: e.target.value })} />
            ),
          },
          {
            title: '數量',
            width: 90,
            render: (_, row, index) => (
              <InputNumber
                size="small"
                min={1}
                precision={0}
                className={styles.full}
                value={row.quantity}
                onChange={(v) => patch(index, { quantity: v ?? 1 })}
              />
            ),
          },
          {
            title: '修繕責任',
            width: 110,
            render: (_, row, index) => (
              <Select
                size="small"
                className={styles.full}
                value={row.repair}
                onChange={(v) => patch(index, { repair: v })}
                options={REPAIR_RESPONSIBILITIES.map((r) => ({
                  value: r,
                  label: REPAIR_RESPONSIBILITY_LABELS[r],
                }))}
              />
            ),
          },
          {
            title: '備註',
            render: (_, row, index) => (
              <Input
                size="small"
                placeholder="選填"
                value={row.note}
                onChange={(e) => patch(index, { note: e.target.value })}
              />
            ),
          },
          {
            title: '',
            width: 44,
            render: (_, __, index) => (
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined />}
                onClick={() => onChange(rows.filter((_, i) => i !== index))}
              />
            ),
          },
        ]}
      />
      <Space.Compact className={styles.vocabPick}>
        <Select
          size="small"
          showSearch
          className={styles.full}
          placeholder="從設備詞彙庫挑一項加列"
          value={picked}
          onChange={setPicked}
          options={vocabulary.map((v) => ({ value: v.name, label: v.name }))}
        />
        <Button size="small" icon={<PlusOutlined />} disabled={!picked} onClick={addRow}>
          加一列
        </Button>
      </Space.Compact>
    </Flex>
  );
}

/** 升版提示（規格 §12）：草稿綁的範本或已勾條款有新版時提示可重建，按不按由出租人決定。 */
function TemplateUpgradeNotice({
  fields,
  contractType,
  onUpgrade,
  disabled,
}: {
  fields: LeaseUiFields;
  contractType: ContractType;
  onUpgrade: () => void;
  disabled?: boolean;
}) {
  // 範本與選用條款庫依合約類型取：包租與轉租合約有自己的範本，沒有選用條款
  const template = currentTemplate(contractType) ?? undefined;
  const notice = upgradeNotice(fields, { template, library: optionalClausesFor(contractType) });
  if (!notice.hasUpgrade) return null;
  const parts = [
    ...(notice.template ? [`範本 v${notice.template.from} → v${notice.template.to}`] : []),
    ...notice.clauses.map((c) => `${c.title} v${c.from} → v${c.to}`),
  ];
  return (
    <Alert
      type="warning"
      showIcon
      title="平台已有新版條文，可升版重建"
      description={`${parts.join('、')}。這份草稿目前用的是建立當時的版本，升版會重新快照最新條文；不升版也能照樣送簽。`}
      action={
        <Button size="small" onClick={onUpgrade} disabled={disabled}>
          升版重建
        </Button>
      }
    />
  );
}

function money(value: number | null | undefined): string {
  return value == null ? '—' : `$${Number(value).toLocaleString()}`;
}

/** 押金超過 2 個月租金的警告（P0-10 規則 7）：只提醒，不擋下一步也不擋送簽。 */
function DepositWarningAlert({ warning }: { warning: DepositWarning | null }) {
  if (!warning) return null;
  return <Alert type="warning" showIcon title="押金高於 2 個月租金" description={warning.message} />;
}

/** 第①步：物件快照、分流條件（共用的 routingPanel）、範本、選用條款與升版提示。 */
function LeasePropertyStep({
  fields,
  routingPanel,
  saving,
  onFieldsChange,
  onCommitFields,
  contractType,
}: PropertyStepProps<LeaseUiFields> & { contractType: ContractType }) {
  const changeClauses = (clauses: LeaseUiFields['clauses']) => onFieldsChange({ ...fields, clauses });
  // 升版重建＝重新快照最新範本版本與已勾條款條文（v1→v2 一併把舊設備欄位轉成附件列），
  // 並立刻存檔（出租人按了才會動）
  const upgradeTemplate = () => {
    void onCommitFields(upgradeDraftFields(fields), '已升版重建，條文換成平台最新版本');
  };
  const equipmentItems = contractEquipmentAnnex(fields);
  return (
    <>
      <Card size="small" title="出租物件">
        <Descriptions
          column={1}
          size="small"
          items={[
            { key: 'name', label: '物件', children: fields.propertyName || '—' },
            { key: 'address', label: '地址', children: fields.propertyAddress || '—' },
            { key: 'type', label: '型態', children: fields.propertyType || '—' },
            {
              key: 'size',
              label: '坪數',
              children: fields.propertySize != null ? `${fields.propertySize} 坪` : '—',
            },
            {
              key: 'equipment',
              label: '附屬設備',
              children: equipmentItems.length ? equipmentItems.map(formatEquipmentItem).join('、') : '—',
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className={`type-caption ${styles.note}`}>
          物件資料在建立草稿時已帶入成快照，之後修改物件不影響這份合約。要換物件請回合約列表另建一份草稿。
        </Typography.Paragraph>
      </Card>
      <Card size="small">{routingPanel}</Card>
      <Card size="small" title="範本與選用條款">
        <Flex vertical gap="middle">
          <TemplateNotice contractType={contractType} />
          {optionalClausesFor(contractType).length > 0 && <OptionalClauseChecklist fields={fields} onChange={changeClauses} />}
          <TemplateUpgradeNotice fields={fields} contractType={contractType} onUpgrade={upgradeTemplate} disabled={saving} />
          <Typography.Paragraph type="secondary" className={`type-caption ${styles.note}`}>
            選用條款在勾選當下快照，平台之後改版不影響這份合約。
          </Typography.Paragraph>
        </Flex>
      </Card>
    </>
  );
}

/** 第②步：雙方資訊、租金與租期、其他約定事項與設備附件。 */
function LeaseFieldsStep({
  form,
  fields,
  labels,
  lockedPartyRoles,
  practitionerSlot,
  onFieldsChange,
  onDirty,
  contractType,
}: FieldsStepProps<LeaseUiFields> & { contractType: ContractType }) {
  // 現況確認附件（MIL-71）：只有簽章分流規則表要求的組合（轉租）才顯示，其他組合沒有這個區塊
  const statusAnnexShown = statusAnnexRequired(fields.routing, contractType);
  // 包租與轉租合約的設備列在租賃標的條文，沒有範本版本之分，也沒有設備附件頁
  const equipmentInClauses = contractType !== LEASE_TYPE;
  // 轉租的乙方在畫面上叫「次承租人」。合約 PDF 與條文的稱謂照 labels，不受影響（MIL-263 段一）
  const partyBTitle = wizardPartyBLabel(contractType, labels.partyB);
  // 包租契約書範本 v4 起：立約日、附件一與附件三（#855）
  const hasMasterAnnexes = contractType === 'master_lease' && usesConditionAnnex(fields);
  const extraLabel = LEASE_FAMILY_EXTRA_CLAUSE_LABELS[contractType] ?? extraClauseLabel(fields);
  const statusAnnex = fields.statusAnnex ?? defaultStatusAnnex();
  const changeStatusAnnex = (next: StatusAnnex) => onFieldsChange({ ...fields, statusAnnex: next });
  // 欄位步驟邊填邊判斷：表單的值還沒併回 fields 快照前，警告要跟著輸入即時更新
  const watchedRent = Form.useWatch('rent', form);
  const watchedDeposit = Form.useWatch('deposit', form);
  const fieldsStepDepositWarning = depositWarning(watchedRent, watchedDeposit);
  const partyALocked = lockedPartyRoles.includes('party_a');
  const partyBLocked = lockedPartyRoles.includes('party_b');
  // 設備附件同理：改完先放記憶體，按「下一步」時隨草稿一起存
  const changeAnnex = (equipmentAnnex: EquipmentAnnexRow[]) => onFieldsChange({ ...fields, equipmentAnnex });
  // 編輯器綁在原始快照上：名稱打到剩空字串時整列不會被正規化掉；
  // v1 舊草稿沒有這一欄，先由舊的設備欄位轉一份出來當編輯起點。
  const annexRows = fields.equipmentAnnex ?? contractEquipmentAnnex(fields);
  const annexSummary = equipmentAnnexSummary(fields);
  return (
    <>
      <Form form={form} layout="vertical" size="small" requiredMark onValuesChange={onDirty}>
        <Flex vertical gap="middle">
          <Card size="small" title="雙方資訊">
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item
                  name="landlordName"
                  label={`${labels.partyA}姓名`}
                  rules={partyALocked ? [] : [{ required: true, message: `請輸入${labels.partyA}姓名` }]}
                >
                  <Input disabled={partyALocked} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="landlordEmail"
                  label={`${labels.partyA} Email`}
                  rules={partyALocked ? [] : [{ required: true, type: 'email', message: `請輸入有效的${labels.partyA} Email` }]}
                >
                  <Input disabled={partyALocked} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="tenantName"
                  label={`${partyBTitle}姓名`}
                  rules={partyBLocked ? [] : [{ required: true, message: `請輸入${partyBTitle}姓名` }]}
                >
                  <Input disabled={partyBLocked} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="tenantEmail"
                  label={`${partyBTitle} Email`}
                  rules={partyBLocked ? [] : [{ required: true, type: 'email', message: `請輸入有效的${partyBTitle} Email` }]}
                >
                  <Input disabled={partyBLocked} />
                </Form.Item>
              </Col>
              {hasSubleaseAddress(contractType) && <SubleaseMailingAddressField />}
            </Row>
            {practitionerSlot}
          </Card>

          <Card size="small" title="租金與租期">
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item name="rent" label="月租金（元）" rules={[{ required: true, message: '請輸入月租金' }]}>
                  <InputNumber min={0} step={1000} className={styles.full} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="deposit" label="押金（元）">
                  <InputNumber min={0} step={1000} className={styles.full} />
                </Form.Item>
              </Col>
              {fieldsStepDepositWarning && (
                <Col span={24}>
                  <Form.Item>
                    <DepositWarningAlert warning={fieldsStepDepositWarning} />
                  </Form.Item>
                </Col>
              )}
              {/* ui-exempt K15: 租期起日與迄日短而相關 */}
              <Col span={8}>
                <Form.Item name="startDate" label="租期起日" rules={[{ required: true, message: '請選擇租期起日' }]}>
                  <DatePicker className={styles.full} />
                </Form.Item>
              </Col>
              {/* ui-exempt K15: 租期起日與迄日短而相關 */}
              <Col span={8}>
                <Form.Item name="endDate" label="租期迄日" rules={[{ required: true, message: '請選擇租期迄日' }]}>
                  <DatePicker className={styles.full} />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="payDay" label="每月付款日">
                  <InputNumber min={1} max={28} className={styles.full} />
                </Form.Item>
              </Col>
            </Row>
            {hasMasterAnnexes && (
              <Form.Item name="contractDate" label="立約日" extra="印在契約書、附件二與附件三。" rules={[{ required: true, message: '請選擇立約日' }]}>
                <DatePicker />
              </Form.Item>
            )}
            <Form.Item name="extra" label={`其他約定事項（${extraLabel}）`} className={styles.flush}>
              <Input.TextArea rows={3} placeholder="無則留空" />
            </Form.Item>
          </Card>

          {hasLeaseScope(contractType) && <LeaseScopeCard form={form} />}
        </Flex>
      </Form>

      {/* 範本 v4 的附屬設備在附件一第 12 項填，不另放一張卡 */}
      {!hasMasterAnnexes && <Card size="small" title="設備附件（附屬設備清單）">
        {equipmentInClauses ? (
          <Alert
            type="info"
            showIcon
            title="附屬設備列在租賃標的條文，不另產出附件頁"
            description={annexSummary.length ? `目前品項：${annexSummary.join('、')}。` : '目前沒有附屬設備。'}
          />
        ) : usesEquipmentAnnex(fields) ? (
          <Flex vertical gap="small">
            <Typography.Paragraph type="secondary" className={`type-caption ${styles.note}`}>
              由物件的設備清單帶入，可逐約增刪列、調整數量與修繕責任；產出的合約以「詳如附件」引用這張清單，
              清單本身另成一頁排在簽署欄之後。修繕責任預設{TERMS.lessor}。
            </Typography.Paragraph>
            <EquipmentAnnexEditor rows={annexRows} onChange={changeAnnex} />
          </Flex>
        ) : (
          // v1 草稿的附屬設備仍寫在主約本文（ADR-0005 不回溯）：這裡只唸不編，升版後才開放附件編輯
          <Alert
            type="info"
            showIcon
            title="此草稿綁定範本 v1，附屬設備列在主約本文，不產出附件頁"
            description={
              annexSummary.length
                ? `目前品項：${annexSummary.join('、')}。升版為 v2 後，才能逐約編輯設備附件。`
                : '目前沒有附屬設備。升版為 v2 後，才能逐約編輯設備附件。'
            }
          />
        )}
      </Card>}

      {hasMasterAnnexes && (
        <>
          <ConditionAnnexCard annex={fields.conditionAnnex ?? conditionAnnexFromEquipment(contractEquipmentAnnex(fields))} onChange={(conditionAnnex) => onFieldsChange({ ...fields, conditionAnnex })} />
          <RepairAnnexCard annex={fields.repairAnnex ?? blankRepairAnnex()} onChange={(repairAnnex) => onFieldsChange({ ...fields, repairAnnex })} />
        </>
      )}

      {statusAnnexShown && (
        <Card size="small" title={`${STATUS_ANNEX_TITLE}（${STATUS_ANNEX_LEGAL_NAME}）`}>
          <Flex vertical gap="small">
            <Typography.Paragraph type="secondary" className={`type-caption ${styles.note}`}>
              {contractType === LEASE_TYPE ? `承租人是包租業者的${documentNameOf(LEASE_TYPE)}` : documentNameOf(contractType)}必附。每一項選擇狀態，有瑕疵的項目要填備註。附件另成一頁排在簽署欄之後，
              與合約同一份文件送簽，並由執業人員簽章。項目清單為第 {STATUS_ANNEX_VERSION} 版。
            </Typography.Paragraph>
            <StatusAnnexEditor annex={statusAnnex} onChange={changeStatusAnnex} />
          </Flex>
        </Card>
      )}
    </>
  );
}

/** 確認頁：押金超過 2 個月租金的警告，放在簽署順序說明之下。 */
function LeaseConfirmNotices({ fields }: { fields: LeaseUiFields }) {
  return <DepositWarningAlert warning={depositWarning(fields.rent, fields.deposit)} />;
}

/** 確認頁摘要的租賃合約部分，從物件到其他約定事項。執業人員、簽署序列與簽署區由共用流程接在後面。 */
function leaseSummaryItems(fields: LeaseUiFields, { labels }: SummaryContext, contractType: ContractType) {
  const selected = clauseSnapshots(fields);
  const annexSummary = equipmentAnnexSummary(fields);
  // 確認頁都是草稿，必附時一定有內容（沒填過就是全部未填）
  const statusAnnexLines = (() => {
    const annex = statusAnnexOf('draft', contractType, fields);
    return annex ? statusAnnexSummary(annex) : [];
  })();
  return [
    { key: 'property', label: '物件', span: 2, children: fields.propertyName || '—' },
    { key: 'address', label: '地址', span: 2, children: fields.propertyAddress || '—' },
    {
      key: 'landlord',
      label: labels.partyA,
      children: `${fields.landlordName}（${fields.landlordEmail}）`,
    },
    {
      key: 'tenant',
      label: wizardPartyBLabel(contractType, labels.partyB),
      children: `${fields.tenantName}（${fields.tenantEmail}）`,
    },
    { key: 'rent', label: '月租金', children: money(fields.rent) },
    { key: 'deposit', label: '押金', children: money(fields.deposit) },
    { key: 'lease', label: '租期', children: `${fields.startDate} ~ ${fields.endDate}` },
    ...(hasLeaseScope(contractType)
      ? [{ key: 'scope', label: LEASE_SCOPE_TEXT.summaryLabel, span: 2, children: fields.terms?.scope === 'part' ? LEASE_SCOPE_TEXT.summaryPart(fields.terms.scopeNote ?? '') : LEASE_SCOPE_TEXT.summaryWhole }]
      : []),
    ...(hasSubleaseAddress(contractType)
      ? [{ key: 'partyBAddress', label: SUBLEASE_MAILING_ADDRESS_LABEL, span: 2, children: fields.terms?.partyB?.mailingAddress || '—' }]
      : []),
    { key: 'payDay', label: '每月付款日', children: fields.payDay != null ? `${fields.payDay} 日` : '—' },
    { key: 'template', label: '範本', span: 2, children: `${templateLabel(fields, currentTemplate(contractType) ?? undefined)}（${currentTemplate(contractType)?.provider ?? '平台提供'}）` },
    ...(optionalClausesFor(contractType).length === 0
      ? []
      : [
    {
      key: 'clauses',
      label: '選用條款',
      span: 2,
      children: selected.length ? (
        <Space size={4} wrap>
          {selected.map((clause) => (
            <Tag key={clause.id}>
              {clause.title} v{clause.version}
            </Tag>
          ))}
        </Space>
      ) : (
        '（未勾選）'
      ),
    },
          ]),
    {
      key: 'equipmentAnnex',
      label: '設備附件',
      span: 2,
      children: annexSummary.length ? (
        <Space orientation="vertical" size={2}>
          {annexSummary.map((line) => (
            <Typography.Text key={line}>{line}</Typography.Text>
          ))}
        </Space>
      ) : (
        '（無附屬設備）'
      ),
    },
    ...(statusAnnexLines.length > 0
      ? [
          {
            key: 'statusAnnex',
            label: STATUS_ANNEX_TITLE,
            span: 2,
            children: (
              <Space orientation="vertical" size={2}>
                {statusAnnexLines.map((line) => (
                  <Typography.Text key={line}>{line}</Typography.Text>
                ))}
              </Space>
            ),
          },
        ]
      : []),
    ...(contractType === 'master_lease' && usesConditionAnnex(fields)
      ? [
          { key: 'contractDate', label: '立約日', children: fields.contractDate || '—' },
          { key: 'conditionAnnex', label: '附件一', children: annexProgress(conditionAnnexIssues(fields.conditionAnnex).length) },
          { key: 'repairAnnex', label: '附件三', children: annexProgress(repairAnnexIssues(fields.repairAnnex).length) },
          { key: 'subleaseConsent', label: '附件二', children: '由契約帶出，和契約書一起送給出租人簽' },
        ]
      : []),
    { key: 'extra', label: '其他約定事項', span: 2, children: fields.extra || '（無）' },
  ];
}

const annexProgress = (missing: number) => (missing === 0 ? '都已填完' : `還有 ${missing} 個項目要處理`);

/** GET /api/contracts/[id] 載入欄位到第②步表單的值。 */
interface LeaseFormValues {
  landlordName?: string;
  landlordEmail?: string;
  tenantName?: string;
  tenantEmail?: string;
  rent?: number | null;
  deposit?: number | null;
  startDate?: dayjs.Dayjs | null;
  endDate?: dayjs.Dayjs | null;
  payDay?: number | null;
  /** 包租契約書範本 v4 起才有。 */
  contractDate?: dayjs.Dayjs | null;
  extra?: string;
  /** 包租與轉租合約才有（MIL-211 畫面段甲）。 */
  terms?: LeaseTermsFormValues;
}

/**
 * 租賃類合約的建約畫面：租賃合約、包租合約與轉租合約共用（MIL-199）。
 * 版面與文字相同，差別只在範本、選用條款、設備附件、現況確認附件與其他約定事項的條號，這些依合約類型取。
 */
export function createLeaseWizardUi(contractType: ContractType): SingleFieldsWizardUi<LeaseUiFields> {
  return {
    PropertyStep: (props) => <LeasePropertyStep {...props} contractType={contractType} />,
    FieldsStep: (props) => <LeaseFieldsStep {...props} contractType={contractType} />,
    ConfirmNotices: LeaseConfirmNotices,
    summaryItems: (fields, context) => leaseSummaryItems(fields, context, contractType),
    ...leaseFormHandlers(contractType),
  };
}

const leaseFormHandlers = (contractType: ContractType): Pick<WizardTypeUi<LeaseUiFields>, 'formValuesOf' | 'mergeFormValues' | 'partyFormValues'> => ({

  formValuesOf(fields) {
    return {
      landlordName: fields.landlordName,
      landlordEmail: fields.landlordEmail,
      tenantName: fields.tenantName,
      tenantEmail: fields.tenantEmail,
      rent: fields.rent,
      deposit: fields.deposit,
      startDate: fields.startDate ? dayjs(fields.startDate) : null,
      endDate: fields.endDate ? dayjs(fields.endDate) : null,
      payDay: fields.payDay,
      extra: fields.extra,
      ...(contractType === 'master_lease' ? { contractDate: fields.contractDate ? dayjs(fields.contractDate) : null } : {}),
      ...(hasLeaseScope(contractType) ? { terms: leaseTermsFormValuesOf(fields.terms) } : {}),
    } satisfies LeaseFormValues;
  },

  // 把表單當下的值併回合約欄位快照（物件相關欄位在建立草稿時已帶入，不在表單編輯）
  mergeFormValues(base, values) {
    const v = values as LeaseFormValues;
    const merged: LeaseUiFields = mergeEditableFields(base, {
      ...v,
      startDate: v.startDate ? v.startDate.format('YYYY-MM-DD') : '',
      endDate: v.endDate ? v.endDate.format('YYYY-MM-DD') : '',
    });
    // terms 是巢狀路徑，表單值裡的 terms 只有範圍與通訊地址。其餘選項由 base 保留
    const terms = mergeLeaseTerms(base.terms, v.terms, contractType);
    if (terms) merged.terms = terms;
    if ('contractDate' in v) merged.contractDate = v.contractDate ? v.contractDate.format('YYYY-MM-DD') : '';
    return merged;
  },

  partyFormValues(role: ContractPartyRole, person) {
    const values: Record<string, string> =
      role === 'party_a'
        ? { landlordName: person.name, landlordEmail: person.email }
        : { tenantName: person.name, tenantEmail: person.email };
    return values;
  },
});

export const leaseWizardUi = createLeaseWizardUi('lease');
export const masterLeaseWizardUi = createLeaseWizardUi('master_lease');
export const subleaseWizardUi = createLeaseWizardUi('sublease');
