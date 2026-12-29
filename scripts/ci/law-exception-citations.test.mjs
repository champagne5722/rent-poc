// PE-RENT-070 的自動檢查（#1748）：引了條號，卻掉了同一條的觸發事件、適用前提或但書。同一種錯連續七次審查都出現。
//
// 四種檢查：
//   一、關鍵前提：PREMISES 是唯一的一張「條文必須帶的關鍵前提」表。引用那一條，同一段就要寫出那個前提。
//   二、固定案例：退預收租金，「契約、終止原因、誰退、退給誰」對直接依據（REFUND_CASES）。三份文件的對照表要和它一樣，內文也要提到每一種有依據的情形。
//   三、義務清單（查證全文第十節）：每一條都要指到 ADR-0126 真的有的規則；寫「不適用」的要說明平台的功能為什麼用不到；四份公告同一個主題要逐份都有列（SYMMETRY）。
//   四、引用包租公告（只有 108 年版）的規則：從 ADR-0126 掃出來，和文件裡那一行比對，不靠手抄。
// 新增一種漏寫時，在表裡加一筆並附上原句，不要另寫一支檢查。
//
// 以下說的是第一種。
// 做法：PREMISES 每一筆記「引用哪一條 → 同一段至少要出現哪種字」，並附一句會被擋下的例句。
//   「同一段」是檔案裡的一行：表格一列、清單一項或一個段落。每一列都要能單獨讀（ADR-0126 開頭），所以不看上下行。
//   義務清單的「依據」欄只寫點次，公告名稱在小節標題，所以檢查時把小節的公告名稱補在那一列前面。
//   法名往後帶到下一個法名為止：「民法第 453、454 條」「條例第 10 條第 1 項、第 11 條第 1 項」都認得。點次寫國字或阿拉伯數字、「第十三到十五點」這種範圍都認得。
//   條例（租賃住宅市場發展及管理條例）整部有適用前提：施行前訂的舊約不適用（第 40 條第 3 項）。
//   所以把條例的任何一條當成法條引用時，同一段都要寫施行前舊約怎麼辦，不能只靠文件開頭的適用範圍。
//   有些前提只在談到那件事時才要寫（談到書面通知，才要寫公告），條件放在 when。
// 範圍：FILES 列的三個檔，加查證全文第十節的義務清單。查證全文的其他部分太長，結論與條號常分開寫，不在範圍。
//
// 確實不相關時，在同一行加放行註記，寫明是哪一條與理由（預覽時看不到；多條用「、」隔開）：
//   <!-- 例外不寫：民法第 549 條；理由：這一行只列核對過的條號 -->
//
// 擋不住的：
//   - 只提醒漏寫，不判斷寫得對不對。字出現了就通過，即使意思寫反，或那個字說的是別的事。
//     一列寫好幾件事時（ADR-0126 第 13 節），別件事的字也算數。
//   - 表裡沒有的條文，以及表裡條文的其他前提。
//   - 只列條號、沒有寫成「法條」的紀錄列。條例的適用前提只在寫「法條：」「是法條」或白話版的「租賃住宅條例」時檢查。
//   - 沒寫條號或法名的句子（「依法」「法律規定」）、國字條號（第四百五十四條），「條之 1」接在範圍後面的號碼。
//   - 放行的理由、「不適用」的理由合不合理，要靠審查的人看。
//   - 固定案例、義務清單與對稱表是人讀條文寫的。檢查只看文件一不一致，不會自己讀法條；法條漏列一條時抓不到。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

const FILES = [
  'docs/adr/0126-asset-rules-follow-taiwan-law-each-rule-names-its-source.md',
  'docs/research/asset-rules-law-2026-12-28/summary.md',
  'GLOSSARY.md',
];
const [ADR, SUMMARY] = FILES;
const RESEARCH = 'docs/research/asset-rules-law-2026-12-28/README.md';
const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');
const cells = (row) => row.split('|').slice(1, -1).map((c) => c.trim());

