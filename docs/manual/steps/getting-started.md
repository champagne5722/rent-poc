# 開始使用 demo

{% hint style="warning" %}
**demo 註記**

這一頁供 demo 試用，內容為測試流程而寫，不是正式營運的操作說明。上線前整頁移除。
{% endhint %}

這幾頁帶你在 demo 上，從頭到尾操作後台的每一條流程。每一步寫出要開的頁面、要按的按鈕與畫面上會出現的文字。你不用問人，就能走完。

## 先做這三件事

1. 讀[進入 demo 與登入](../getting-started/login.md)，學會登入與取得驗證碼。
2. 讀[示範帳號與角色](../getting-started/accounts.md)，確認每個角色用哪個帳號。
3. 讀[各角色的工作台與選單](../getting-started/navigation.md)，知道每個角色登入後看到什麼。

## 合約情境要照什麼順序試

所有情境都建立在物件上，所以先走物件。物件通過核對後，再依下表的順序試各種合約。

| 順序 | 情境 | 誰發起 | 流程頁 |
|---|---|---|---|
| 1 | 物件 | 屋主登錄，平台人員核對 | [登錄物件](../property/register.md)、[平台核對謄本](../property/verification.md) |
| 2 | 委託管理 | 代管業者 | [委託管理：屋主委託業者](../flows/management-mandate.md) |
| 3 | 租賃（代管） | 代管業者，要先有委託管理 | [租賃：業者代屋主出租](../flows/managed-lease.md) |
| 4 | 住宅包租 | 包租業者 | [住宅包租：屋主租給包租業者](../flows/master-lease.md) |
| 5 | 轉租 | 包租業者，要先有住宅包租 | [轉租：包租業者租給次承租人](../flows/sublease.md) |
| 6 | 租賃（自管） | 屋主 | [租賃：屋主自己出租](../flows/self-managed-lease.md) |

屋主不上線時，改走[代辦申請：屋主不上線](../flows/proxy-request.md)。

{% hint style="info" %}
代辦申請走委託管理時，屋主在確認頁自己填戶籍地址、通訊地址與聯絡電話，見[代辦申請](../flows/proxy-request.md)。住宅包租申請含多個租賃單位時，每個單位各擬一份合約，見[住宅包租](../flows/master-lease.md)。
{% endhint %}

{% hint style="info" %}
每一種合約都用到共用的節點：擬約、簽署、點交、修繕、退租與結算。流程頁只寫那一種合約特有的步驟，並連到[共用的節點](../nodes/drafting.md)。
{% endhint %}

## 每一頁的結構

每一頁照下列順序，沒有內容的段落會省略。

| 段落 | 內容 |
|---|---|
| 開始之前 | 用哪個示範帳號，以及要先完成哪些前提 |
| 步驟 | 編號清單。每個編號一個動作，下一行寫「畫面顯示」 |
| 系統會擋下的情況 | 擋下的條件、畫面上的訊息原文與處理方法 |
| 完成後 | 狀態變成什麼，下一步去哪一頁 |
| 目前的限制 | 還沒做的功能，以及要在系統外處理的事 |

畫面上的字用「」標出，與程式裡的原字串相同。

## demo 的網址

demo 的網址是 `https://rent-poc-demo-6ttgtwfzlq-de.a.run.app`。開啟時先過 Basic Auth。帳號與密碼由你自己保管，手冊不寫密碼。

## 遇到問題時

1. 先查[被系統擋下時怎麼辦](../reference/troubleshooting.md)。
2. 查[案件、合約與申請的狀態表](../reference/status.md)，確認目前的狀態。
3. 查[這一階段不做的項目與系統外處理](../reference/not-in-scope.md)，確認該功能是否已做。
