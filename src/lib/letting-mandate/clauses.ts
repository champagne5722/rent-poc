// 房屋委託租賃契約書的條文（#862、ADR-0112）。
//
// 依內政部「房屋委託租賃契約書範本」逐條撰寫（91 年 3 月 13 日台內中地字第 0910083195 號公告）。條號就是範本的條號。
// 條文鎖定，只有填寫處與勾選框隨欄位變動，測試拿空白契約和官方原文逐字比對。
// 範本沒有專任條款，所以預設是一般委託。委託人勾選專任時，第六條才加入注意事項第三點列的專任條文（#862）。
// 只有純函式，沒有 fs，client 端也能引用。

import { clauseNumeral } from '../contract-clauses';
import type { NoticeClause } from '../lease-family-clauses';
import { BLANK, box, fill, fillAmount, rocDate } from '../official-forms';
import type { SigningMethod } from '../signing-module/provider';
import type { EquipmentItem } from '../types';
import type { LettingMandateFields, LettingParking, LettingPeriod } from './types';

export interface LettingMandateClause extends NoticeClause {
  /** 範本的條號。 */
  article: number;
}

/** 第二條列出的設備與單位，順序照範本。沒有單位的項目範本只有勾選框。 */
const EQUIPMENT: readonly (readonly [string, string])[] = [
  ['電視', '台'], ['冰箱', '台'], ['冷氣', '台'], ['中央空調系統', ''], ['沙發', '組'], ['床組', '套'], ['窗簾', '組'], ['燈飾', '件'],
  ['梳妝台', '件'], ['電話', '具'], ['熱水器', '台'], ['排油煙機', ''], ['流理台', ''], ['瓦斯爐', ''], ['天然瓦斯', ''],
];

function equipmentText(equipment: readonly EquipmentItem[]): string {
  const listed = EQUIPMENT.map(([name, unit]) => {
    const item = equipment.find((e) => e.name.trim() === name);
    if (unit) return `${box(item !== undefined)}${name}${fill(item?.quantity)}${unit}`;
    return `${box(item !== undefined)}${name}${item && item.quantity > 1 ? `×${item.quantity}` : ''}`;
  });
  const others = equipment.filter((e) => !EQUIPMENT.some(([name]) => name === e.name.trim()));
  return [...listed, `${box(others.length > 0)}其他${fill(others.map((e) => `${e.name}×${e.quantity}`).join('、'))}。`].join('　');
}

const POSITION_TEXT = { above: '地上', surface: '地面', under: '地下' } as const;

function parkingText(p: LettingParking | null): string {
  return `車位：${p?.position ? POSITION_TEXT[p.position] : '地上（面、下）'}${box(p?.access === 'ramp')}坡道式${box(p?.access === 'lift')}升降式第${fill(
    p?.accessLevel,
  )}層${box(p?.kind === 'flat')}平面式${box(p?.kind === 'mechanical')}機械式停車位第${fill(p?.level)}層，編號第${fill(p?.number)}號車位。`;
}

/** 「□＿年□＿月」這類二選一的數量。 */
function periodText(period: LettingPeriod | null, monthLabel: string): string {
  const part = (unit: 'year' | 'month', label: string) => `${box(period?.unit === unit)}${fill(period?.unit === unit ? period.count : null)}${label}`;
  return `${part('year', '年')}${part('month', monthLabel)}`;
}

/** 注意事項第三點列的專任條文。 */
const EXCLUSIVE_LINE = '四、委託人在委託期間內，不得自行出租或另行委託其他第三者從事與受託人同樣的仲介行為。';

/**
 * 第十七條。線上簽署沒有紙本的份數，改寫成電子文件（電子簽章法第 4 條：功能上等同於實體文件及簽章；
 * 第 5 條第 1 項到第 4 項：得用電子文件與電子簽章，相對人要先同意或有反對的機會）。紙本簽署用範本原文。
 */
const COPIES_LINE: Readonly<Record<SigningMethod, string>> = {
  online: '本契約以電子文件作成，經雙方以電子簽章簽署，雙方各自下載保存，效力相同，並自簽約日起生效。',
  paper: '本契約壹式貳份，由雙方各執乙份為憑，並自簽約日起生效。',
};