// 條文必須帶的關鍵前提：觸發事件、適用前提、但書或例外。
// cite：引用哪一條（法名與條號或點次；同一件事寫在好幾份公告時用陣列；「條例任何一條」是整部條例）。when：談到這件事才檢查，沒寫就是一引用就檢查。need：同一段要有的字。
// missing：漏了什麼。bad：會被擋下的句子。from：bad 的出處，是修正前的原句；寫「例句」的是為了測試編的。
const PREMISES = [
  {
    cite: '民法第 425 條',
    need: /公證/,
    missing: '沒有公證，而且超過五年或沒有定期限的租約，不適用當然繼續（第 2 項）',
    bad: '| 3.3 | 租約對新屋主繼續存在，只限出租人已經交付、承租人占有中的租約。承租人不必重簽 | 法條：民法第 425 條第 1 項 | T1-2 |',
    from: '6d41ef3bf 的 ADR-0126',
  },
  {
    cite: '民法第 450 條',
    when: /隨時(?:可以)?終止/,
    need: /習慣/,
    missing: '各當事人得隨時終止，但有利於承租人的習慣從其習慣（第 2 項但書）',
    bad: '沒有期限的租約，雙方都可以隨時終止（民法第 450 條第 2 項）。',
    from: '例句',
  },
  {
    cite: '民法第 451 條',
    when: /不定期/,
    need: /^(?=.*反對)(?=.*(?:使用收益|繼續使用|仍在使用|還在用|續住|還住著))/,
    missing: '兩個要件都要成立：期滿後承租人仍為使用收益、出租人不即表示反對',
    bad: '| 2 | 規格 #1586：迄日已過、沒點交，一律顯示「逾期未還」 | 屋主沒有立刻反對時，法律視為不定期租約繼續（民法第 451 條），承租人是合法住著 | T2-2 |',
    from: 'cf2ee44b9 的查證全文（節錄）',
  },
  {
    cite: '民法第 454 條',
    need: /(?:終止|結束)之?後[才始]?到期/,
    missing: '只管終止後才到期、已經先收的租金',
    bad: '  - 契約寫明可以提早終止、而且照那個約定終止的：要退（政府公告的契約事項，住宅租賃第十四點；民法第 453、454 條）。',
    from: '6660b10b 的白話版',
  },
  {
    cite: '民法第 549 條',
    need: /[不非]可歸責|不是自己造成/,
    missing: '因不可歸責的事由致不得不終止的，不必賠（第 2 項但書）',
    bad: '| 9.1 | 委託管理契約的任何一方得隨時終止；在對方不利的時期終止要賠 | 法條：民法第 549 條 | T6-6 |',
    from: '33ff6c2 的 ADR-0126',
  },
  {
    cite: '土地法第 34 條之 1',
    when: /書面通知/,
    need: /公告(?!事項)/,
    missing: '不能以書面通知的，要公告（第 2 項）',
    bad: '賣整間比例相同，還要先書面通知其他共有人（土地法第 34 條之 1），其他共有人能用同樣條件優先買（內政部的執行要點）。',
    from: '33ff6c2 的白話版（節錄）',
  },
  {
    cite: '土地法第 34 條之 1',
    when: /受領|提存/,
    need: /登記時/,
    missing: '受領或提存的證明是權利變更登記時提出，不是出賣前的條件（第 3 項）',
    bad: '| 3.22 | 共有的房子賣整間：必須事先書面通知其他共有人；其他共有人應得的對價必須已受領或提存 | 法條：土地法第 34 條之 1 第 1 到 3 項 | T4-4 |',
    from: '33ff6c2 的 ADR-0126（節錄）',
  },
  {
    cite: '土地登記規則第 141 條',
    need: /各款|四款|無礙禁止處分/,
    missing: '但書有四款（徵收、原假處分債權人依確定判決、公同共有繼承、其他無礙禁止處分），不能只寫其中一款',
    bad: '> 【土地登記規則第 141 條第 1 項】三、公同共有繼承。',
    from: 'cf2ee44b9 的查證全文',
  },
  {
    cite: '應記載事項第十四點',
    when: /預收|違約金/,
    need: /任意終止|提早終止|依第一項終止/,
    missing: '只管依契約約定任意終止，不是所有期前終止',
    bad: '| 7.1 | 租期屆滿前終止時，終止日之後的預收租金必須退還 | 範本：住宅租賃定型化契約應記載事項第十四點。民法第 454 條只講終止後才到期的租金 | T5-2 |',
    from: '6d41ef3bf 的 ADR-0126',
  },
  {
    cite: null, // 這一種錯的原句沒有寫點次，所以不看引用，看到「只有……違約金」就檢查
    when: /只有.*違約金/,
    need: /第 250 條/,
    missing: '應記載事項第十四點只是其中一種違約金，其他情形看民法第 250 條與各自的強制規定',
    bad: '**結論**：住宅租約只有「約定得任意終止而沒有提前一個月通知」時能收違約金，最多一個月租金；提前一個月以上通知就不能收，起租前通知也一樣。',
    from: '33ff6c2 的查證全文（節錄）',
  },
  {
    cite: '應記載事項第十六點',
    need: /公證/,
    missing: '沒有公證而超過五年的租約不適用（第 3 項）',
    bad: '- **租金與押金**：租約跟著走時，原屋主要把押金與預收的租金交給買方，並書面通知承租人（政府公告的契約事項，住宅租賃第十六點）。',
    from: '33ff6c2 的白話版（節錄）',
  },
  {
    cite: '委託管理應記載事項第九點',
    when: /30 ?[日天]|三十[日天]/,
    need: /約定的?日數/,
    missing: '要在契約約定的日數內交付，三十日只是約定的上限；另有保管約定的照保管約定（第 7 款）',
    bad: '| 7.12 | 代管業者代收的租金與押金，最晚 30 日內交付委託人；另有保管約定時照約定 | 公告事項：租賃住宅委託管理定型化契約應記載事項第九點第 7 款、第 8 款 | T5-7、T5-8 |',
    from: 'f3b01656 的 ADR-0126（節錄）',
  },
  {
    cite: '條例第 7 條',
    when: /返還|退還|退押金/,
    need: /清償|債務|三個條件/,
    missing: '押金要三個條件都到齊才返還：契約消滅、返還住宅、清償債務（第 2 項）',
    bad: '租約結束、房子返還後，押金就要退還（條例第 7 條第 2 項）。',
    from: '例句',
  },
  {
    cite: '條例第 10 條',
    when: /賠償/,
    need: /第 1 項[^|]*款|只管|其他情形不套/,
    missing: '不得要求賠償只管第 1 項各款的終止',
    bad: '| 7.10 | 依法定事由終止時，對方不得要求賠償 | 法條：租賃住宅市場發展及管理條例第 10 條第 1 項、第 11 條第 1 項 | T5-6 |',
    from: '6d41ef3bf 的 ADR-0126',
  },
  {
    cite: '條例第 11 條',
    when: /賠償/,
    need: /繼承人|只管|其他情形不套/,
    missing: '不得要求賠償只管第 1 項各款；承租人死亡後繼承人終止（第 2 項）沒有寫',
    bad: '| 7.10 | 依法定事由終止時，對方不得要求賠償 | 法條：租賃住宅市場發展及管理條例第 10 條第 1 項、第 11 條第 1 項 | T5-6 |',
    from: '6d41ef3bf 的 ADR-0126',
  },
  {
    cite: '條例第 10 條',
    when: /30 ?[日天]|三十[日天]/,
    need: /得不先期通知|不用提前通知/,
    missing: '公告事項另有得不先期通知的例外（應記載事項第十七點）',
    bad: '出租人依法定理由終止，一律在三十日前通知（條例第 10 條第 2 項）。',
    from: '例句',
  },
  {
    cite: '條例第 11 條',
    when: /30 ?[日天]|三十[日天]/,
    need: /得不先期通知|不用提前通知/,
    missing: '公告事項另有得不先期通知的例外（應記載事項第十八點）',
    bad: '承租人依法定理由終止，一律在三十日前通知（條例第 11 條第 3 項）。',
    from: '例句',
  },
  {
    cite: '條例任何一條',
    when: /法條：|是法條|租賃住宅條例/,
    need: /施行前/,
    missing: '條例施行前訂定、期間持續到施行後的舊約不適用條例，當事人約定適用的除外（第 40 條第 3 項）；要寫這一條對施行前舊約成不成立',
    bad: '| 4.8 | 押金不得超過二個月租金；已經超收的，承租人得用超過的部分抵付房租 | 法條：租賃住宅市場發展及管理條例第 7 條第 1 項（條例第 4 條的四種情形不適用條例）、土地法第 99 條 | T2-4 |',
    from: 'ed094b8e6 的 ADR-0126',
  },
  {
    cite: '條例第 40 條',
    when: /施行前[^|]*(?:租約|契約|舊約)|舊約/,
    need: /約定[^。|]{0,8}適用|從其約定|照約定/,
    missing: '當事人約定適用條例的，從其約定（第 3 項但書）',
    bad: '條例施行前訂的租約，一律不適用條例（條例第 40 條第 3 項）。',
    from: '例句',
  },
  // ---- 以下是第七次審查加的：把義務濃縮成一列時掉了的前提 ----
  {
    cite: ['應記載事項第六點', '轉租應記載事項第六點'],
    when: /管理費/,
    need: /^(?=.*不可歸責)(?=.*由[^，。；|]{0,3}承租人負擔)/,
    missing: '百分之十的上限只在約定管理費由承租人負擔，而且因不可歸責於雙方的事由增加時才適用（第 1 款）',
    bad: '| 13.12 | 費用與稅 | 管理費增加時，承租人對增加部分最多負擔百分之十；減少時負擔減少後的金額 | 公告事項：住宅租賃第四、六、七點；轉租第四、六、七點 |',
    from: '8c83aa8d 的 ADR-0126（節錄）',
  },
  {
    cite: ['應記載事項第六點', '轉租應記載事項第六點'],
    when: /公共(?:設施)?電費/,
    need: /台電|台灣電力/,
    missing: '不得額外收公共電費，只在公共設施電費沒有向台電申辦分攤併入標的電費時（第 3 款）',
    bad: '| 13.12 | 費用與稅 | 不得額外收公共電費，並要提供電費資訊 | 公告事項：住宅租賃第四、六、七點、第十一點第 4 項 |',
    from: '8c83aa8d 的 ADR-0126（節錄）',
  },
  {
    cite: ['應記載事項第九點', '轉租應記載事項第九點'],
    when: /不得拒絕|先期通知|先通知/,
    need: /正當理由/,
    missing: '承租人「無正當理由」不得拒絕修繕的必要行為',
    bad: '| 95 | 轉租應記載事項第九點 | 包租業者 | 房子或設備損壞 | 次承租人 | 負責修繕；先期通知；不能居住的期間得請求扣租金 |',
    from: '8c83aa8d 的義務清單（節錄，補上公告名稱）',
  },
  {
    cite: ['應記載事項第十二點', '轉租應記載事項第十二點', '包租應約定事項第十一點', '民法第 432 條'],
    when: /毀損|滅失的賠償/,
    need: /依約定的?方法|房子的性質/,
    missing: '依約定的方法或房子的性質使用而變更、毀損的，不必賠',
    bad: '| 105 | 轉租應記載事項第十二點 | 次承租人 | 簽約、使用房子 | 包租業者 | 出示身分證明；善良管理人的注意，毀損滅失的賠償 |',
    from: '8c83aa8d 的義務清單（節錄，補上公告名稱）',
  },
  {
    cite: ['轉租應記載事項第七點', '包租應約定事項第六點'],
    when: /印花稅/,
    need: /現金/,
    missing: '印花稅只在收取現金時由收款的一方負擔',
    bad: '| 13.12 | 費用與稅 | 房屋稅、地價稅由出租人負擔；包租業者的營業稅、印花稅由業者負擔 | 公告事項：轉租第四、六、七點、第十一點第 10 款；包租第六點 |',
    from: '8c83aa8d 的 ADR-0126（節錄）',
  },
  {
    cite: ['應記載事項第十九點', '轉租應記載事項第二十點', '包租應約定事項第十九點', '條例第 12 條'],
    when: /遺留物/,
    need: /另有約定/,
    missing: '遺留物視為拋棄的程序，雙方另有約定的除外',
    bad: '| 83 | 應記載事項第十九點第 1 項 | 出租人 | 點交後有遺留物，要當成拋棄 | 承租人 | 先定相當期限催告 |',
    from: '8c83aa8d 的義務清單（節錄，補上公告名稱）',
  },
  {
    cite: '包租應約定事項第十五點',
    need: /公證/,
    missing: '沒有公證而超過五年的包租契約不適用（第 3 項）',
    bad: '| 156 | 包租應約定事項第十五點第 2 項 | 出租人 | 交付後業者或次承租人占有中，把所有權讓與別人 | 新屋主、包租業者 | 移交押金與預收租金給新屋主，並書面通知包租業者 |',
    from: '8c83aa8d 的義務清單（節錄，補上公告名稱）',
  },
  {
    cite: '委託管理應記載事項第四點',
    when: /報酬/,
    need: /正當理由/,
    missing: '委託人「非有正當理由」不得拖延或拒絕給付，代管業者「非有正當理由」不得要求調漲報酬',
    bad: '| 13.14 | 委託管理期間 | 委託期間不得要求調漲報酬；委託人要給付報酬 | 公告事項：代管第四、六、七、八點、第九點第 2 到 6 款、第十點 |',
    from: '8c83aa8d 的 ADR-0126（節錄）',
  },
  {
    cite: ['委託管理應記載事項第九點', '委託管理應記載事項第十點'],
    when: /點交|代收代付清單|督促返還|遷出戶籍/,
    need: /租賃(?:住宅)?(?:契約|關係|期間)[^。；|]{0,12}(?:屆滿|期滿|終止|消滅)/,
    missing: '觸發的是受託管理的「租賃」期間屆滿、租賃契約提前終止或租賃關係消滅，不是委託管理契約期滿',
    bad: '| 13.14 | 委託管理期間 | 期滿或終止時結算、製作代收代付清單、協助點交、督促返還，並通知委託人返還押金 | 公告事項：代管第四、六、七、八點、第九點第 2 到 6 款、第十點 |',
    from: '8c83aa8d 的 ADR-0126（節錄）',
  },
  {
    cite: '委託管理應記載事項第九點',
    when: /點交/,
    need: /委託項目/,
    missing: '第 3 款只在委託項目有屋況與設備點交（第五點第 1 款）時才有',
    bad: '| 130 | 委託管理應記載事項第九點第 3 款、第十點 | 代管業者 | 期滿或提前終止 | 委託人 | 結算、製作代收代付清單、協助點交、督促返還與遷出戶籍、通知委託人返還押金 |',
    from: '8c83aa8d 的義務清單（節錄，補上公告名稱）',
  },
  {
    cite: '條例第 13 條',
    when: /連帶賠償/,
    need: /信賴/,
    missing: '媒體經營者連帶賠償的，是承租人因信賴廣告所受的損害（第 2 項）',
    bad: '| 16 | 條例第 13 條第 2 項 | 刊登廣告的媒體經營者 | 明知或可得而知面積、屋齡、樓層別、法定用途與事實不符 | 承租人 | 和出租人連帶賠償；不得預先約定限制或拋棄 |',
    from: '8c83aa8d 的義務清單（節錄）',
  },
  {
    cite: '條例第 32 條',
    when: /簽章/,
    need: /不適用/,
    missing: '委託管理契約書包租業不適用，租賃契約書與現況確認書代管業不適用（第 2 項）',
    bad: '| 33 | 條例第 32 條第 1 項 | 代管或包租業者 | 出具該項列的文件 | 契約對方 | 指派專任租賃住宅管理人員簽章 | 出具時 |',
    from: '8c83aa8d 的義務清單（節錄）',
  },
  {
    cite: '民法第 538 條',
    need: /選任/,
    missing: '合法使第三人代為處理的，只就選任與指示負責；違反第 537 條的才就第三人的行為負同一責任',
    bad: '| 13.5 | 代管業者執行業務 | 使第三人代為處理的，要委託人同意、有習慣或不得已的事由，並對第三人負責 | 法條：條例第 28 條，民法第 537、538 條。施行前舊約不適用條例第 28 條 |',
    from: '8c83aa8d 的 ADR-0126（節錄）',
  },
  {
    cite: '民法第 536 條',
    when: /指示/,
    need: /急迫/,
    missing: '有急迫情事、並可推定委託人知情也會允許的，得變更指示',
    bad: '代管業者要依委託人的指示處理，不得變更指示（民法第 536 條）。',
    from: '例句',
  },
];

