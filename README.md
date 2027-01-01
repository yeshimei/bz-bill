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
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yeshimei/bz-bill?style=flat-square&label=LICENSE&labelColor=1f1f1e&color=5f7f57" alt="GPL-3.0"></a>
  </p>

  <p>
    <a href="https://github.com/yeshimei/bz"><img src="https://img.shields.io/badge/BZ-%E5%85%A8%E8%83%BD%E5%B0%8F%E7%AB%99-7c3aed?style=flat-square&labelColor=1f1f1e" alt="BZ：全能小站"></a>
    <a href="https://github.com/yeshimei/bz-reader"><img src="https://img.shields.io/badge/BZ%20READER-%E9%AB%98%E9%A2%9C%E5%80%BC%E9%98%85%E8%AF%BB%E5%99%A8-8a6a3a?style=flat-square&labelColor=1f1f1e" alt="BZ Reader：高颜值阅读器"></a>
    <a href="https://github.com/yeshimei/bz-review"><img src="https://img.shields.io/badge/BZ%20REVIEW-AI%20%E5%88%B6%E5%8D%A1%E5%A4%8D%E4%B9%A0-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Review：AI 制卡复习"></a>
    <a href="https://github.com/yeshimei/bz-home"><img src="https://img.shields.io/badge/BZ%20HOME-%E8%B6%85%E7%BA%A7%E9%A6%96%E9%A1%B5-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Home：超级首页"></a>
    <a href="https://github.com/yeshimei/bz-sync"><img src="https://img.shields.io/badge/BZ%20SYNC-%E5%A4%9A%E7%AB%AF%E5%90%8C%E6%AD%A5-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Sync：多端同步"></a>
  </p>

  <p><sub><a href="https://www.bilibili.com/video/BV1kuyNzmESf">视频教程</a> · QQ 群 1130883117 · <a href="#support">支持作者</a></sub></p>

  <p><sub><b>简体中文</b> · <a href="#english">English</a></sub></p>
</div>

<p align="center">
  <img src="docs/images/intro.gif" alt="bz bill 片头：把流水洗干净，更快更准更懂你">
</p>

<p align="center">
  <img src="docs/images/home-desktop-light.webp" alt="概括页：本月支出、收入、结余与日均，四个快捷入口">
</p>

<p align="center"><b>账单 · 本月总览 · 搜索与筛选 · 分类与待挂载退款</b></p>

<p align="center">
  <img src="docs/images/bills-desktop-light.webp" alt="账单页：本月支出总览，搜索、方向与分类筛选，待挂载退款与账单列表">
</p>

<p align="center"><b>审核 · 需要判断 · AI 认商户 · 整组确认与展开逐笔</b></p>

<p align="center">
  <img src="docs/images/review-desktop-light.webp" alt="审核页：需要判断的商户分组、AI 认商户、按当前分类确认与底部提交入库">
</p>

<p align="center"><b>分析 · 分类占比 · 花给谁 · 净支出与笔数</b></p>

<p align="center">
  <img src="docs/images/insight-desktop-light.webp" alt="分析页：支出分类占比环图与花给谁 Top 6，显示净支出与 121 笔支出">
</p>

<p align="center"><b>AI 对话 · 数字本地算好，模型只解释和给建议</b></p>

<p align="center">
  <img src="docs/images/chat-desktop-light.webp" alt="AI 对话页：复盘回答里的走势分析、月度净支出折线图与分类明细">
</p>

## 安装

在社区市场安装：

1. 打开 **设置 → 第三方插件**，关闭安全模式。
2. 点 **浏览**，搜索 **bz bill**，安装。
3. 启用后左侧出现 bz 图标，从「主面板」开始。