function bodies(f: LettingMandateFields, method: SigningMethod): readonly (readonly [title: string, lines: readonly string[]])[] {
  const p = f.property;
  return [
    [
      '委託租賃之標的及租賃範圍、房屋現況',
      [
        '一、房屋標示：',
        `所有權人：${fill(p.owners)}`,
        `縣市、市區鄉鎮、路街、段、巷、弄、號、樓：${fill(p.address)}`,
        `建築物完成日期：民國${rocDate(p.completedOn)}`,
        `租賃範圍及面積（平方公尺）：主建物${fill(p.mainArea)}，附屬建物${fill(p.annexArea)}，共用部分${fill(p.sharedArea)}`,
        `建號：${fill(p.buildingNo)}，權利範圍：${fill(p.rightsScope)}`,
        `共用部分之建號：${fill(p.sharedBuildingNo)}，權利範圍：${fill(p.sharedRightsScope)}`,
        `有無設定他項權利、權利種類：${fill(p.encumbrance)}`,
        `有無租賃或占用之情形：${fill(p.occupancy)}`,
        `備註：${fill(p.note)}`,
        `二、${parkingText(f.parking)}`,
        '三、使用範圍：',
        `（一）房屋${box(f.use.wholeHouse)}全部${box(f.use.floor !== '')}${fill(f.use.floor)}樓${box(f.use.rooms !== '')}房間${fill(f.use.rooms)}間${box(
          f.use.roomNo !== '',
        )}第${fill(f.use.roomNo)}室。`,
        `（二）車位${box(f.use.parking === 'whole')}全部${box(f.use.parking === 'part_time')}${fill(f.use.parkingTime)}（日、夜間）。`,
        `（三）其他：${fill(f.use.other)}。`,
        '四、房屋現況',
        `${box(f.condition.kind === 'owner_occupied')}房屋所有權人自行使用。`,
        `${box(f.condition.kind === 'vacant')}現為空屋無人使用。`,
        `${box(f.condition.kind === 'tenanted')}現有${fill(f.condition.tenantName)}承租，租期至${rocDate(f.condition.tenancyEnd)}屆滿，由委託人負責令其遷離。`,
        `${box(f.condition.kind === 'other')}其他${fill(f.condition.note)}。`,
      ],
    ],
    ['租賃標的附屬設備', ['租賃之附屬設備有：', equipmentText(f.equipment)]],
    ['委託期間', [`委託期間自民國${rocDate(f.termStart)}起至${rocDate(f.termEnd)}止。`]],
    [
      '委託租賃之主要條件',
      [
        '一、租金：',
        `每個月新台幣${fillAmount(f.rent)}元整，每期收款${periodText(f.collectEvery, '個月')}份租金以${box(f.paymentMethod === 'cash')}現金${box(
          f.paymentMethod === 'bill',
        )}票據${box(f.paymentMethod === 'other')}${fill(f.paymentNote)}收取租金。`,
        `二、${box(f.deposit !== null)}擔保金新台幣${fillAmount(f.deposit)}元整。`,
        `三、${box(f.keyMoney !== null)}押租金新台幣${fillAmount(f.keyMoney?.amount)}元整，${box(f.keyMoney?.extraRent === false)}不另收租金。${box(
          f.keyMoney?.extraRent === true,
        )}另收租金。`,
        `四、本房屋係出租供${fill(f.purpose)}之使用。${box(f.subletting === 'allowed')}得轉租。${box(f.subletting === 'not_allowed')}不得轉租。`,
        `五、租賃期間為${periodText(f.leaseTerm, '月')}。`,
        `六、${fill(f.otherTerms)}。`,
      ],
    ],
    [
      '服務報酬',
      [
        `受託人於租賃成立時，得向委託人收取服務報酬，其數額為實際成交租金之${fill(
          f.feeMonths,
        )}個月（最高不得超過中央主管機關之規定）；如以押租金所生利息為租金者，其利率以雙方約定為之，未約定者依法定利率。`,
        `前項受託人之服務報酬，委託人於與承租人簽訂租賃契約時，支付服務報酬之百分之${fill(f.feeOnSigningPercent)}，於交付房屋時支付百分之${fill(
          f.feeOnDeliveryPercent,
        )}。`,
      ],
    ],
    [
      '委託人之義務',
      [
        '一、簽約代理人代理委託人簽立委託租賃契約書者，應檢附委託人之授權書交付受託人。',
        `二、委託人係將房屋${box(f.mandatorSubleasing === 'whole')}全部${box(
          f.mandatorSubleasing === 'part',
        )}一部轉租時，應提示原出租人同意書及原租賃契約書（已載明有轉租約定者為限）。`,
        `三、委託人應交付本房屋之權狀影本、使用執照影本、鑰匙、${fill(f.handoverItems)}予受託人，如有住戶規約等，一併提供其影本。`,
        ...(f.exclusive ? [EXCLUSIVE_LINE] : []),
      ],
    ],
    [
      '受託人之義務',
      [
        '一、受託人於簽約前，應據實提供該公司（或商號）近三個月之成交行情，供委託人訂定租金之參考；不得隱匿或為不實說明。',
        '二、受託人受託仲介租賃所做市場調查、廣告企劃、租賃交涉、諮商服務、差旅出勤等活動與支出，除有第十一條之情形外，均由受託人負責及負擔，受託人不得以任何理由請求委託人補貼。',
        '三、受託人仲介過程中與有意承租相對人說明時，應以經委託人簽章之「租賃契約書草約」提供相對人審閱。',
        '四、受託人應隨時依委託人之查詢，向委託人報告仲介活動及有無要約之情形。',
        '五、受託人於仲介租賃成交時，應協助辦理有關交屋手續。',
        '六、受託人應依委託人之請求，提供相關廣告文案資料予委託人。',
        '七、委託人交付於受託人之各種資料文件，不得移供他用。',
      ],
    ],
    [
      '代收租屋定金',
      [
        `委託人${box(f.depositCollection === 'agreed')}同意${box(f.depositCollection === 'not_agreed')}不同意授權受託人代為收受租屋定金。`,
        '受託人經委託人授權代為收受租屋定金，應於收受前項定金後二十四小時內送達委託人。但如因委託人之事由致無法送達者，不在此限。',
        '有前項但書情形者，受託人應於二日內寄出書面通知說明收受定金及無法送達之情形通知委託人。',
      ],
    ],
    [
      '沒收定金之處理',
      [
        `承租人支付定金後，如不租，致定金由委託人沒收者，應支付該沒收定金之百分之${fill(
          f.forfeitedDepositPercent,
        )}予受託人，以作為該次委託租賃服務之支出費用，且不得就該次再收取服務報酬。`,
      ],
    ],
    [
      '租賃契約之簽訂及房屋之交付',
      ['受託人依本契約仲介完成時，委託人應與受託人所仲介成交之承租人簽定「房屋租賃契約書」及辦理相關交屋手續。'],
    ],
    [
      '終止契約時委託人之責任',
      [
        '尚未仲介成交前，因可歸責於委託人之事由而終止時，委託人應支付受託人必要之仲介租賃服務費用。',
        '前項費用視已進行之委託期間等實際情形，由受託人檢據向委託人請領之。但最高不得超過第五條原約定服務報酬。',
      ],
    ],
    [
      '視為仲介成立',
      [
        '受託人已提供委託人曾經仲介之客戶名單，而委託人於委託期間屆滿後二個月內，逕與該名單內之客戶成交者，視為受託人已完成仲介之義務，委託人仍應支付第五條約定之服務報酬，並應全額一次付予受託人。',
      ],
    ],
    ['廣告張貼', [`委託人${box(f.advertising === 'agreed')}同意${box(f.advertising === 'not_agreed')}不同意受託人於本租賃標的上張貼租賃廣告。`]],
    [
      '通知送達',
      [
        '委託人及受託人雙方所為之徵詢、洽商或通知辦理事項，如以書面通知時，均依本契約所載之通訊地址為準，如任何一方遇有通訊地址變更時，應即以書面通知他方，其因拒收或無法送達而遭退回者，均以郵寄日視為已依本契約受通知。',
      ],
    ],
    ['疑義之處理', ['本契約各條款如有疑義時，應為有利於委託人之解釋。']],
    [
      '爭議處理',
      [
        '因本契約發生爭議，雙方同意：',
        `${box(f.dispute === 'court')}除專屬管轄及小額訴訟外，以租賃標的所在地之地方法院為第一審管轄法院。`,
        `${box(f.dispute === 'arbitration')}依仲裁法規定進行仲裁。`,
      ],
    ],
    ['契約分存', [COPIES_LINE[method]]],
    ['未盡事宜之處置', ['本契約如有未盡事宜，依相關法令、習慣及平等互惠與誠實信用原則公平解決之。']],
  ];
}