// 認得的法名。「其他」是為了切斷，免得施行細則這類條號被當成上面表裡的條文。
// 沒有指明哪一份的「應記載事項」「公告事項」，當成住宅租賃的應記載事項。
const LAW_NAMES = [
  ['委託管理應記載事項', '委託管理(?:定型化契約)?應記載(?:及不得記載)?事項|代管(?=第)'],
  ['轉租應記載事項', '轉租(?:定型化契約)?應記載(?:及不得記載)?事項|轉租(?:是|照)?(?=第)'],
  ['包租應約定事項', '包租(?:契約)?應約定(?:及不得約定)?事項|包租(?:是|照)?(?=第)'],
  ['其他', '不得(?:記載|約定)事項|執行要點|施行細則|經紀業(?:管理)?條例|(?:執行|簽章|保護|施行|訴訟|公證|信託|所得稅)法|刑法'],
  ['應記載事項', '應記載(?:及不得記載)?事項|公告事項|住宅租賃(?=第)'],
  ['土地登記規則', '土地登記規則'],
  ['土地法', '土地法'],
  ['民法', '民法'],
  ['條例', '條例'],
];
const ANY_LAW = new RegExp(LAW_NAMES.map(([, src]) => `(${src})`).join('|'), 'g');

/** 1 到 99 寫成國字。 */
const han = (n) => {
  const [ten, one] = [Math.floor(n / 10), n % 10];
  return (ten > 1 ? '零一二三四五六七八九'[ten] : '') + (ten ? '十' : '') + (one ? '零一二三四五六七八九'[one] : '');
};
const HAN = Object.fromEntries(Array.from({ length: 99 }, (_, i) => [han(i + 1), i + 1]));
/** 點次一律改成國字；「第十三到十五點」「第 421 到 425 條」展開成每一個號碼。 */
const spell = (line) => line.replace(/第 ?([\d一二三四五六七八九十]+(?:(?:、| ?到 ?)[\d一二三四五六七八九十]+)*) ?(條|點)/g, (all, list, unit) => {
  const write = (n) => (unit === '點' ? han(n) : String(n));
  const read1 = (n) => (/^\d+$/.test(n) ? Number(n) : HAN[n]);
  const parts = list.split('、').map((part) => part.split(/ ?到 ?/).map(read1));
  if (parts.flat().some((n) => !n || (unit === '點' && n > 99))) return all;
  return `第${parts.flatMap(([a, b = a]) => Array.from({ length: Math.max(b - a, 0) + 1 }, (_, k) => write(a + k))).join('、')}${unit}`;
});
const listOf = (cite) => [cite].flat();

