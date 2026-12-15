<div align="center">
  <img src="docs/images/mark.svg" width="76" height="76" alt="">
  <h1>bz bill</h1>
  <p><b>AI 记账本，更快、更准，更懂你。</b><br>
  <sub>多平台流水，自动查重、审核与归类、认商户、标注分歧、截图速记，多维统计，AI 建议。</sub></p>

  <p>
    <a href="https://obsidian.md"><img src="https://img.shields.io/badge/OBSIDIAN-%E2%89%A5%201.8.7-8a6a3a?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.8.7+"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases/latest"><img src="https://img.shields.io/github/v/release/yeshimei/bz-bill?style=flat-square&label=VERSION&labelColor=1f1f1e&color=6a6861" alt="版本"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases"><img src="https://img.shields.io/github/downloads/yeshimei/bz-bill/total?style=flat-square&label=DOWNLOADS&labelColor=1f1f1e&color=6d8795" alt="下载量"></a>
    <img src="https://img.shields.io/badge/PLATFORM-DESKTOP%20%2B%20MOBILE-5f7f57?style=flat-square&labelColor=1f1f1e" alt="桌面 + 移动">
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yeshimei/bz-bill?style=flat-square&label=LICENSE&labelColor=1f1f1e&color=5f7f57" alt="MIT"></a>
  </p>

  <p>
    <a href="https://github.com/yeshimei/bz"><img src="https://img.shields.io/badge/BZ-%E5%85%A8%E8%83%BD%E5%B0%8F%E7%AB%99-7c3aed?style=flat-square&labelColor=1f1f1e" alt="BZ：全能小站"></a>
    <a href="https://github.com/yeshimei/bz-reader"><img src="https://img.shields.io/badge/BZ%20READER-%E9%AB%98%E9%A2%9C%E5%80%BC%E9%98%85%E8%AF%BB%E5%99%A8-8a6a3a?style=flat-square&labelColor=1f1f1e" alt="BZ Reader：高颜值阅读器"></a>
    <a href="https://github.com/yeshimei/bz-review"><img src="https://img.shields.io/badge/BZ%20REVIEW-AI%20%E5%88%B6%E5%8D%A1%E5%A4%8D%E4%B9%A0-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Review：AI 制卡复习"></a>
    <a href="https://github.com/yeshimei/bz-home"><img src="https://img.shields.io/badge/BZ%20HOME-%E8%B6%85%E7%BA%A7%E9%A6%96%E9%A1%B5-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Home：超级首页"></a>
  </p>

  <p><sub><a href="https://www.bilibili.com/video/BV1kuyNzmESf">视频教程</a> · QQ 群 1130883117 · <a href="#support">支持作者</a></sub></p>

  <p><sub><b>简体中文</b> · <a href="#english">English</a></sub></p>
</div>

<p align="center">
  <img src="docs/images/intro.gif" alt="bz bill 片头：把流水洗干净，更快更准更懂你">
</p>

<p align="center">
  <img src="docs/images/home-desktop-light.webp" alt="首页：本月概览、四个入口、最近记的">
</p>

<p align="center"><b>账单 · 按日分组 · 搜索与筛选 · 点行改账</b></p>

<p align="center">
  <img src="docs/images/bills-desktop-light.webp" alt="账单页：按日分组，搜索、方向与分类筛选，点行改账">
</p>

<p align="center"><b>审核 · 四档分色 · 整组确认 · 逐笔改分类</b></p>

<p align="center">
  <img src="docs/images/review-desktop-light.webp" alt="审核页：绿区已自动分好类，黄区逐笔确认，底部一键入库">
</p>

<p align="center"><b>分析 · 花在哪、花给谁、固定支出、收支构成</b></p>

<p align="center">
  <img src="docs/images/insight-desktop-light.webp" alt="分析页：净支出、支出与收入、分类占比、日均">
</p>

<p align="center"><b>AI 对话 · 数字本地算好，模型只解释和给建议</b></p>

<p align="center">
  <img src="docs/images/chat-desktop-light.webp" alt="AI 对话页：提问后给出分类图表与建议，数字由本地统计算出">
</p>

<p align="center"><b>删除都有二次确认，和整页同一套样式</b></p>

<p align="center">
  <img src="docs/images/confirm-desktop-light.webp" alt="删除账单的确认弹窗：红底删除按钮，取消在左">
</p>

<p align="center"><b>移动端 · 亮色与暗色</b></p>

<p align="center">
  <img src="docs/images/home-mobile-light.webp" width="288" alt="移动端首页，亮色">
  &nbsp;&nbsp;
  <img src="docs/images/home-mobile-dark.webp" width="288" alt="移动端首页，暗色">