市场里搜不到，或想用 BRAT 管理时，可以用 [BRAT](https://github.com/TfTHacker/obsidian42-brat) 添加本仓库，或手动下载 Release 里的 `main.js`、`manifest.json`、`styles.css`，放进 `<你的库>/.obsidian/plugins/bz-bill/` 后启用。

## 功能

| 类别 | 功能 | 基础版 | 高级版 |
|---|:---|:---:|:---:|
| **导入与清洗** | 支付宝 / 微信 / 银行 / CSV·XLSX·OFX<br><sub>支付宝交易明细与记账本、微信、银行，及通用表格</sub> | ✓ | ✓ |
|  | 导入预览与列映射<br><sub>可改列映射、日期顺序、正负号、小数逗号与分隔符</sub> | ✓ | ✓ |
|  | 自定义来源与列映射<br><sub>保存列映射与日期、正负号、小数规则，下次自动识别</sub> | ✓ | ✓ |
|  | 账单信箱自动导入<br><sub>监听文件夹，可接 AI 认商户</sub> | ✓ | ✓ |
|  | 三级查重与重复导入防护<br><sub>重复导入会提示并挡下，不重复入账</sub> | ✓ | ✓ |
|  | 重导变更审阅<br><sub>金额、方向、状态变更逐条应用或忽略；状态变退款补冲销</sub> | ✓ | ✓ |
|  | 退款配对与净额统计<br><sub>平台单号 + 商家/商户单号强配；跨月、多笔部分退款自动冲销</sub> | ✓ | ✓ |
|  | 冲突笔标红 | ✓ | ✓ |
|  | 外币不混算<br><sub>原币展示，未折算金额不计入本位币合计</sub> | ✓ | ✓ |
| **审核** | 四档分色与置信度 | ✓ | ✓ |
|  | 整组确认与逐笔改分类<br><sub>一组只看一次，展开仍可逐笔改</sub> | ✓ | ✓ |
|  | 自动判定绿区<br><sub>账户划转、平台噪音、收款码、单边小额往来自动归类</sub> | ✓ | ✓ |
|  | 往来分组卡片<br><sub>账户划转、红包、收款码、个人往来按组给口径</sub> | ✓ | ✓ |
|  | 审核时改字段<br><sub>入库前改金额、日期、商户、流向、分类、备注</sub> | ✓ | ✓ |
|  | 记住这个商户<br><sub>分类 / 删留 / 改商户名；基础版 50 条 · 高级版不限</sub> | 部分 | ✓ |
|  | 坏行列表：哪行没看懂 | ✓ | ✓ |
|  | AI 认商户<br><sub>按商户聚合批量问，结果缓存</sub> | — | ✓ |
|  | AI 复核整批<br><sub>只标分歧，不覆盖已选</sub> | — | ✓ |
| **账单** | 日 / 月 / 年三视图 | ✓ | ✓ |
|  | 搜索与多条件筛选<br><sub>方向、分类、报销、付款方式等</sub> | ✓ | ✓ |
|  | 详情编辑与批量改分类<br><sub>含批量改付款方式</sub> | ✓ | ✓ |
|  | 删除二次确认、重新导入补回 | ✓ | ✓ |
|  | 已忽略账单可恢复<br><sub>可搜索、按原因查看、批量恢复</sub> | ✓ | ✓ |
|  | 报销垫付标记<br><sub>待报销 / 已报销与筛选；账龄分析在高级版</sub> | ✓ | ✓ |
|  | 备注与标签<br><sub>给账单加备注、标签</sub> | ✓ | ✓ |
| **分析** | 统计区间<br><sub>本月 / 上月 / 近 30 天 / 今年 / 全部与自定义</sub> | ✓ | ✓ |
|  | 净支出 / 支出 / 收入 / 日均 | ✓ | ✓ |
|  | 分类占比 | ✓ | ✓ |
|  | 商户排行 | ✓ | ✓ |
|  | 月度走势与收支构成 | ✓ | ✓ |
|  | 订阅识别<br><sub>基础版列前 3 条 · 高级版完整清单</sub> | 部分 | ✓ |
|  | 值得注意<br><sub>基础版 4 类 · 高级版 10 类</sub> | 部分 | ✓ |
|  | 本月预测<br><sub>月底会花到多少</sub> | — | ✓ |
|  | 金额结构<br><sub>笔数分布、中位数、大额占比</sub> | — | ✓ |
|  | 周内与月内节律<br><sub>周几、发薪日前后</sub> | — | ✓ |
|  | 商户深度<br><sub>均价、复购间隔、趋势</sub> | — | ✓ |
|  | 分类漂移<br><sub>同比结构变了什么</sub> | — | ✓ |
|  | 消费集中度 | — | ✓ |
|  | 报销账龄 | — | ✓ |
|  | 全年日历热力图 | — | ✓ |
| **录入** | 手动记一笔<br><sub>商户历史联想，可关联原支出记退款</sub> | ✓ | ✓ |
|  | 截图记一笔<br><sub>多图识别、原图留档，草稿仍进审核</sub> | — | ✓ |
| **数据** | 本地 JSONL 账本<br><sub>自己的文件，自己看</sub> | ✓ | ✓ |
|  | 备份与恢复<br><sub>zip 备份恢复，自动轮换，保留最近 20 份</sub> | ✓ | ✓ |
|  | 按批撤销导入<br><sub>列出全部导入批次，可整批撤销对应账目</sub> | ✓ | ✓ |
|  | 账户余额推算<br><sub>按付款方式归档，期初基准推算余额</sub> | ✓ | ✓ |
|  | 数据目录可迁移<br><sub>账本与附件目录可改，支持迁移</sub> | ✓ | ✓ |
|  | 分类与付款方式管理<br><sub>自建二级分类、付款方式增改停删</sub> | ✓ | ✓ |
|  | 首页模块开关<br><sub>首页概览与模块显隐可配置</sub> | ✓ | ✓ |
|  | 账目可追溯<br><sub>来源、批次、原始单号、退款关联</sub> | ✓ | ✓ |
| **输出与 AI** | CSV / JSON / Markdown 导出<br><sub>当前视图或全库导出</sub> | ✓ | ✓ |
|  | 月报生成<br><sub>最近一个月写成 Markdown 月报，落 账单/报告</sub> | ✓ | ✓ |
|  | 多模型接入<br><sub>DeepSeek / OpenAI / Claude / Gemini / Ollama / LM Studio / 自定义端点</sub> | — | ✓ |
|  | 账本问答<br><sub>流式回答、会话历史、内嵌图表与方案卡；数字本地算</sub> | — | ✓ |

合计：基础版 38 项，高级版 54 项（「部分」不计入合计）。

另外，账单与概括页的最近记录会显示内置的 198 个品牌图标；认不出时回落到商户首字。

## 付费说明

基础版永久免费。高级版需要付费购买激活码：中文界面 [购买页面](https://wzyp.cn/shop/IFCEI5I3)，英文界面 [Creem 商店](https://www.creem.io/stores/baizai)，具体价格以对应页面为准。

- 激活码在 **设置 → 授权** 里填入；签名在本地验算，首次激活联网向授权服务核对一次，之后按服务端策略可离线使用（长时间未联网会提醒）。
- 一个激活码有设备名额上限，超出会提示先在旧设备的 **设置 → 授权** 里清除授权再试；换电脑或手机时在新设备的同一位置再填一次即可。
- 桌面端与移动端是同一个包，买一次两边都能用。
- 高级版解锁 AI 相关功能、截图记一笔和更深入的分析；导入、查重、审核、账单、导出、备份等清洗链路在基础版全部可用。

## 数据存在哪

```
<你的库>/bz-bill/
  txns/YYYY-MM.jsonl                 账目，一行一笔
  pending/<batchId>.jsonl            待审核的批次（last-import.json 存当前审核进度）
  batches.jsonl                      导入批次
  raw/<batchId>.jsonl                该批原始行（按「保留天数」清理）
  dropped/<batchId>.jsonl            已忽略的行
  rules.jsonl                        商户规则
  categories.jsonl                   自定义分类
  accounts.jsonl                     付款方式与期初余额
  changes.jsonl                      重导变更记录
  budgets.jsonl                      预算
  chat-sessions.json                 AI 对话记录
  ai-cache.jsonl                     AI 认商户缓存
  manifest.json                      数据容器标记
  index/fingerprints.txt             去重索引，启动时从 JSONL 重建
  inbox/                             账单信箱，自动导入的账单与已导入记录
  attachments/                       截图与票据原图
  backup/bz-bill-YYYYMMDDHHmmss.zip  账本备份，自动轮换保留最近 20 份
```

- 整个数据容器默认是库内 `bz-bill/`，可以在设置里换成别的目录并自动迁移。
- 附属文件（截图、收据原图）默认放 `bz-bill/attachments/`；旧版库根的 `bz-bill-attachments/` 会自动迁入。
- 备份 zip 默认写进 `bz-bill/backup/`，可随 vault 同步，也可以单独拷走。
- 导出的 Markdown 写在库内 `账单/`，月报在 `账单/报告/`。

## 网络与隐私

无需账号，笔记、账本与配置都保存在你自己的库里。联网只发生在以下几处：

- 调用你自己配置的 AI 服务（只发送该功能所需的提示与片段）；
- 激活、核对或注销授权时联系授权服务（`https://baizai.xyz/lic` 的 `/v1/activate`、`/v1/backfill`、`/v1/check`、`/v1/deactivate`）：只发送安装随机标识、随机库标识与库显示名、平台与系统、插件与 Obsidian 版本、语言与时区，不发送库路径、笔记内容与账本；同时读取公开的停用名单（GitHub / Gitee 的 `docs/revoked.json`）；
- 检查更新、读取更新日志与公告（含授权服务下发的策略与公告）。

其余功能离线可用。

## AI 怎么工作

- **只建议，不写库**：AI 认商户、认截图、标分歧、复盘与回答，最终写库的是确定性代码；模型出错不会污染账本。
- **一个模型**：认商户、读截图、回答账本问题都用同一套配置（端点 + Key + 模型名），少一个配错的地方。
- **数字本地算**：账本问答与复盘里的统计、图表和方案卡底稿由本地算好；方案卡按固定规则估算可优化空间，并附 4 周后的复盘提示，模型只负责解释。
- **缓存**：同一商户只问一次，结果按商户名缓存，重复导入不重复花钱。
- **可以完全不用**：不填 Key，审核、账单、统计、导出照常可用，只是没有 AI 辅助。

## 界面语言

跟随 Obsidian 的语言，也可以在 **设置 → 通用 → 界面语言** 里手动指定简体中文或 English。切换后当前面板立即重绘。

## 常见问题

- **支持哪些平台？** 支付宝（交易明细与记账本）、微信支付、银行流水（CSV / XLSX / OFX / QFX），以及美团、京东、淘宝、抖音等通用表格；认不出列的可以在导入预览里手动映射。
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

构建产物 `main.js` 由 esbuild 生成，不进 git。报告、截图与真实账单样本留在本地私密目录和已 gitignore 的 `samples/`，都不进仓库。

## 许可

本项目以 [GPL-3.0](LICENSE) 许可发布。

内置品牌图标取自 [Simple Icons](https://simpleicons.org)（CC0 1.0）与 Arcticons（CC BY-SA 4.0）等 Iconify 集合；品牌名称与图形商标归各公司所有，仅用于识别商户。

---

<a name="english" id="english"></a>

## English

<div align="center">
  <img src="docs/images/mark.svg" width="76" height="76" alt="">
  <h1>bz bill</h1>
  <p><b>An AI ledger — faster, sharper, more in tune with you.</b><br>
  <sub>Multi-platform transaction feeds: automatic duplicate checks, review and categorisation, merchant recognition, disagreement flags, screenshot capture, multi-dimensional stats, AI reviews and advice.</sub></p>

  <p>
    <a href="https://obsidian.md"><img src="https://img.shields.io/badge/OBSIDIAN-%E2%89%A5%201.8.7-8a6a3a?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.8.7+"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases/latest"><img src="https://img.shields.io/github/v/release/yeshimei/bz-bill?style=flat-square&label=VERSION&labelColor=1f1f1e&color=6a6861" alt="Version"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases"><img src="https://img.shields.io/github/downloads/yeshimei/bz-bill/total?style=flat-square&label=DOWNLOADS&labelColor=1f1f1e&color=6d8795" alt="Downloads"></a>
    <img src="https://img.shields.io/badge/PLATFORM-DESKTOP%20%2B%20MOBILE-5f7f57?style=flat-square&labelColor=1f1f1e" alt="Desktop + mobile">
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yeshimei/bz-bill?style=flat-square&label=LICENSE&labelColor=1f1f1e&color=5f7f57" alt="GPL-3.0"></a>
  </p>

  <p>
    <a href="https://github.com/yeshimei/bz"><img src="https://img.shields.io/badge/BZ-ALL%20IN%20ONE-7c3aed?style=flat-square&labelColor=1f1f1e" alt="BZ: all in one"></a>
    <a href="https://github.com/yeshimei/bz-reader"><img src="https://img.shields.io/badge/BZ%20READER-BEAUTIFUL%20READER-8a6a3a?style=flat-square&labelColor=1f1f1e" alt="BZ Reader: a beautiful reader"></a>
    <a href="https://github.com/yeshimei/bz-review"><img src="https://img.shields.io/badge/BZ%20REVIEW-AI%20FLASHCARDS-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Review: AI flashcards"></a>
    <a href="https://github.com/yeshimei/bz-home"><img src="https://img.shields.io/badge/BZ%20HOME-SUPER%20HOME%20PAGE-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Home: the super home page"></a>
    <a href="https://github.com/yeshimei/bz-sync"><img src="https://img.shields.io/badge/BZ%20SYNC-MULTI-DEVICE%20SYNC-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Sync: multi-device sync"></a>
  </p>

  <p><sub>QQ group 1130883117 · <a href="#support">Support the author</a></sub></p>

  <p><sub><a href="README.md">简体中文</a> · <b>English</b></sub></p>
</div>

<p align="center">
  <img src="docs/images/en/intro.gif" alt="bz bill intro: clean the ledger — faster, sharper, more you">
</p>

<p align="center">
  <img src="docs/images/en/home-desktop-light.webp" alt="Overview: this month's spending, income, net and daily average, plus four entry points">
</p>

<p align="center"><b>Bills · monthly overview · search and filter · refunds awaiting a parent</b></p>

<p align="center">
  <img src="docs/images/en/bills-desktop-light.webp" alt="Bills: monthly spending overview, search and filters, category chips, refunds awaiting a parent and the bill list">
</p>

<p align="center"><b>Review · needs your call · AI merchant naming · confirm by group</b></p>

<p align="center">
  <img src="docs/images/en/review-desktop-light.webp" alt="Review: three tabs with 10 entries to decide, AI merchant naming, the first merchant group ready to confirm and Commit at the bottom">
</p>

<p align="center"><b>Insights · spending by category · who you paid</b></p>

<p align="center">
  <img src="docs/images/en/insight-desktop-light.webp" alt="Insights: spending-by-category donut and top six merchants by net amount">
</p>

<p align="center"><b>AI chat · numbers computed locally, the model only explains and advises</b></p>

<p align="center">
  <img src="docs/images/en/chat-desktop-light.webp" alt="AI chat: a monthly review answer with trend commentary, a monthly net-spending line chart and category rows">
</p>

### Installation

Install from the community directory:

1. Open **Settings → Community plugins** and turn off Restricted mode.
2. Click **Browse**, search for **bz bill**, and install.
3. Enable it — a bz icon appears in the left ribbon; start from the dashboard.

If it does not show up in the directory, or you prefer BRAT, add this repository with [BRAT](https://github.com/TfTHacker/obsidian42-brat), or download `main.js`, `manifest.json` and `styles.css` from the latest Release into `<your vault>/.obsidian/plugins/bz-bill/`, then enable the plugin.

### Features

| Group | Feature | Free | Pro |
|---|:---|:---:|:---:|
| **Import & cleanup** | Alipay / WeChat / bank / CSV·XLSX·OFX<br><sub>Alipay transaction details and cashbook, WeChat, banks, generic sheets</sub> | ✓ | ✓ |
|  | Import preview and column mapping<br><sub>edit column mapping, date order, signs, decimal comma, delimiter</sub> | ✓ | ✓ |
|  | Custom sources and column mapping<br><sub>saves column mapping plus date, sign and decimal rules for next time</sub> | ✓ | ✓ |
|  | Auto-import from the inbox folder<br><sub>watches a folder; optional AI merchant naming</sub> | ✓ | ✓ |
|  | Three-tier dedupe and duplicate-import guard<br><sub>repeat imports are flagged instead of added twice</sub> | ✓ | ✓ |
|  | Re-import change review<br><sub>apply or ignore amount, direction and status changes; refund status adds an offset</sub> | ✓ | ✓ |
|  | Refund pairing and net totals<br><sub>platform order ID + merchant order ID matching; cross-month and partial refunds offset automatically</sub> | ✓ | ✓ |
|  | Conflicting rows flagged in red | ✓ | ✓ |
|  | No mixing currencies<br><sub>shown in original currency; unconverted amounts stay out of base-currency totals</sub> | ✓ | ✓ |
| **Review** | Four-tier colouring and confidence | ✓ | ✓ |
|  | Confirm a whole group, recategorise per row<br><sub>one review per group, still editable row by row</sub> | ✓ | ✓ |
|  | Auto-reviewed green zone<br><sub>transfers, platform noise, payment QR codes and small one-sided items classified automatically</sub> | ✓ | ✓ |
|  | Counterparty group cards<br><sub>transfers, red packets, payment QR codes and personal flows grouped with one decision</sub> | ✓ | ✓ |
|  | Edit fields during review<br><sub>change amount, date, merchant, direction, category or note before import</sub> | ✓ | ✓ |
|  | Remember this merchant<br><sub>category / keep or drop / merchant rename; Free: 50 rules, Pro: unlimited</sub> | Partial | ✓ |
|  | Bad-row list: which line we could not read | ✓ | ✓ |
|  | AI merchant naming<br><sub>batched per merchant, results cached</sub> | — | ✓ |
|  | AI review of a whole batch<br><sub>flags disagreements only</sub> | — | ✓ |
| **Bills** | Day / month / year views | ✓ | ✓ |
|  | Search and multi-condition filters<br><sub>direction, category, reimbursement, payment method and more</sub> | ✓ | ✓ |
|  | Detail editing and batch recategorising<br><sub>includes batch payment-method editing</sub> | ✓ | ✓ |
|  | Delete confirmation, re-import to restore | ✓ | ✓ |
|  | Restore ignored bills<br><sub>searchable, view by reason, restore in bulk</sub> | ✓ | ✓ |
|  | Reimbursement markers<br><sub>pending / reimbursed and filtering; ageing analysis is Pro</sub> | ✓ | ✓ |
|  | Notes and tags<br><sub>add notes and tags to bills</sub> | ✓ | ✓ |
| **Analysis** | Date range<br><sub>this month / last month / last 30 days / this year / all and custom</sub> | ✓ | ✓ |
|  | Net spend / expense / income / daily average | ✓ | ✓ |
|  | Category share | ✓ | ✓ |
|  | Merchant ranking | ✓ | ✓ |
|  | Monthly trend and income/expense mix | ✓ | ✓ |
|  | Subscription detection<br><sub>free: top 3 · Pro: full list</sub> | Partial | ✓ |
|  | Worth a look<br><sub>free: 4 kinds · Pro: 10 kinds</sub> | Partial | ✓ |
|  | Month forecast<br><sub>where this month is heading</sub> | — | ✓ |
|  | Amount structure<br><sub>count buckets, median, largest share</sub> | — | ✓ |
|  | Weekly and monthly rhythm<br><sub>weekday, before/after payday</sub> | — | ✓ |
|  | Merchant depth<br><sub>average ticket, repurchase gap, trend</sub> | — | ✓ |
|  | Category drift<br><sub>what changed against last year</sub> | — | ✓ |
|  | Spend concentration | — | ✓ |
|  | Reimbursement ageing | — | ✓ |
|  | Year-long calendar heatmap | — | ✓ |
| **Entry** | Add one by hand<br><sub>merchant history suggestions; link an original expense as a refund</sub> | ✓ | ✓ |
|  | Add one from a screenshot<br><sub>multi-image recognition, original image kept, drafts still go to review</sub> | — | ✓ |
| **Data** | Local JSONL ledger<br><sub>your own plain files</sub> | ✓ | ✓ |
|  | Backup and restore<br><sub>zip backup and restore, automatic rotation keeping the latest 20</sub> | ✓ | ✓ |
|  | Undo imports batch by batch<br><sub>every batch is listed, and a whole batch can be undone</sub> | ✓ | ✓ |
|  | Account balance projection<br><sub>grouped by payment method; opening balances project balances</sub> | ✓ | ✓ |
|  | Movable data folder<br><sub>ledger and attachment folders can be changed and moved</sub> | ✓ | ✓ |
|  | Category and payment-method management<br><sub>create subcategories; add, edit, disable or delete payment methods</sub> | ✓ | ✓ |
|  | Home module toggles<br><sub>home overview and module visibility configurable</sub> | ✓ | ✓ |
|  | Traceable records<br><sub>source, batch, original order ID, refund link</sub> | ✓ | ✓ |
| **Output & AI** | CSV / JSON / Markdown export<br><sub>export the current view or the whole ledger</sub> | ✓ | ✓ |
|  | Monthly report<br><sub>writes the last month as a Markdown report into the reports folder</sub> | ✓ | ✓ |
|  | Multiple AI providers<br><sub>DeepSeek / OpenAI / Claude / Gemini / Ollama / LM Studio / custom endpoint</sub> | — | ✓ |
|  | Ask the ledger<br><sub>streaming answers, chat history, inline charts and action-plan cards; numbers computed locally</sub> | — | ✓ |

Total: Free 38 items, Pro 54 items (partial rows count toward neither total).

Bills and recent entries on Overview show 198 built-in merchant icons, falling back to the merchant's first character when no icon matches.

### Paid features

The Basic tier is free forever. A Pro licence unlocks AI features, screenshot entry and deeper analysis: [purchase page](https://www.creem.io/stores/baizai) (international store; Chinese UI opens the local shop).

- Paste the code in **Settings → Licence**. The signature is verified locally; the first activation checks in with the licence service once, then works offline according to the server policy (you get a reminder after a long offline stretch).
- A licence code has a device limit — if it is reached, clear the licence on an old device under **Settings → Licence** and try again. On a new machine, just paste the same code again.
- One build covers desktop and mobile.

Import, dedupe, review, bills, export and backup stay free in the Basic tier.

### Network and privacy

No account is needed. Your notes, ledger and settings stay in your own vault. Network access happens only in these places:

- calling the AI service you configure (only the prompt and snippets that feature needs);
- contacting the licence service on activation, check-in or deactivation (`/v1/activate`, `/v1/backfill`, `/v1/check`, `/v1/deactivate` under `https://baizai.xyz/lic`): only a random install ID, random vault ID and vault display name, platform and OS, plugin and Obsidian versions, locale and timezone are sent — never vault paths, notes or ledger data; plus reading the public revocation list (GitHub / Gitee `docs/revoked.json`);
- checking for updates and loading the changelog and announcements (including policy and notices from the licence service).

Everything else works offline.

### Where data lives

```
<your vault>/bz-bill/
  txns/YYYY-MM.jsonl                 entries, one per line
  pending/<batchId>.jsonl            batches awaiting review (last-import.json holds review progress)
  batches.jsonl                      import batches
  raw/<batchId>.jsonl                raw rows for that batch (pruned by "keep raw" days)
  dropped/<batchId>.jsonl            ignored rows
  rules.jsonl                        merchant rules
  categories.jsonl                   custom categories
  accounts.jsonl                     payment methods and opening balances
  changes.jsonl                      re-import change log
  budgets.jsonl                      budgets
  chat-sessions.json                 AI chat history
  ai-cache.jsonl                     AI merchant-naming cache
  manifest.json                      data-container marker
  index/fingerprints.txt             dedupe index, rebuilt from JSONL on startup
  inbox/                             bill inbox: dropped files and imported records
  attachments/                       screenshots and receipt originals
  backup/bz-bill-YYYYMMDDHHmmss.zip  ledger backups, rotating the latest 20
```

- The whole data container defaults to `bz-bill/` in your vault; you can change it in settings and migrate automatically.
- Attachments (screenshots, receipt originals) live in `bz-bill/attachments/`; legacy vault-root `bz-bill-attachments/` folders migrate automatically.
- Backups zip into `bz-bill/backup/`; they travel with the vault or can be copied out on their own.
- Exported Markdown goes to `账单/`; monthly reports go to `账单/报告/`.

### How AI works

- **Advice only, never writes the ledger** — AI names merchants, reads screenshots, flags disagreements, reviews and answers; the write to the ledger is always deterministic code, so a bad model response cannot corrupt your data.
- **One provider** — merchant naming, screenshot reading and ledger Q&A share the same configuration (endpoint + key + model name).
- **Numbers computed locally** — charts, totals and the basis of action-plan cards are computed locally; plan cards estimate room to trim using fixed rules and add a 4-week review prompt, while the model only explains.
- **Cached** — each merchant is asked once and cached by merchant name, so re-importing does not cost extra tokens.
- **Completely optional** — without a key, review, bills, stats and export still work; you only miss the AI assistance.

### Interface language

Follows Obsidian's language, or set Simplified Chinese / English explicitly in **Settings → General → Interface language**. The current pane redraws immediately.

### Licence

[GPL-3.0](LICENSE).

Built-in brand icons come from [Simple Icons](https://simpleicons.org) (CC0 1.0), Arcticons (CC BY-SA 4.0) and other Iconify sets. Brand names and logos are trademarks of their respective owners and are used only to identify merchants.