/** 這一行有沒有引用 cite：從那個法名到下一個法名之間，找得到條號或點次。「第 453、454 條」「第十四到二十點」的頭尾都算。 */
function cites(line, cite) {
  const [, law, no, unit] = cite === '條例任何一條'
    ? [null, '條例', '\\d+', '條']
    : cite.match(/^(.+?)第 ?(\d+|[一二三四五六七八九十]+) ?(條之 1|條|點)$/);
  const num = unit === '點' ? '[一二三四五六七八九十]+' : '\\d+';
  const body = spell(line);
  const re = new RegExp(`第 ?(?:${num}(?:、| ?到 ?))*${no}(?:(?:、| ?到 ?)${num})* ?${unit}${unit === '條' ? '(?!之)' : ''}`);
  const names = [...body.matchAll(ANY_LAW)];
  return names.some((m, i) => {
    const name = LAW_NAMES[m.slice(1).findIndex((g) => g !== undefined)][0];
    return name === law && re.test(body.slice(m.index, names[i + 1]?.index));
  });
}

/** 放行註記指名這一條，而且寫了理由。 */
function waived(line, cite) {
  return [...line.matchAll(/<!-- 例外不寫：(.+?)；理由：(.+?) -->/g)]
    .some(([, laws, reason]) => listOf(cite).some((c) => laws.split('、').includes(c)) && reason.trim().length >= 6);
}

