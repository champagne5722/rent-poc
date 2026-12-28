---
description: "平台的模組分成四組，一個物件依序經過租賃業務的四個模組。"
---

# 模組總覽

這本手冊把平台的模組分成四組：租賃業務、總覽與提醒、組織與設定、承租人端。

![物件、申請、案件、合約依序連成租賃業務，另有三組](../assets/diagrams/platform-modules.svg)

## 租賃業務

一個物件依序經過下面四個模組。[自己出租](../reference/terms.md)的物件不經過申請，直接建立案件。

1. **物件**：登錄房子並通過核對，你就能在這間房子上建立案件。
   * [登錄物件](../property/register.md)
   * [切分租賃單位](../property/units.md)
   * [共有物件與共有人同意書](../property/co-ownership.md)
   * [維護、封存與修正建號](../property/maintain.md)
2. **申請**：委託管理與住宅包租會經過這裡，屋主不上線時由業者建立[代辦申請](../reference/terms.md)。
   * [產生申請連結](../requests/create-link.md)
   * [送出委託管理或住宅包租申請](../requests/submit.md)
   * [接受或不接受申請](../requests/review.md)
   * [建立代辦申請](../requests/proxy-create.md)
   * [確認代辦申請](../requests/proxy-confirm.md)
3. **案件**：案件列出你的全部案件與進度。範圍從建立案件到[點交](../reference/terms.md)、修繕、退租與結案。建立案件時同時建立合約草稿，點交、退租與結案在簽約之後。
   * [建立案件](../cases/create.md)
   * [查看案件與進度](../cases/progress.md)
   * [點交與點交證明](../nodes/handover.md)
   * [修繕](../nodes/repair.md)
   * [退租、結算與結案](../nodes/move-out-settlement.md)
4. **合約**：[擬約](../reference/terms.md)、審閱與簽署都在這裡完成。
   * [建立合約與審閱期](../contracts/drafting.md)
   * [線上簽署](../nodes/signing-online.md)
   * [紙本簽署](../nodes/signing-paper.md)

## 總覽與提醒

* **[資產總覽](../modules/asset-overview.md)**：屋主在這裡看到需要注意的事。委託管理案件與[租賃單位](../reference/terms.md)也在這裡。
* **[我的待辦](../modules/workbench.md)**：你在這裡看到輪到你處理的合約與整體概況。
* **[查看通知](../modules/notifications.md)**：你在這裡查看[站內通知](../reference/terms.md)。有未讀時，畫面顯示未讀數。

## 組織與設定

* **[執業主體](../modules/practice.md)**：[代管業者](../reference/terms.md)與[包租業者](../reference/terms.md)的組織在這裡登錄[業別](../reference/terms.md)。送件與查看進度也在這裡。
* **[我的證書](../roles/practitioner.md)**：[專任管理人員](../reference/terms.md)在這裡登錄自己的證書與[任職](../reference/terms.md)。
* **[成員](../roles/members.md)**：你在這裡邀請成員，並管理成員的角色。

## 承租人端

{% hint style="info" %}
承租人用 email 登入是過渡做法，之後改用信裡的連結，還沒上線。見[我是承租人](../tenant/README.md)。
{% endhint %}

**我的案件**：承租人在這裡看到自己在所有組織的案件，承租人端沒有側邊選單。見[承租人端：我的案件](../roles/tenant.md)。

找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。