</p>

## 安装

在社区市场安装（首次上架审核通过后可见）：

1. 打开 **设置 → 第三方插件**，关闭安全模式。
2. 点 **浏览**，搜索 **bz bill**，安装。
3. 启用后左侧出现 bz 图标，从「主面板」开始。

审核期间或搜不到时，用 [BRAT](https://github.com/TfTHacker/obsidian42-brat) 添加本仓库，或手动下载 Release 里的 `main.js`、`manifest.json`、`styles.css`，放进 `<你的库>/.obsidian/plugins/bz-bill/` 后启用。

## 它解决什么问题

平台导出的账单是一张流水：一行一笔，字段各不相同，同一笔钱在支付宝、微信、银行各出现一次。直接扔进库，只会得到三份重复的表格。

bz bill 不做「记账 App」的事，它只做一件事：**把流水洗干净**。

- **跨源归一**：支付宝、微信、银行、美团京东等平台的字段先归到同一套模型，再谈统计。
- **增量不重复**：同一笔账单反复导入不会变成三份，跨平台重复也能认出来。
- **可回滚**：每次导入是一批，可以整批撤销；账目可以删，重新导入同一份还能补回来。

## 功能

| 类别 | 功能 |
|---|---|
| **导入** | 支付宝 CSV / ZIP（GBK 与 UTF-8 都认） |
|  | 微信 CSV / XLSX / ZIP |
|  | 银行流水 CSV / XLSX |
|  | 美团、京东、淘宝、抖音等通用 CSV / XLSX，按表头猜列 |
|  | 拖进视图、选文件，或把文件丢进「账单信箱」目录自动导入 |
|  | 导入预览：列映射可改，没看懂的行单独列出，不拖垮整批 |
|  | 截图记一笔：付款截图交给视觉模型认金额、日期、商户 |
|  | 手动记一笔：商户从账本里搜，不用从头打 |
| **查重** | 平台单号强匹配 → 内容指纹 → 相似度模糊匹配 |
|  | 跨平台同一笔也能认出来，反复导入不会翻倍 |
|  | 退款与原消费自动配对，统计时按净额算 |
|  | 与已入库数据冲突的笔标红，不静默覆盖 |
| **审核** | 每笔给出「录入 / 合并 / 删除」建议与置信度，按绿黄橙红分档 |
|  | 绿区自动确认，黄区逐笔定分类，橙区合并与删除必须看一眼 |
|  | 整组确认、按当前选择全部确认、切到别的待审批次 |
|  | 勾「记住这个商户」写一条规则，下次直接分类 |
|  | AI 认商户：按商户名问一次，不按笔数花钱 |
|  | AI 复核整批：只标出分类分歧，不覆盖你已经选的 |
|  | 坏行列表：哪些行没看懂、为什么，原样可查 |
| **账单** | 日 / 月 / 年三种视图，年视图按月折叠 |
|  | 搜索商户、备注、金额；按收入 / 支出 / 不计收支 / 待报销筛 |
|  | 点分类条筛一类，多选批量改分类 |
|  | 详情页改金额、日期、时间、商户、分类、备注、标签、报销状态 |
|  | 删除二次确认；删掉的账重新导入同一份账单可以补回来 |
|  | 导出 Markdown（按月分文件）、JSON、CSV；按月生成月报 |
| **分析** | 任意期间：本月 / 上月 / 近 30 天 / 今年 / 全部 / 自定义 |
|  | 净支出、支出与收入、日均（只按有支出的日子算） |
|  | 花在哪：分类占比；花给谁：商户排行 |
|  | 固定支出与订阅：同商户、固定间隔、金额波动 ≤10% |
|  | 收支构成环形图；值得注意：退款找不到对应消费、某类占比异常 |
|  | AI 对话：数字先由本地代码算好，模型只解释 |
| **数据** | 账本存在库根 `bz-bill/` 目录，一行一笔 JSONL，可以自己备份、自己看 |
|  | 备份成 zip / 从 zip 恢复；恢复前二次确认 |
|  | 最近 8 次导入可逐批撤销；清空全部账目也有二次确认 |
|  | 原始账单保留天数可调，到期自动清理，已入库的账不受影响 |
|  | 支付方式自动归档成账户，填一次实际余额之后按流水推算 |
|  | 分类：内置 69 个，可加自定义；规则可改分类、停用、删除 |

## 付费说明

基础版永久免费。高级版需要付费购买激活码：[购买页面](https://wzyp.cn/shop/IFCEI5I3)，具体价格以该页面为准。

- 激活码在 **设置 → 授权** 里填入；签名在本地验算，激活时联网核对一次停用名单，之后可离线使用。
- 不绑定设备数：换电脑或手机时，在新设备的同一位置再填一次即可。
- 桌面端与移动端是同一个包，买一次两边都能用。
- 高级版解锁 AI 相关功能、截图记一笔和更深入的分析；导入、查重、审核、账单、导出、备份等清洗链路在基础版全部可用。

## 它怎么判断重复

1. **强 ID**：平台单号（微信交易单号、支付宝订单号、银行流水号）。有就优先信它。
2. **指纹**：没有单号时，用「时间 + 金额 + 收支方向 + 归一化后的商户」算一个指纹。
3. **模糊**：时间在同一窗口、金额相同、商户名相似，列为候选交给审核页判断。

同一笔在支付宝和微信各导一次，会命中跨源规则；退款单独成行，但会与原消费配对，统计时冲减。

## 数据存在哪

```
<你的库>/bz-bill/
  storage/txns/YYYY-MM.jsonl       账目，一行一笔
  storage/pending/<batchId>.jsonl  待审核的批次
  storage/batches.jsonl            导入批次
  storage/raw/<batchId>.jsonl      该批原始行（给「保留天数」清理）
  storage/rules.jsonl              商户规则
  storage/categories.jsonl         自定义分类
  storage/index/fingerprints.txt   去重索引，启动时从 JSONL 重建
  backup/bz-bill-YYYYMMDDHHmm.zip  账本备份，可单独拷走
```

- 附属文件默认放库内 `bz-bill-attachments/`（截图、收据），路径可改。
- 备份 zip 默认写进库内 `bz-bill/backup/`，可随 vault 同步，也可以单独拷走。
- 导出的 Markdown 写在库内 `账单/`，月报在 `账单/报告/`。

## 网络与隐私

无需账号，笔记与配置都保存在你自己的库里。少数功能需要联网，其余离线可用。

## AI 怎么工作

- **只建议，不写库**：AI 认商户、认截图、标分歧，最终写库的是确定性代码；模型出错不会污染账本。
- **一个模型**：认商户、读截图、回答账本问题都用同一套配置（端点 + Key + 模型名），少一个配错的地方。
- **缓存**：同一商户只问一次，结果按商户名缓存，重复导入不重复花钱。
- **可以完全不用**：不填 Key，审核、账单、统计、导出照常可用，只是没有 AI 辅助。

## 界面语言

跟随 Obsidian 的语言，也可以在 **设置 → 通用 → 界面语言** 里手动指定简体中文或 English。切换后当前面板立即重绘。

## 常见问题

- **支持哪些平台？** 支付宝、微信、银行流水，以及美团、京东、淘宝、抖音等通用表格；认不出列的可以在导入预览里手动映射。
- **会改我的 Obsidian 笔记吗？** 不会。插件只写自己的数据目录和你主动导出的 `账单/`。
- **能和其他记账插件一起用吗？** 能。bz bill 不接管 Obsidian 的任何原生视图，数据也不和别的插件共享。
- **换电脑怎么办？** 库同步过去，账本跟着走；备份 zip 也可以单独拷。
- **手机上要单独装吗？** 不用，同一个包，桌面与移动都在。
- **设置里的「授权」是付费吗？** 基础版永久免费，不需要激活码；高级版解锁 AI 与深度分析，见上面的「付费说明」。

## 插件推荐

- [bz](https://github.com/yeshimei/bz) —— 日记、备忘，收藏，归物、读书观影、游戏、剪藏、番茄钟，复习、安全加密（密码本+保险库），ai知识库（知识盒+第二大脑），工具坞，还有一只桌宠猫
- [bz Reader](https://github.com/yeshimei/bz-reader) —— 把 Obsidian 变成一个能读书的地方。桌面端 + 移动端、多格式（包括 PDF，漫画），多语言、AI 锚定追问 / 全书问答 / 语义搜索 / 知识库、离线听书、双链，统计，数据全部本地。
- [bz Review](https://github.com/yeshimei/bz-review) —— bz review 把制卡、整卡交给 AI，让你专注阅读与复习。内置 FSRS 间隔重复算法，依据记忆稳定性动态排期，并按你的复习记录自适应拟合参数。用更少的复习次数，记得更牢。

<a name="support" id="support"></a>

## 支持作者

<p align="center">
  <img src="src/ui/assets/reward-code.png" width="230" alt="微信赞赏码">
</p>

<p align="center"><sub>微信扫一扫，请作者喝杯咖啡</sub></p>

插件的开发、维护都是作者一个人在做。如果它帮你省下了对账的时间，给这个仓库点个 star。

打赏后会出现在 bz 所有插件的感谢名单里（插件里走 设置 → 支持作者 就能看到）。

**成为赞助人：[点击这里](https://wzyp.cn/shop/IFCEI5I3)**

## 开发

```powershell
npm install
npm run typecheck
npm test
node esbuild.config.mjs production
```

构建产物 `main.js` 由 esbuild 生成，不进 git。报告、截图、真实账单样本留在 `D:\Obsidian\bz-private\` 与本地 `samples/`（已 gitignore）。

## 许可

本项目以 [MIT](LICENSE) 许可发布。

内置品牌图标取自 [Simple Icons](https://simpleicons.org)（CC0 1.0）与 Arcticons（CC BY-SA 4.0）等 Iconify 集合；品牌名称与图形商标归各公司所有，仅用于识别商户。

---

<a name="english" id="english"></a>

## English

<div align="center">
  <img src="docs/images/mark.svg" width="76" height="76" alt="">
  <h1>bz bill</h1>
  <p><b>An AI ledger — faster, sharper, more in tune with you.</b><br>
  <sub>Multi-platform transaction feeds: automatic duplicate checks, review and categorisation, merchant recognition, disagreement flags, screenshot capture, multi-dimensional stats and AI advice.</sub></p>

  <p>
    <a href="https://obsidian.md"><img src="https://img.shields.io/badge/OBSIDIAN-%E2%89%A5%201.8.7-8a6a3a?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.8.7+"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases/latest"><img src="https://img.shields.io/github/v/release/yeshimei/bz-bill?style=flat-square&label=VERSION&labelColor=1f1f1e&color=6a6861" alt="Version"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases"><img src="https://img.shields.io/github/downloads/yeshimei/bz-bill/total?style=flat-square&label=DOWNLOADS&labelColor=1f1f1e&color=6d8795" alt="Downloads"></a>
    <img src="https://img.shields.io/badge/PLATFORM-DESKTOP%20%2B%20MOBILE-5f7f57?style=flat-square&labelColor=1f1f1e" alt="Desktop + mobile">
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yeshimei/bz-bill?style=flat-square&label=LICENSE&labelColor=1f1f1e&color=5f7f57" alt="MIT"></a>
  </p>

  <p>
    <a href="https://github.com/yeshimei/bz"><img src="https://img.shields.io/badge/BZ-ALL%20IN%20ONE-7c3aed?style=flat-square&labelColor=1f1f1e" alt="BZ: all in one"></a>
    <a href="https://github.com/yeshimei/bz-reader"><img src="https://img.shields.io/badge/BZ%20READER-BEAUTIFUL%20READER-8a6a3a?style=flat-square&labelColor=1f1f1e" alt="BZ Reader: a beautiful reader"></a>
    <a href="https://github.com/yeshimei/bz-review"><img src="https://img.shields.io/badge/BZ%20REVIEW-AI%20FLASHCARDS-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Review: AI flashcards"></a>
    <a href="https://github.com/yeshimei/bz-home"><img src="https://img.shields.io/badge/BZ%20HOME-SUPER%20HOME%20PAGE-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Home: the super home page"></a>
  </p>

  <p><sub>QQ group 1130883117 · <a href="#support">Support the author</a></sub></p>

  <p><sub><a href="README.md">简体中文</a> · <b>English</b></sub></p>
</div>

<p align="center">
  <img src="docs/images/en/intro.gif" alt="bz bill intro: clean the ledger — faster, sharper, more you">
</p>

<p align="center">
  <img src="docs/images/en/home-desktop-light.webp" alt="Overview: this month's spend, four entry points and recent entries">
</p>

<p align="center"><b>Bills · group by day · search and filter · tap a row to edit</b></p>

<p align="center">
  <img src="docs/images/en/bills-desktop-light.webp" alt="Bills: grouped by day, search and filters, tap a row to edit">
</p>

<p align="center"><b>Review · four colour-coded tiers · confirm by group · recategorise row by row</b></p>

<p align="center">
  <img src="docs/images/en/review-desktop-light.webp" alt="Review: green auto-accepted, yellow needs a category, commit at the bottom">
</p>

<p align="center"><b>Insights · where it went, who got it, recurring spend, composition</b></p>

<p align="center">
  <img src="docs/images/en/insight-desktop-light.webp" alt="Insights: net spend, income and expense, category breakdown, daily average">
</p>

<p align="center"><b>AI chat · numbers computed locally, the model only explains and advises</b></p>

<p align="center">
  <img src="docs/images/en/chat-desktop-light.webp" alt="AI chat: a question answered with locally computed charts and advice">
</p>

### Installation

Install from the community directory (visible once the initial review passes):

1. Open **Settings → Community plugins** and turn off Restricted mode.
2. Click **Browse**, search for **bz bill**, and install.
3. Enable it — a bz icon appears in the left ribbon; start from the dashboard.

While the review is pending, install with [BRAT](https://github.com/TfTHacker/obsidian42-brat), or download `main.js`, `manifest.json` and `styles.css` from the Release and place them in `<your vault>/.obsidian/plugins/bz-bill/`, then enable the plugin.

### What it does

Platform exports are raw transaction lists, and the same payment shows up in Alipay, WeChat and your bank. bz bill does not try to be a bookkeeping app; it cleans the stream:

- **Normalise across sources** — every platform's columns map onto one model before any stats are computed.
- **Incremental, never duplicated** — re-importing the same export does not double your ledger; cross-platform duplicates are recognised too.
- **Rollback by design** — each import is a batch you can undo, and a deleted entry comes back when you re-import the same bill.

### Features

| Group | Feature |
|---|---|
| **Import** | Alipay CSV / ZIP (GBK and UTF-8) |
|  | WeChat CSV / XLSX / ZIP |
|  | Bank statements CSV / XLSX |
|  | Generic CSV / XLSX from Meituan, JD, Taobao, Douyin — columns guessed from headers |
|  | Drag into the view, pick a file, or drop files into an inbox folder for automatic import |
|  | Import preview: remap columns, see unreadable rows without failing the whole batch |
|  | Snapshot entry: let a vision model read amount, date and merchant from a payment screenshot |
|  | Manual entry: search merchants from your ledger instead of retyping |
| **Dedupe** | Platform ID → content fingerprint → fuzzy match |
|  | The same payment across platforms is recognised; re-imports never double |
|  | Refunds pair with their original purchase and count net |
|  | Conflicts with stored entries are flagged, never silently overwritten |
| **Review** | Every row gets an accept / merge / drop suggestion with confidence, grouped green / yellow / orange / red |
|  | Green is confirmed automatically; yellow needs a category; orange (merge / drop) always needs a look |
|  | Confirm a group, confirm the current selection, switch between pending batches |
|  | "Remember this merchant" writes a rule for next time |
|  | AI merchant lookup: one question per merchant, not per transaction |
|  | AI batch review: flags category disagreements without overwriting your choices |
|  | Failed-row list: what could not be read, and why |
| **Bills** | Day / month / year views, months fold in the year view |
|  | Search merchant, note and amount; filter by income / expense / not counted / pending reimbursement |
|  | Tap a category chip to filter; multi-select for batch recategorise |
|  | Detail page edits amount, date, time, merchant, category, note, tags and reimbursement |
|  | Deleting asks twice; re-importing the same bill brings the entry back |
|  | Export Markdown (one file per month), JSON, CSV; monthly report |
| **Insights** | Any range: this month / last month / last 30 days / this year / all / custom |
|  | Net spend, expense and income, daily average over days with spending |
|  | Where it went (categories) and who got it (merchants) |
|  | Recurring and subscriptions: same merchant, fixed interval, amount variance ≤10% |
|  | Composition donut; notices such as a refund with no matching purchase |
|  | AI chat: numbers are computed locally first, the model only explains them |
| **Data** | Ledger lives in `bz-bill/` at the vault root as line-delimited JSONL you can inspect and back up |
|  | Backup to zip / restore from zip, both behind a confirmation |
|  | Undo any of the last 8 imports; clearing every entry asks first |
|  | Raw-row retention in days, pruned automatically without touching stored entries |
|  | Payment methods grouped into accounts; enter one real balance and the rest is derived |
|  | 69 built-in categories plus your own; rules can be retargeted, disabled or deleted |

### Paid features

The Basic tier is free forever. A Pro licence unlocks AI features, screenshot entry and deeper analysis: [purchase page](https://wzyp.cn/shop/IFCEI5I3).

- Paste the code in **Settings → Licence**. The signature is verified locally; activation checks a public revocation list once, then works offline.
- No device limit — enter the same code again on a new machine.
- One build covers desktop and mobile.

Import, dedupe, review, bills, export and backup stay free in the Basic tier.

### Network and privacy

No account is needed. Your notes, settings and data stay in your own vault. A few features go online; everything else works offline.

### Licence

[MIT](LICENSE).

Built-in brand icons come from [Simple Icons](https://simpleicons.org) (CC0 1.0), Arcticons (CC BY-SA 4.0) and other Iconify sets. Brand names and logos are trademarks of their respective owners and are used only to identify merchants.