/** 回傳漏寫前提或例外的位置與補法。 */
function findMissing(file, text) {
  return text.split('\n').flatMap((line, i) => {
    const body = line.replace(/<!--.*?-->/g, '');
    return PREMISES
      .filter((r) => (!r.cite || listOf(r.cite).some((c) => cites(body, c))) && (!r.when || r.when.test(body)) && !r.need.test(body))
      .filter((r) => !waived(line, r.cite ?? '只有一種違約金'))
      .map((r) => `${file}:${i + 1} ${r.cite ? `引用${listOf(r.cite).join('或')}` : '寫「只有……違約金」'}，漏了前提或例外：${r.missing}。`
        + `補法：在同一行寫出來；確實不相關時，在行尾（表格寫在最後一格裡）加 <!-- 例外不寫：${listOf(r.cite ?? '只有一種違約金')[0]}；理由：為什麼不相關 -->`);
  });
}

test('引用條文時，同一段寫出關鍵前提、但書或例外', () => {
  const hits = [
    ...FILES.flatMap((f) => findMissing(f, read(f))),
    ...findMissing('義務清單', dutyLines(read(RESEARCH))),
  ];
  assert.equal(hits.length, 0, `\n${hits.join('\n')}\n怎麼判斷、擋不住什麼，寫在 scripts/ci/law-exception-citations.test.mjs 的檔頭`);
});

for (const r of PREMISES) {
  test(`反例（${r.from}）會被擋下：${r.missing}`, () => {
    const hits = findMissing('x.md', `第一行\n${r.bad}`);
    assert.ok(hits.some((h) => h.startsWith('x.md:2 ') && h.includes(r.missing) && h.includes('補法：')), hits.join('\n') || '沒有擋下');
  });
}

test('放行註記：指名那一條並寫理由才放行', () => {
  const line = '這一輪核對過的條文：民法第 541、549 條。';
  assert.equal(findMissing('x', line).length, 1);
  assert.equal(findMissing('x', `${line} <!-- 例外不寫：民法第 549 條；理由：這一行只列核對過的條號 -->`).length, 0);
  assert.equal(findMissing('x', `${line} <!-- 例外不寫：民法第 425 條；理由：這一行只列核對過的條號 -->`).length, 1, '指錯條');
  assert.equal(findMissing('x', `${line} <!-- 例外不寫：民法第 549 條；理由：略 -->`).length, 1, '沒寫理由');
  assert.equal(findMissing('x', `${line} <!-- 不可歸責 -->`).length, 1, '把字藏在註解裡不算寫出例外');
});

test('點次寫阿拉伯數字，或公告寫簡稱，也認得', () => {
  assert.equal(findMissing('x', '代管業者不得要求調漲報酬（委託管理應記載事項第 4 點）。').length, 1);
  assert.equal(findMissing('x', '| 13.14 | 不得要求調漲報酬 | 公告事項：住宅租賃第 1 點；代管第 3 到 4 點 |').length, 1);
  assert.equal(findMissing('x', '租約跟著走時，要移交押金（應記載事項第 16 點）。').length, 1);
  assert.ok(cites('代管第十三到十五點', '委託管理應記載事項第十四點'), '範圍的中間');
  assert.ok(cites('民法第 421 到 425 條、第 440 條', '民法第 423 條'));
  assert.ok(!cites('民法第 421 到 425 條、第 440 條', '民法第 430 條'));
});