/**
 * 18 條條文。欄位進、條文出，空白欄位印底線。
 * @param method 簽署方式。第十七條的份數寫法依它決定。
 */
export function buildLettingMandateClauses(fields: LettingMandateFields, method: SigningMethod): LettingMandateClause[] {
  return bodies(fields, method).map(([title, lines], index) => {
    const article = `第${clauseNumeral(index + 1)}條`;
    return { article: index + 1, title: `${article}　${title}`, body: lines.join('\n'), notice: `房屋委託租賃契約書範本${article}` };
  });
}

/** 前言。 */
export function lettingMandatePreamble(f: LettingMandateFields): string {
  // 範本的填寫處後面接「公司（或商號）」，填了名稱就不重複印
  const mandatary = f.mandataryName.trim() || `${BLANK}公司（或商號）`;
  return `受託人${mandatary}接受委託人${fill(f.mandatorName)}之委託仲介出租下列房屋，經雙方同意訂定本契約條款如下，以資共同遵守：`;
}

/** 封面的契約審閱權：本文、受託人簽章、委託人簽章。 */
export function lettingMandateReviewText(deliveredOn: string | null): readonly [body: string, mandatary: string, mandator: string] {
  return [`本契約於中華民國${rocDate(deliveredOn)}經委託人攜回審閱。（契約審閱期間至少為三日）`, '受託人簽章：', '委託人簽章：'];
}