test('別的法規的同號條文與點次不會誤擋', () => {
  for (const line of [
    '轉租照住宅轉租定型化契約應記載事項第十四點，預收租金要返還。',
    '包租照住宅包租契約應約定事項第十六點。',
    '刑法第 454 條、個人資料保護法第 11 條，三十日內回覆。',
    '條例第 5 條，另見民法第 10 條與第 11 條的賠償。',
    '土地法第 34 條；民法第 1549 條。',
  ]) assert.deepEqual(findMissing('x', line), [], line);
});

// ---- 二、固定案例：退預收租金 ----
// [契約, 終止原因, 誰退, 退給誰, 直接依據]。沒有查到依據的寫 null。改這裡以前先對條文，再一起改三份文件。
const REFUND_CASES = [
  ['住宅租賃', '依約任意終止', '屋主', '承租人', '住宅租賃應記載事項第十四點第 4 項；民法第 453、454 條'],
  ['住宅租賃', '承租人死亡後繼承人終止', '屋主', '承租人的繼承人', '民法第 452、454 條'],
  ['住宅租賃', '依法定事由終止', '屋主', '承租人', null],
  ['住宅租賃', '雙方合意終止', '屋主', '承租人', null],
  ['轉租', '依約任意終止', '包租業者', '次承租人', '住宅轉租應記載事項第十四點第 4 項；民法第 453、454 條'],
  ['轉租', '次承租人死亡後繼承人終止', '包租業者', '次承租人的繼承人', '民法第 452、454 條'],
  ['轉租', '屋主提前終止包租', '包租業者', '次承租人', '條例第 30 條第 1 項；住宅轉租應記載事項第十九點第 1 項'],
  ['轉租', '包租業者自己提前終止包租', '包租業者', '次承租人', null],
  ['轉租', '包租期滿', '包租業者', '次承租人', null],
  ['轉租', '依法定事由終止', '包租業者', '次承租人', null],
  ['轉租', '雙方合意終止', '包租業者', '次承租人', null],
  ['包租', '依約任意終止', '屋主', '包租業者', '住宅包租應約定事項第十三點第 4 項；民法第 453、454 條'],
  ['包租', '依法定事由終止', '屋主', '包租業者', null],
  ['包租', '雙方合意終止', '屋主', '包租業者', null],
  ['包租', '期滿', '屋主', '包租業者', null],
];

/** 從 start 開頭的那一行之後，第一張表的資料列（不含表頭）。找不到回傳空陣列。 */
function tableAfter(text, start) {
  const lines = text.split('\n');
  const from = lines.findIndex((l) => l.startsWith(start));
  const head = from < 0 ? -1 : lines.findIndex((l, i) => i > from && l.startsWith('|'));
  if (head < 0) return [];
  const end = lines.findIndex((l, i) => i > head && !l.startsWith('|'));
  return lines.slice(head + 2, end < 0 ? undefined : end).map(cells);
}

/** 對照表和固定案例不一樣的地方。 */
function refundTableProblems(file, text) {
  const want = REFUND_CASES.map(([contract, why, payer, payee, basis]) => [contract, why, payer, payee,
    basis ?? '沒有查到', basis ? '應退：終止後才到期、已先收的整期' : '待確認'].join('｜'));
  const got = tableAfter(text, '<!-- 固定案例：退預收租金').map((row) => row.join('｜'));
  return [
    ...want.filter((w) => !got.includes(w)).map((w) => `${file} 的對照表少了或寫得不一樣：${w}`),
    ...got.filter((g) => !want.includes(g)).map((g) => `${file} 的對照表多了：${g}`),
  ];
}

// 講「哪幾種終止有直接依據」的內文，每一段都要提到屋主提前終止包租、由包租業者退次承租人這一種。
const REFUND_PROSE = [
  [ADR, (l) => l.startsWith('| 7.1 |')],
  [ADR, (l) => l.startsWith('| 7.2 |')],
  [RESEARCH, (l) => l.startsWith('**結論**：租期屆滿前終止時，終止日之後的預收租金')],
  [RESEARCH, (l) => l.includes('把終止日之後的預收租金分兩段算')],
  [SUMMARY, (l) => l.includes('有直接依據要退的')],
];
function refundProseProblems(file, text, pick) {
  const line = text.split('\n').find(pick);
  if (!line) return [`${file} 找不到講退預收租金的那一段，段落改寫時請一起改 REFUND_PROSE`];
  const ok = /屋主提前(?:終止|結束)包租/.test(line) && /包租業者/.test(line) && /次承租人/.test(line);
  return ok ? [] : [`${file} 這一段漏了「屋主提前終止包租時，包租業者退還次承租人」（條例第 30 條第 1 項）：${line.slice(0, 60)}`];
}

test('固定案例：退預收租金的對照表，三份文件都和案例一樣', () => {
  assert.deepEqual([ADR, RESEARCH, SUMMARY].flatMap((f) => refundTableProblems(f, read(f))), []);
});

test('固定案例：內文列出每一種有直接依據的終止', () => {
  assert.deepEqual(REFUND_PROSE.flatMap(([f, pick]) => refundProseProblems(f, read(f), pick)), []);
});

test('反例：對照表改掉付款人、拿掉依據、少一列或多一列都會失敗', () => {
  const text = read(ADR);
  const row = text.split('\n').find((l) => l.startsWith('| 轉租 | 屋主提前終止包租 |'));
  for (const bad of [
    row.replace('| 包租業者 | 次承租人 |', '| 屋主 | 包租業者 |'),
    row.replace(/條例第 30 條第 1 項；[^|]*/, '沒有查到 '),
    '',
    `${row}\n${row.replace('屋主提前終止包租', '其他')}`,
  ]) assert.notDeepEqual(refundTableProblems('x', text.replace(row, bad)), [], bad);
  assert.equal(refundTableProblems('x', '沒有表').length, REFUND_CASES.length);
});

test('反例：第六次審查前的原句漏了屋主提前終止包租', () => {
  // 出處：2ae5e2e0 的查證全文 T5-2 結論與白話版第 5 節（節錄）
  for (const bad of [
    '**結論**：租期屆滿前終止時，終止日之後的預收租金要不要退，依終止的原因分三種。有直接依據要退的只有「終止後才到期、已經先收的期別」，而且只在兩種終止：依約任意終止、承租人死亡後繼承人終止。',
    '  - 有直接依據要退的只有一種錢：結束之後才到期、卻已經先收的那幾期。而且只在兩種結束原因：契約寫明可以提早終止並照那個約定終止，或承租人過世、繼承人終止（民法第 454 條）。系統寫「應退」。',
  ]) assert.equal(refundProseProblems('x', bad, () => true).length, 1, bad);
});

// ---- 三、義務清單 ----
// 四份公告在清單裡的小節，順序是住宅租賃、轉租、委託管理、包租。
const NOTICES = [
  ['### 三、', '應記載事項'], ['### 四、', '轉租應記載事項'],
  ['### 五、', '委託管理應記載事項'], ['### 六、', '包租應約定事項'],
];
/** 義務清單每一列，四份公告的小節補上公告名稱。回傳 [公告名稱或空字串, 那一列]。 */
function dutyRows(research) {
  let notice = '';
  return research.slice(research.indexOf('\n## 十、法定義務清單')).split('\n').flatMap((line) => {
    if (line.startsWith('### ')) notice = NOTICES.find(([head]) => line.startsWith(head))?.[1] ?? '';
    return /^\| \d+ \|/.test(line) ? [[notice, notice ? line.replace(/^(\| \d+ \| )/, `$1${notice}`) : line]] : [];
  });
}
const dutyLines = (research) => dutyRows(research).map(([, line]) => line).join('\n');

// 同一個主題在四份公告各是第幾點。null 是那一份沒有這個主題。清單裡那一份的小節，要有一列引到那一點而且談到這個主題。
const SYMMETRY = [
  // [主題, 那一列要有的字, 住宅租賃, 轉租, 委託管理, 包租]
  ['契約審閱', /審閱/, '一', '一', '一', null],
  ['標的標示、他項權利、查封與現況確認書', /他項權利.*現況確認書/, '二', '二', '二', '一'],
  ['契約期間', /租期|起訖/, '三', '三', '三', '二'],
  ['給付租金或報酬', /按約定日期(?:付租金|給付報酬)/, '四', '四', '四', '三'],
  ['不得要求調漲', /調漲/, '四', '四', '四', null],
  ['押金上限與返還', /押金/, '五', '五', '九', '四'],
  ['管理費與電費', /電費/, '六', '六', null, null],
  ['稅費', /稅/, '七', '七', null, '六'],
  ['使用限制', /不變更用途|變更用途/, '八', '八', '六', '七'],
  ['修繕', /修繕/, '九', '九', '七', '八'],
  ['修繕費用由出租人或委託人負擔', /償還|負擔修繕費用/, null, '九', '七', '八'],
  ['室內裝修', /裝修/, '十', '十', null, '九'],
  ['出示權源或登記證', /出示/, '十一', '十一', '九', '十一'],
  ['違反義務的賠償', /賠償/, '十二', '十二', '九', '十一'],
  ['一部滅失減租', /減租/, '十三', '十三', null, '十二'],
  ['任意終止的先期通知', /先期通知/, '十四', '十四', null, '十三'],
  ['結算與返還', /結算/, '十五', '十五', '十', '十四'],
  ['沒有返還時明示不繼續', /不以不定期限繼續/, '十五', '十五', null, '十四'],
  ['所有權讓與', /書面通知/, '十六', '十六', null, '十五'],
  ['出租的一方提前終止', /事證/, '十七', '十七', null, '十六'],
  ['承租的一方提前終止', /事證/, '十八', '十八', null, '十七'],
  ['屋主提前終止包租', /協調返還/, null, '十九', null, '十八'],
  ['遺留物', /遺留物/, '十九', '二十', null, '十九'],
  ['通知', /通知/, '二十', '二十一', '十三', '二十'],
  ['契約正本與廣告附件', /正本.*廣告/, '二十二', '二十三', '十四', '二十二'],
  ['當事人基本資料', /基本資料/, '二十三', '二十四', '十五', '二十三'],
];
/** 四份公告同一個主題，有哪一份沒有列。 */
function symmetryProblems(research) {
  const rows = dutyRows(research);
  return SYMMETRY.flatMap(([topic, words, ...points]) => points.flatMap((point, i) => {
    const notice = NOTICES[i][1];
    const found = !point || rows.some(([n, line]) => n === notice && words.test(line) && cites(line, `${notice}第${point}點`));
    return found ? [] : [`義務清單漏了${notice}第${point}點：${topic}`];
  }));
}

// 寫「不適用」時，要對平台實際有的功能說明為什麼用不到。
const PLATFORM = /平台.*(?:廣告|刊登|合約|帳務|租金帳|通知)/;

/** 查證全文第十節的問題。欄：編號、依據、誰、什麼情況、對誰、必須做什麼、期限、罰則、ADR-0126。 */
function dutyProblems(research, adr) {
  const section = research.slice(research.indexOf('\n## 十、法定義務清單')).split('\n');
  const rows = section.filter((l) => /^\| \d+ \|/.test(l)).map(cells);
  const rules = new Set([...adr.matchAll(/^\| (\d+\.\d+) \|/gm)].map((m) => m[1]));
  const problems = rows.length > 0 ? [] : ['查證全文第十節找不到義務清單'];
  rows.forEach((row, i) => {
    const at = `義務清單第 ${row[0]} 條`;
    if (Number(row[0]) !== i + 1) problems.push(`${at} 編號不連續`);
    if (row.length !== 9 || row.some((c) => c === '')) problems.push(`${at} 有空的欄位`);
    const where = row.at(-1);
    const refs = [...where.matchAll(/\d+\.\d+/g)].map((m) => m[0]);
    if (/^不適用：.{4,}/.test(where)) {
      if (!PLATFORM.test(where)) problems.push(`${at} 寫不適用，沒有對平台的廣告、合約、帳務或通知說明為什麼用不到：${where}`);
      return;
    }
    if (!/^(?:有寫：|只寫一部分，補在 |沒寫，補在 )/.test(where)) problems.push(`${at} 沒有寫在 ADR-0126 哪裡：${where}`);
    else if (refs.length === 0 && !where.includes('第 2 節')) problems.push(`${at} 沒有指到規則編號：${where}`);
    for (const ref of refs) if (!rules.has(ref)) problems.push(`${at} 指到 ADR-0126 沒有的規則 ${ref}`);
  });
  const total = section.join('\n').match(/共 (\d+) 條/)?.[1];
  if (Number(total) !== rows.length) problems.push(`清單開頭寫共 ${total} 條，實際 ${rows.length} 條`);
  return problems;
}

test('義務清單每一條都指到 ADR-0126 有的規則，或寫不適用的理由', () => {
  assert.deepEqual(dutyProblems(read(RESEARCH), read(ADR)), []);
});

test('反例：拿掉規則、刪一條清單或不寫位置都會失敗', () => {
  const adr = read(ADR);
  const research = read(RESEARCH).slice(read(RESEARCH).indexOf('\n## 十、法定義務清單'));
  assert.deepEqual(dutyProblems(research, adr), []);
  assert.notDeepEqual(dutyProblems(research, adr.replace(/^\| 5\.6 \|.*$/m, '')), [], 'ADR 拿掉 5.6');
  assert.notDeepEqual(dutyProblems(research.replace(/^\| 25 \|.*\n/m, ''), adr), [], '清單刪一條');
  assert.notDeepEqual(dutyProblems(research.replace('| 不適用：', '| 不適用'), adr), [], '不適用沒寫理由');
});

test('四份公告同一個主題，義務清單逐份都有列', () => {
  assert.deepEqual(symmetryProblems(read(RESEARCH)), []);
});

test('反例：第七次審查前漏列的點與沒對平台功能的「不適用」會被擋下', () => {
  const research = read(RESEARCH);
  const without = (point) => research.split('\n').filter((l) => !new RegExp(`^\\| \\d+ \\| ${point}`).test(l)).join('\n');
  assert.ok(symmetryProblems(without('第二十二點')).some((p) => p.includes('包租應約定事項第二十二點')));
  assert.ok(symmetryProblems(without('第二點、附件')).some((p) => p.includes('委託管理應記載事項第二點')));
  // 出處：8c83aa8d 的義務清單第 51 列（節錄）
  const old = '不適用：業者自己的招牌與名片，平台沒有這個欄位；不影響租約當事人的權利義務';
  const bad = research.replace(/\| 不適用：[^|]*\|/, `| ${old} |`);
  assert.ok(dutyProblems(bad, read(ADR)).some((p) => p.includes('寫不適用')));
});

// ---- 四、引用包租公告的規則 ----
// 包租只有 108 年版，動工前要再確認版本。清單由這裡從 ADR-0126 的規則列掃出來；文件那一行只是結果，不一樣就失敗。
const LEASE_NOTICE = '<!-- 掃描結果：引用包租公告的規則 -->';
function masterLeaseRules(adr) {
  return [...new Set(adr.split('\n').flatMap((line) => {
    const id = line.match(/^\| (\d+\.\d+) \|/)?.[1];
    const names = [...line.matchAll(ANY_LAW)].map((m) => LAW_NAMES[m.slice(1).findIndex((g) => g !== undefined)][0]);
    return id && names.includes('包租應約定事項') ? [id] : [];
  }))];
}
function masterLeaseProblems(adr) {
  const line = adr.split('\n').find((l) => l.includes(LEASE_NOTICE)) ?? '';
  const got = line.slice(line.indexOf(LEASE_NOTICE) + LEASE_NOTICE.length).match(/\d+\.\d+/g) ?? [];
  const want = masterLeaseRules(adr);
  return got.join('、') === want.join('、') ? [] : [`ADR-0126 標「${LEASE_NOTICE}」的那一行要改成：${want.join('、')}`];
}

test('引用包租公告（108 年版）的規則，文件列的和掃出來的一樣', () => {
  assert.deepEqual(masterLeaseProblems(read(ADR)), []);
});

test('反例：少列一條、多列一條或拿掉標記都會失敗', () => {
  const adr = read(ADR);
  const row = adr.split('\n').find((l) => l.includes(LEASE_NOTICE));
  for (const bad of [row.replace('5.13、', ''), row.replace('5.13、', '5.13、5.14、'), row.replace(LEASE_NOTICE, '')]) {
    assert.equal(masterLeaseProblems(adr.replace(row, bad)).length, 1, bad);
  }
});
