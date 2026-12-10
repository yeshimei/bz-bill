/**
 * 导入管线：文件字节 → 批次 + Txn + Decision。
 *
 * 只做确定性的事：嗅探 → 解析 → 归一化 → 去重 → 分类 → 出审核建议 → 写库。
 *
 * **不写 entries**：入库要等用户审核确认（`appendEntries` 是另一个动作）。
 * 所以同一文件第二次导入时，查重完全依赖库里已有的 entries——这正是增量的核心。
 */

import { sha1Bytes, sha1Hex } from '../util/sha1'

import { locale, t, type MsgKey } from '../../i18n/strings'
import { classifyTransaction } from '../classify'
import { detectChanges } from '../change/detect'
import { resolveAccount } from '../account/resolve'
import { sniffSource } from '../ingest/sniff'
import { matchTxns } from '../match'
import { buildDedupKey, resolveFlowType } from '../normalize'
import { isRefundedStatus } from '../normalize/flow'
import {
  merchantMatchesExpense,
  merchantsMatch,
  orderIdsMatch,
  orderVariants,
  refundedAmountOfStatus,
} from '../refund/pair'
import { applyUserRules } from '../review/apply-rules'
import { autoTransferOutcomes } from '../review/auto'
import { tierOf } from '../review'
import { externalIdOf, rawToTxn, txnFailureOf } from './to-txn'
import type { TxnFailure } from './to-txn'

import type { ClassifyResult } from '../classify'
import type { MatchOutcome } from '../match'
import type {
  Account,
  ChangeRecord,
  Decision,
  DropReason,
  Entry,
  ImportBatch,
  ParseInput,
  Parser,
  RawRecord,
  Repo,
  Rule,
  SourceId,
  Txn,
} from '../model/types'

export interface ImportOptions {
  /** 解析器集合，数组顺序即嗅探同分时的优先级 */
  parsers: Parser[]
  /** 用户规则；不传则从 `repo.listRules()` 读 */
  rules?: Rule[]
  /** 注入当前时间，便于测试出可重现的批次 */
  now?: () => string
}

export interface ImportStats {
  /** 原始数据行数 = parsed + failed */
  total: number
  /** 成功归一化成 Txn 的条数 */
  parsed: number
  /** 没变成 Txn 的行数（解析器跳过的 + 归一化失败的） */
  failed: number
  accept: number
  merge: number
  drop: number
  unknown: number
  /** decisions 的分档计数，加总等于 decisions.length */
  tier: { green: number; orange: number; yellow: number; red: number }
}

export interface ImportResult {
  batch: ImportBatch
  txns: Txn[]
  decisions: Decision[]
  warnings: string[]
  /** 所有没变成 Txn 的物理行号（升序去重） */
  failedRows: number[]
  /** 同一笔在平台侧变了（金额/方向/状态），M1 只记录不自动改 */
  changes?: ChangeRecord[]
  stats: ImportStats
}

/** 解析器版本，写进 ImportBatch.parserVersion。字段映射变了就升这个号 */
const PARSER_VERSION = 'm0'

/** 分类置信度低于该值认为「商户没认出来」，进黄色区 */
const MIN_CLASSIFY_CONFIDENCE = 0.5

/**
 * 指纹命中（L2 / 批内指纹）的判定置信度。
 *
 * 必须低于 0.75：指纹按分钟粒度，命中只代表「疑似重复」，
 * 不能靠高置信度把它推进绿色区。候选分只用来展示相似度，不参与判定。
 */
const FINGERPRINT_SUSPECT_CONFIDENCE = 0.5

/** 一次最多在 warning 里列多少个行号 */
const MAX_LISTED_ROWS = 10

/** 坏行原因 → 用户可见文案。缺日期与缺金额都归「缺列」 */
const FAILURE_KEYS: Record<TxnFailure, MsgKey> = {
  missingDate: 'err.import.failureMissing',
  missingAmount: 'err.import.failureMissing',
  badDate: 'err.import.failureDate',
  badAmount: 'err.import.failureAmount',
}

// ============================================================
// 删单理由与文案
// ============================================================

/** 用户可见的短文案，一句话。值在展示时现取，切语言不用重建已出的决策 */
const DROP_REASON_KEYS: Record<DropReason, MsgKey> = {
  duplicate: 'reason.drop.duplicate',
  card_repay: 'reason.drop.card_repay',
  wealth: 'reason.drop.wealth',
  transfer: 'reason.drop.transfer',
  closed: 'reason.drop.closed',
  refunded: 'reason.drop.refunded',
  invalid: 'reason.drop.invalid',
  coupon: 'reason.drop.coupon',
  reversal: 'reason.drop.reversal',
  self_transfer: 'reason.drop.self_transfer',
}

export function dropReasonText(reason: DropReason): string {
  return t(DROP_REASON_KEYS[reason])
}

/**
 * 「不计收支」的细分理由，按顺序命中即停：
 * 还款 → 理财 → 转账/提现/充值 → 兜底 transfer。
 */
const TRANSFER_REASON_RULES: readonly { reason: DropReason; keywords: readonly string[] }[] = [
  { reason: 'card_repay', keywords: ['还款'] },
  {
    reason: 'wealth',
    // 「余利宝」「投资理财」来自真实支付宝导出：网商银行转入余利宝，
    // 交易类型写「投资理财」、商品写「支付宝转入到余利宝」，
    // 只认零钱通/余额宝会落进兜底的「转账」，已忽略里分类不准
    keywords: ['零钱通', '理财通', '余额宝', '余利宝', '基金', '投资理财'],
  },
  { reason: 'transfer', keywords: ['转账', '提现', '充值'] },
]

/**
 * 拼接用于判断转账细分的文本：交易对方 + 商品 + **交易类型**。
 *
 * 不能用支付方式：支付方式「零钱通」只是钱从哪出，
 * 不代表这笔是理财申赎——个人转账也可能用零钱通付。
 */
function transferText(txn: Txn): string {
  return [txn.merchant, txn.description ?? '', txn.tradeType ?? ''].join(' ')
}

function inferTransferDropReason(txn: Txn): DropReason {
  const text = transferText(txn)
  for (const rule of TRANSFER_REASON_RULES) {
    if (rule.keywords.some((keyword) => text.includes(keyword))) return rule.reason
  }
  // 兜底「转账」之前再看一眼状态：真实支付宝账单里「不计收支 + 退款成功」
  // 是退款行（交易类型「退款」），不是转账；还款/理财已在上面命中，
  // 优先级仍是「细分理由优先于状态」，不改变既有口径。
  if (isRefundedStatus(txn.sourceStatus ?? '')) return 'refunded'
  return 'transfer'
}

/**
 * 归一化层给出的删单建议只取决于平台状态文本（`resolveFlowType` 的第二个参数），
 * 所以这里直接用已存进 Txn 的 sourceStatus 反推，不必再碰原始字段。
 */
function statusDropReason(txn: Txn): DropReason | undefined {
  return resolveFlowType('', txn.sourceStatus ?? '').dropReason
}

// ============================================================
// Decision
// ============================================================

/** 命中即停的规则链，顺序见任务规格（不能调换） */
function decideFor(
  txn: Txn,
  match: MatchOutcome | undefined,
  classified: ClassifyResult,
  conflicted = false,
): Decision {
  const base = {
    txnId: txn.id,
    state: 'pending' as const,
    locked: false,
    origin: 'rule' as const,
    ...(conflicted ? { conflict: true } : {}),
  }

  // 1. 硬重复：同 dedupKey（强 ID）命中，或同批次内同单号重复
  if (match !== undefined && match.kind === 'duplicate') {
    return {
      ...base,
      action: 'drop',
      dropReason: 'duplicate',
      confidence: 0.99,
      // 同单号但金额/方向对不上：这是「数据打架」，不是普通重复，
      // 标 conflict 进红区，用户必须看一眼变更记录再决定
      reasonText: conflicted ? t('reason.conflicted') : dropReasonText('duplicate'),
    }
  }

  // 2. 平台状态判死：交易关闭 / 支付失败 / 还款失败
  //
  //    放在「不计收支」之前：「还款失败」的交易类型里带「还款」，
  //    先走转账分支就会被归进账户划转卡，金额和笔数都虚增；
  //    失败就是失败，跟它长什么样无关。状态写在平台字段里，没有二义，直接自动判。
  //
  //    「已退款 / 已全额退款」不在这里抢：退款入账（refund）要留下冲减原支出；
  //    转账-退款这类行交给下面的转账分支，由 inferTransferDropReason 兜底，
  //    结果同样是 refunded，但「不计收支」这个前提先成立。
  const statusReason = txn.flowType === 'refund' ? undefined : statusDropReason(txn)
  if (statusReason !== undefined && statusReason !== 'refunded') {
    return {
      ...base,
      action: 'drop',
      dropReason: statusReason,
      confidence: 0.95,
      reasonText: dropReasonText(statusReason),
      auto: true,
    }
  }

  // 3. 不计收支：还款 / 理财 / 提现，不参与收支统计
  if (txn.flowType === 'transfer') {
    const dropReason = inferTransferDropReason(txn)
    return {
      ...base,
      action: 'drop',
      dropReason,
      confidence: 0.95,
      reasonText: dropReasonText(dropReason),
    }
  }

  // 3.5 支出侧的状态判死：已全额退款 / 已退款
  if (statusReason !== undefined) {
    return {
      ...base,
      action: 'drop',
      dropReason: statusReason,
      confidence: 0.95,
      reasonText: dropReasonText(statusReason),
      auto: true,
    }
  }

  // 4. 0 元占位行：拼多多「先用后付」下单、「医保支付(不含自费)」这类行
  //    一分钱都不动，留在账本里只会多出 ¥0.00 的支出行，把笔数与分类占比摊薄。
  //
  //    0 元退款回执同样在这里收掉：它冲减不了任何金额（0 抵 0），
  //    留在橙档只会给一句「整笔删掉会让净支出少算」的错误警告——
  //    真实样本里那 3 笔 ¥0.00 退款回执就是这么占着待审核的。
  if (txn.amountCents === 0) {
    // 退款回执保留「已退款」的理由：已忽略列表里一眼能看出它是什么，
    // 0 元只是它不值得进收支，不是「无效行」
    const zeroReason: DropReason = txn.flowType === 'refund' ? 'refunded' : 'invalid'
    return {
      ...base,
      action: 'drop',
      dropReason: zeroReason,
      confidence: 0.95,
      reasonText:
        zeroReason === 'refunded' ? dropReasonText('refunded') : t('reason.zeroAmount'),
      auto: true,
    }
  }

  // 5. 疑似重复（L2 指纹 / L3 模糊 / 批内指纹）：M0 没有 merge 落库能力，
  //    `merge` 会让这笔账在用户点「确认」后静默消失。标 unknown 进黄色区，
  //    用户必须显式改成「录入」或「删除」。
  if (match !== undefined && match.kind === 'candidate') {
    const scores = match.candidates.map((candidate) => candidate.score)
    const confidence =
      match.by === 'fingerprint'
        ? FINGERPRINT_SUSPECT_CONFIDENCE
        : scores.length > 0
          ? Math.max(...scores)
          : FINGERPRINT_SUSPECT_CONFIDENCE
    return {
      ...base,
      action: 'unknown',
      confidence,
      issueGroup: 'dup_suspect',
      candidates: match.candidates.map((candidate) => candidate.entryId),
      reasonText: t('reason.suspectDup'),
    }
  }

  // 6. 其余：录入。分类没底气时进黄色区
  const decision: Decision = { ...base, action: 'accept', confidence: classified.confidence }
  if (classified.confidence < MIN_CLASSIFY_CONFIDENCE) {
    decision.issueGroup = 'merchant_unknown'
    decision.reasonText = t('reason.unknownMerchant')
  }
  return decision
}

// ============================================================
// 成对退款
// ============================================================

/**
 * 同批次存在配对退款时，把被标 `refunded` 的支出行保留下来。
 *
 * 一笔退款只能对上一笔支出：退款金额与支出金额相同，两笔同额支出共用一笔
 * 退款时，只保留先出现的那笔，另一笔继续按 `refunded` 删掉；否则净支出会
 * 少算一笔。退款行本身如果已经被判 drop（重复 / 规则忽略），也不能拿来
 * 救支出。
 *
 * 没有配对就维持原判定（删掉）：单边出现的「已全额退款」支出，删掉是安全的，
 * 保留反而会让一笔已经作废的消费留在账本里。
 */
function reconcilePairedRefunds(txns: Txn[], decisions: Decision[]): void {
  if (txns.length < 2) return

  // 先按金额分桶，避免每笔支出都扫一遍全部退款行
  const refundsByAmount = new Map<number, Txn[]>()
  for (let index = 0; index < txns.length; index += 1) {
    const txn = txns[index]
    const decision = decisions[index]
    if (txn === undefined || decision === undefined) continue
    if (txn.flowType !== 'refund' || txn.merchantKey === '') continue
    if (decision.action === 'drop') continue
    const list = refundsByAmount.get(txn.amountCents)
    if (list === undefined) refundsByAmount.set(txn.amountCents, [txn])
    else list.push(txn)
  }
  if (refundsByAmount.size === 0) return

  for (let index = 0; index < txns.length; index += 1) {
    const txn = txns[index]
    const decision = decisions[index]
    if (txn === undefined || decision === undefined) continue
    if (txn.flowType !== 'expense' || decision.dropReason !== 'refunded') continue
    if (txn.merchantKey === '') continue
    // 状态里写明只退了一部分的支出，不能拿同额的退款来抵：那笔退款是整额
    // 退给别的单的（京东 100 元的单只退了 14.62，剩下的钱仍花出去了）。
    // 部分退款由 keepPartialRefundExpenses 保留、由 pair 的状态通道配自己的退款。
    const declared = refundedAmountOfStatus(txn.sourceStatus ?? '')
    if (declared !== null && declared < txn.amountCents) continue

    const partners = refundsByAmount.get(txn.amountCents)
    if (partners === undefined) continue
    const partnerIndex = partners.findIndex((partner) => merchantMatchesExpense(partner.merchantKey, txn))
    if (partnerIndex < 0) continue
    // 消费掉这一笔退款，下一笔同额支出不能再用它抵消。
    partners.splice(partnerIndex, 1)

    const next: Decision = {
      ...decision,
      action: 'accept',
      confidence: 0.9,
      reasonText: t('reason.refundKept'),
    }
    delete next.dropReason
    decisions[index] = next
  }
}

/**
 * 部分退款的支出行必须留下（微信「已退款(¥2.00)」）。
 *
 * 归一化只看到「支出 + 已退款」就建议 `refunded`（整笔删），这对全额退款成立，
 * 对部分退款是错的：¥18.97 的订单只退回来 ¥2.00，剩下的仍是花掉的钱，
 * 整笔删掉等于这笔消费凭空消失，退款那条又只能按「金额最接近」挂到别的单上。
 *
 * 状态里写明的退款金额小于支出金额时，支出行按保留处理；挂子行交给
 * `refund/pair` 的状态通道（额度约束保证不会超出）。
 */
function keepPartialRefundExpenses(txns: Txn[], decisions: Decision[]): void {
  for (let index = 0; index < txns.length; index += 1) {
    const txn = txns[index]
    const decision = decisions[index]
    if (txn === undefined || decision === undefined) continue
    if (txn.flowType !== 'expense' || decision.dropReason !== 'refunded') continue

    const refunded = refundedAmountOfStatus(txn.sourceStatus ?? '')
    if (refunded === null || refunded >= txn.amountCents) continue

    const next: Decision = {
      ...decision,
      action: 'accept',
      confidence: 0.9,
      reasonText: t('reason.partialRefundKept'),
    }
    delete next.dropReason
    decisions[index] = next
  }
}

/**
 * 退款回执与原支出的成对处理（P1-5 修订）。
 *
 * 2026 版支付宝的退款回执（不计收支 + 退款成功）是独立一行，原单同时被平台
 * 标成「交易关闭」。两种情形要分开：
 *
 * - **原单只是交易关闭**：钱付过又退回来了。父行救回来（标已全额退款），
 *   回执留在下面冲销，父行净 0.00 —— 净额不变，退款过程看得见。
 * - **原单被删是别的原因**（重复 / 转账 / 支付失败等）：回执一并忽略，
 *   否则会凭空多出一笔退款，把净支出压低。
 *
 * 0 元回执（先用后付 0 元单）不动钱，直接忽略，避免列表里出现 +0.00 的孤儿行。
 */
function reconcileRefundReceipts(
  txns: Txn[],
  decisions: Decision[],
  matchedParents: ReadonlyMap<string, Entry>,
): void {
  const expensesByAmount = new Map<number, number[]>()
  const expensesByOrder = new Map<string, number[]>()
  for (let index = 0; index < txns.length; index += 1) {
    const txn = txns[index]
    if (txn === undefined || txn.flowType !== 'expense') continue
    const list = expensesByAmount.get(txn.amountCents)
    if (list === undefined) expensesByAmount.set(txn.amountCents, [index])
    else list.push(index)

    const orderId = txn.externalId ?? ''
    for (const variant of orderVariants(orderId)) {
      const orderList = expensesByOrder.get(variant)
      if (orderList === undefined) expensesByOrder.set(variant, [index])
      else orderList.push(index)
    }
  }

  /** 一笔支出只能配一笔退款：同额的多笔支出不能都被同一条回执抵掉 */
  const paired = new Set<number>()
  for (let index = 0; index < txns.length; index += 1) {
    const refund = txns[index]
    const decision = decisions[index]
    if (refund === undefined || decision === undefined) continue
    if (refund.flowType !== 'refund' || decision.action === 'drop') continue

    // 0 元回执不动钱，不入账；先处理，免得它参与配对占额度
    if (refund.amountCents === 0) {
      decisions[index] = {
        ...decision,
        action: 'drop',
        dropReason: 'refunded',
        confidence: 0.9,
        reasonText: t('reason.refundReceiptZero'),
      }
      continue
    }

    if (refund.merchantKey === '') continue

    /**
     * 先按订单号认单：支付宝回执沿用原单号（末尾追加后缀），比「同额同商户」
     * 精确；同额多笔时也不会挂错。认不出来再退回金额 + 商户 + 日期。
     */
    const orderId = refund.externalId ?? ''
    const orderCandidates = new Set<number>()
    for (const variant of orderVariants(orderId)) {
      for (const expenseIndex of expensesByOrder.get(variant) ?? []) {
        const expense = txns[expenseIndex]
        if (expense === undefined) continue
        if (!orderIdsMatch(expense.externalId ?? '', orderId)) continue
        orderCandidates.add(expenseIndex)
      }
    }

    /**
     * 从候选池里挑一笔原支出：同一天取后出现的那行（退款多对应最近一笔消费）。
     * 单号候选池已经由单号认定，不再重复要求商户同名——回执与原单的商户
     * 写法可能不同（淘宝 / 天猫），单号才是准的。
     */
    const pick = (
      pool: Iterable<number>,
      keptOnly: boolean,
      requireMerchant = true,
    ): number => {
      let best = -1
      let bestDate = ''
      for (const expenseIndex of pool) {
        if (paired.has(expenseIndex)) continue
        const expense = txns[expenseIndex]
        if (expense === undefined) continue
        if (requireMerchant && !merchantsMatch(expense.merchantKey, refund.merchantKey)) continue
        if (expense.date > refund.date) continue
        const kept = decisions[expenseIndex]?.action !== 'drop'
        if (keptOnly && !kept) continue
        // 退款通常对应最近的一笔消费；同一天取后出现的那行
        if (best < 0 || expense.date >= bestDate) {
          best = expenseIndex
          bestDate = expense.date
        }
      }
      return best
    }

    const amountCandidates = expensesByAmount.get(refund.amountCents) ?? []
    let best = pick(orderCandidates, true, false)
    if (best < 0) best = pick(orderCandidates, false, false)
    if (best < 0) best = pick(amountCandidates, true)
    if (best < 0) best = pick(amountCandidates, false)
    if (best < 0) continue
    paired.add(best)

    const expenseDecision = decisions[best]
    if (expenseDecision === undefined || expenseDecision.action !== 'drop') continue

    // 原单是「交易关闭」：这笔钱没有真正花出去（关闭后原路退回），
    // 父行和回执都不该进账本。以前这里把父行救回来凑「支出 + 退款 = 0」，
    // 净额虽平，却让「原支出」虚增、审核页多出两张互相抵消的卡。
    if (expenseDecision.dropReason === 'closed') {
      decisions[index] = {
        ...decision,
        action: 'drop',
        dropReason: 'refunded',
        confidence: 0.95,
        reasonText: t('reason.refundReceiptVoid'),
        auto: true,
      }
      continue
    }

    // 父行只是「库里已有」（增量重导时每轮都判 duplicate）：钱确实花过、
    // 账也还在，回执不能跟着丢——丢了就再也找不回来，净支出永久虚高。
    // 回执照常入账，提交写库后由 refund/pair 按订单号 / 金额挂回那笔支出。
    if (expenseDecision.dropReason === 'duplicate') {
      const parentTxn = txns[best]
      const stored = parentTxn === undefined ? undefined : matchedParents.get(parentTxn.id)
      if (stored !== undefined && stored.flowType === 'expense') continue
    }

    decisions[index] = {
      ...decision,
      action: 'drop',
      dropReason: 'refunded',
      confidence: 0.9,
      reasonText: t('reason.refundReceiptVoid'),
    }
  }
}

// ============================================================
// 批次
// ============================================================

function defaultNow(): string {
  return new Date().toISOString()
}

/**
 * 文件哈希，用于批次 id 与「同一文件重复导入」的快速判断。
 *
 * 用 sha1 而不是 sha256：这里不是安全场景，只需要稳定、短、跨平台。
 * 关键是不能用 `node:crypto`——移动端没有。
 */
function fileHashHex(bytes: Uint8Array): string {
  return sha1Bytes(bytes)
}

/** 批次 id 生成串行化：并发导入时「先查后返回」会撞同一个 id */
let batchIdChain: Promise<void> = Promise.resolve()

function serializeBatchId<T>(task: () => Promise<T>): Promise<T> {
  const run = batchIdChain.then(task, task)
  batchIdChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/**
 * 批次 id：来源 + 文件哈希 + 时间戳；同一文件同秒内重复导入时追加序号。
 *
 * 必须每次导入都不同——Txn 的 id 是 `${batchId}:${rowNo}`，两批同 id 会撞车。
 */
/**
 * 本进程已分配但还没落库的批次 id。
 *
 * 并发导入时，第一个 id 分配完到 `putBatch` 落库之间有个窗口，第二个
 * `nextBatchId` 读 `listBatches()` 仍看不到它，会拿到同一个 id。串行化
 * `nextBatchId` 本身不够——它查的是仓储快照，不是「已分配」状态。这里
 * 把已分配的 id 记下来，作为 listBatches 之外的第二个占用来源。
 */
const reservedBatchIds = new WeakMap<Repo, Set<string>>()

function reservedFor(repo: Repo): Set<string> {
  let set = reservedBatchIds.get(repo)
  if (set === undefined) {
    set = new Set()
    reservedBatchIds.set(repo, set)
  }
  return set
}

async function nextBatchId(
  repo: Repo,
  source: SourceId,
  fileHash: string,
  createdAt: string,
): Promise<string> {
  const stamp = createdAt.replace(/\D/g, '').slice(0, 14)
  const base = `batch_${source}_${fileHash.slice(0, 8)}_${stamp}`
  const taken = new Set([
    ...(await repo.listBatches()).map((batch) => batch.id),
    ...reservedFor(repo),
  ])
  let candidate = base
  let seq = 2
  while (taken.has(candidate)) candidate = `${base}-${seq++}`
  reservedFor(repo).add(candidate)
  return candidate
}

/** 批次落库后释放预留 id：它已经在 listBatches 里，不必再占位 */
function releaseBatchId(repo: Repo, batchId: string): void {
  reservedFor(repo).delete(batchId)
}

/** 批次覆盖的记账日期范围（来自成功归一化的 txn） */
function periodOf(txns: Txn[]): { from?: string; to?: string } {
  let from: string | undefined
  let to: string | undefined
  for (const txn of txns) {
    if (from === undefined || txn.date < from) from = txn.date
    if (to === undefined || txn.date > to) to = txn.date
  }
  return { from, to }
}

/**
 * 「消失」检测：本次导出完整覆盖的区间里、来源相同、却不在本批次的已入库账目。
 *
 * 三条判定见 design §8.5，缺一条都会误伤：
 * 1. 来源相同；
 * 2. `periodFrom <= entry.date <= periodTo`（本次导出确实覆盖了那几天）；
 * 3. 本批次所有 txn 的 dedupKey / fingerprint 都不等于它。
 *
 * 只在**单一来源**时做：多文件混合导入的日期范围是并集，拿它判「完整覆盖」
 * 会把中间没导的月份整月判成消失。
 */
async function detectDisappeared(
  repo: Repo,
  txns: Txn[],
  batchId: string,
  now: string,
  failedDedupKeys: ReadonlySet<string>,
): Promise<ChangeRecord[]> {
  const sources = new Set(txns.map((txn) => txn.sourceRef.source))
  if (sources.size !== 1) return []

  const source = [...sources][0]
  if (source === undefined) return []

  const period = periodOf(txns)
  if (period.from === undefined || period.to === undefined) return []

  const seen = new Set<string>()
  for (const txn of txns) {
    if (txn.dedupKey !== '') seen.add(`k:${txn.dedupKey}`)
    if (txn.fingerprint !== '') seen.add(`f:${txn.fingerprint}`)
  }
  // 解析失败的坏行也带着原单号：它对应的已入库账目只是这一轮没归一化出来，
  // 不是平台消失了，不能判 disappeared（否则用户点删除会删掉真账，P2-27）。
  for (const dedupKey of failedDedupKeys) seen.add(`k:${dedupKey}`)

  const entries = await repo.listEntries({
    from: period.from,
    to: period.to,
    source,
  })

  const records: ChangeRecord[] = []
  for (const entry of entries) {
    // 自动生成的退款冲销条目不在平台账单里出现，不能判成消失
    if (entry.flowType === 'refund' && entry.refundOf !== undefined) continue
    if (entry.dedupKey !== '' && seen.has(`k:${entry.dedupKey}`)) continue
    if (entry.fingerprint !== '' && seen.has(`f:${entry.fingerprint}`)) continue

    records.push({
      id: `chg_dis_${batchId}_${entry.id}`,
      entryId: entry.id,
      batchId,
      kind: 'disappeared',
      before: {
        amountCents: entry.amountCents,
        direction: entry.direction,
        flowType: entry.flowType,
        sourceStatus: entry.sourceStatus ?? '',
        merchant: entry.merchant,
        dedupKey: entry.dedupKey,
        fingerprint: entry.fingerprint,
      },
      after: {},
      detectedAt: now,
      state: 'detected',
    })
  }
  return records
}

// ============================================================
// 主入口
// ============================================================

/**
 * 不走文件解析的导入入口：直接给一批已经建好的原始行。
 *
 * 三个新入口都靠它复用整条确定性管线（归一化 → 查重 → 分类 → 分档）：
 * - 通用 App / 银行流水解析器（它们只是把列名收敛成统一字段名）
 * - 手动记一笔（`manual`）
 * - AI 截图识别（`screenshot`）
 *
 * 这样「新增一个录入方式」不需要再写一遍去重与审核逻辑，也不会漏掉
 * `decideFor` 的规则链。
 */
export interface ImportRecordsInput {
  /**
   * 来源。传函数时按每条记录决定来源——多文件合并导入（支付宝 + 微信 +
   * 银行流水一次拖进来）需要它：不同来源的字段映射不同，但去重必须在
   * 同一个批次里做，否则跨文件的重复无法判出来。
   */
  source: SourceId | ((record: RawRecord) => SourceId)
  fileName: string
  records: RawRecord[]
  /** 解析器/识别层已经收集到的提示 */
  warnings?: string[]
  /** 解析阶段就确定的行号（例如金额为负的行） */
  failedRows?: number[]
  /** 没有文件字节时按记录内容生成，保证同一批数据可重现 */
  fileHash?: string
  /** 由调用方预先算好的批次 id（解析器需要在 parse 时就知道） */
  batchId?: string
  createdAt?: string
}

/** 记录内容 → 稳定哈希，用于批次 id 与「同内容重复导入」的快速判断 */
function recordsHash(source: string, fileName: string, records: RawRecord[]): string {
  const payload = records.map((record) => `${record.rowNo}\t${record.rawText}`).join('\n')
  return sha1Hex(`${source}\u0000${fileName}\u0000${payload}`)
}

export async function importRecords(
  input: ImportRecordsInput,
  repo: Repo,
  opts: ImportOptions,
): Promise<ImportResult> {
  const createdAt = input.createdAt ?? (opts.now ?? defaultNow)()
  const sourceOf: (record: RawRecord) => SourceId =
    typeof input.source === 'function' ? input.source : () => input.source as SourceId
  const firstSource = input.records.length > 0 ? sourceOf(input.records[0]!) : (typeof input.source === 'string' ? input.source : 'generic')

  const fileHash =
    input.fileHash ?? recordsHash(typeof input.source === 'string' ? input.source : 'mixed', input.fileName, input.records)
  const batchId =
    input.batchId ?? (await serializeBatchId(() => nextBatchId(repo, firstSource, fileHash, createdAt)))

  const warnings: string[] = [...(input.warnings ?? [])]
  const failed = new Set<number>(input.failedRows ?? [])
  const unnormalized: number[] = []
  const failureRows = new Map<TxnFailure, number[]>()
  const txns: Txn[] = []

  // 手动录入/截图识别的记录在构造时还不知道 batchId，这里统一盖章后再落盘；
  // 原始行确实带上了批次归属，回放时才能对上。
  //
  // 来源必须在**盖戳前**按原对象问一次：盖章会产生新对象，
  // 调用方传进来的「记录 → 来源」映射（Map 以对象为键）就查不到了，
  // 于是整批退化成一个兜底来源，多文件导入时来源全错。
  const records: RawRecord[] = []
  const sources: SourceId[] = []
  for (const raw of input.records) {
    records.push(raw.batchId === batchId ? raw : { ...raw, batchId })
    sources.push(sourceOf(raw))
  }

  for (let index = 0; index < records.length; index += 1) {
    const raw = records[index]!
    /* 解析器已经判坏的行只留原文供回放，不再归一化一遍：
       否则同一次坏行既报「金额为空」又报「无法归一化」，用户看到两条互相矛盾的提示。 */
    if (failed.has(raw.rowNo)) continue
    const txn = rawToTxn(raw, sources[index]!, { batchId })
    if (txn === null) {
      failed.add(raw.rowNo)
      unnormalized.push(raw.rowNo)
      const failure = txnFailureOf(raw, sources[index]!)
      if (failure !== null) {
        const list = failureRows.get(failure)
        if (list === undefined) failureRows.set(failure, [raw.rowNo])
        else list.push(raw.rowNo)
      }
      continue
    }
    txns.push(txn)
  }

  const sep = locale() === 'zh' ? '、' : ', '
  if (unnormalized.length > 0) {
    const listed = unnormalized.slice(0, MAX_LISTED_ROWS).join(sep)
    const more =
      unnormalized.length > MAX_LISTED_ROWS
        ? t('err.import.unnormalizedMore', { n: unnormalized.length })
        : ''
    warnings.push(t('err.import.unnormalized', { row: listed, more }))
  }

  // 分类再说一句：用户要知道该改日期格式、金额列，还是补列映射
  for (const [failure, rows] of failureRows) {
    const listedRows = rows.slice(0, MAX_LISTED_ROWS).join(sep)
    const more =
      rows.length > MAX_LISTED_ROWS
        ? t('err.import.unnormalizedMore', { n: rows.length })
        : ''
    warnings.push(t(FAILURE_KEYS[failure], { row: listedRows, more }))
  }

  // 外币且没有汇率：入库但要告诉用户它不会进合计
  const foreign = txns.filter((txn) => txn.currency !== undefined).length
  if (foreign > 0) warnings.push(t('warn.currency.foreign', { n: foreign }))

  // 支付方式归档成账户，供筛选、统计与详情页显示。重复写入无妨，读取按 id 去重。
  const accounts = new Map<string, Account>()
  for (const txn of txns) {
    if (txn.accountId === undefined) continue
    const account = resolveAccount(txn.payMethod, txn.sourceRef.source)
    accounts.set(account.id, account)
  }
  for (const account of accounts.values()) await repo.putAccount(account)

  const rules = opts.rules ?? (await repo.listRules())
  const outcomes = await matchTxns(txns, repo)

  // 变更检测：只看强 ID 命中的「同一笔」。命中后把已入库条目取回来比对，
  // 金额/方向/状态任一不同就记一条 ChangeRecord，交给用户在审核页处理。
  const matched = new Map<string, Entry>()
  for (const txn of txns) {
    const outcome = outcomes.get(txn.id)
    if (outcome === undefined || outcome.kind !== 'duplicate' || outcome.entryId === undefined) {
      continue
    }
    const entry = await repo.getEntry(outcome.entryId)
    if (entry !== null) matched.set(txn.id, entry)
  }
  const changes = detectChanges(txns, matched, batchId, createdAt)
  // 坏行的单号也要纳入「本批已覆盖」集合：坏行归不成 Txn，消失检测看不到它，
  // 不排除会把库里对应的真账误判成消失（P2-27）。
  const failedDedupKeys = new Set<string>()
  for (let index = 0; index < records.length; index += 1) {
    const raw = records[index]!
    if (!failed.has(raw.rowNo)) continue
    const source = sources[index]!
    const dedupKey = buildDedupKey(source, externalIdOf(raw, source))
    if (dedupKey !== null) failedDedupKeys.add(dedupKey)
  }
  // 消失：本次导出区间完整覆盖、来源相同，却没出现在本批次（design §8.5）
  changes.push(...(await detectDisappeared(repo, txns, batchId, createdAt, failedDedupKeys)))

  // 同单号但金额/方向对不上：平台改了单，或者两份文件互相打架。
  // 这类 txn 标 conflict 进红区——红区是唯一「必须展开确认」的档，
  // 以前没有任何代码产出 conflict，red 分档和 UI 红区等于死代码。
  const conflicted = new Set<string>()
  for (const change of changes) {
    if (change.kind === 'status_changed') continue
    const txnId = change.after.txnId
    if (typeof txnId === 'string' && txnId !== '') conflicted.add(txnId)
  }

  const decisions: Decision[] = []
  for (const txn of txns) {
    const classified = classifyTransaction(txn, rules)
    txn.categoryId = classified.categoryId
    if (classified.subCategoryId !== undefined) txn.subCategoryId = classified.subCategoryId
    decisions.push(decideFor(txn, outcomes.get(txn.id), classified, conflicted.has(txn.id)))
  }

  // 只退了一部分的支出先留下：否则它会以「已退款」的身份去同额桶里抢走
  // 本该配给整额父单的退款（京东 100 元的单只退了 14.62，却吃掉了另一笔
  // 整额退款，导致整额父单无伙伴可配、被删）
  keepPartialRefundExpenses(txns, decisions)
  // 成对退款在同一批里出现时，支出行不能删（见 reconcilePairedRefunds 注释）
  reconcilePairedRefunds(txns, decisions)
  // 原支出在本批被删时，退款回执一并删除（同生共死，P1-5）；
  // 父行只是「库里已有」时回执保留（增量重导 P0）
  reconcileRefundReceipts(txns, decisions, matched)

  // 高可信往来直接定：账户划转 / 长尾 / 平台噪音 / 收款码 / 单边小额个人。
  //
  // 放在退款配对之后：成对退款会把「已退款」的支出改回录入，那些行不是往来，
  // 不该被这里再判一次；也放在用户规则之前——用户明确设过的规则永远优先。
  const auto = autoTransferOutcomes(txns, decisions)
  if (auto.size > 0) {
    for (let index = 0; index < decisions.length; index += 1) {
      const decision = decisions[index]
      const txn = txns[index]
      if (decision === undefined || txn === undefined) continue
      const outcome = auto.get(decision.txnId)
      if (outcome === undefined) continue

      if (outcome.action === 'drop') {
        decision.auto = true
        decision.confidence = Math.max(decision.confidence, 0.95)
        continue
      }

      txn.flowType = outcome.flow ?? txn.flowType
      const reclassified = classifyTransaction(txn, rules)
      txn.categoryId = reclassified.categoryId
      if (reclassified.subCategoryId !== undefined) txn.subCategoryId = reclassified.subCategoryId
      const next: Decision = {
        txnId: decision.txnId,
        action: 'accept',
        confidence: 1,
        origin: decision.origin,
        locked: false,
        state: decision.state,
        auto: true,
      }
      if (decision.conflict === true) next.conflict = true
      decisions[index] = next
    }
  }

  // 用户上次在审核页亲手定过的，这一批直接照办。
  //
  // 放在所有系统推断之后：退款配对会把「已退款」的支出改回录入，
  // 但用户如果明确设过「这个商户的账要删」，那就该听用户的。
  // 命中的判定置 confirmed，用户不必再滑一遍。
  for (let index = 0; index < decisions.length; index += 1) {
    const decision = decisions[index]
    const txn = txns[index]
    if (decision === undefined || txn === undefined) continue
    const applied = applyUserRules(txn, decision, rules)
    if (applied.txn !== txn) Object.assign(txn, applied.txn)
    decisions[index] = applied.decision
  }

  const failedRows = [...failed].sort((a, b) => a - b)
  const stats: ImportStats = {
    total: txns.length + failedRows.length,
    parsed: txns.length,
    failed: failedRows.length,
    accept: 0,
    merge: 0,
    drop: 0,
    unknown: 0,
    tier: { green: 0, orange: 0, yellow: 0, red: 0 },
  }
  for (const decision of decisions) {
    // decision.action 的四个取值在 ImportStats 里都有同名计数位
    stats[decision.action] += 1
    // 分档是派生值，只用于统计，不写进 Decision
    stats.tier[tierOf(decision)] += 1
  }

  const batch: ImportBatch = {
    id: batchId,
    source: firstSource,
    sources: [...new Set(sources)],
    fileHash,
    fileName: input.fileName,
    parserVersion: PARSER_VERSION,
    createdAt,
    stats: { total: stats.total, parsed: stats.parsed, failed: stats.failed },
  }
  const period = periodOf(txns)
  if (period.from !== undefined) batch.periodFrom = period.from
  if (period.to !== undefined) batch.periodTo = period.to

  // 先落批次，再落原始行，最后落待审核 txn；entries 等用户确认。
  // changes 必须最后写：先写变更再写批次的话，导入中途失败会留下一批
  // 指向不存在批次的孤儿变更记录，审核页永远显示「平台侧变了」却点不动。
  await repo.putBatch(batch)
  releaseBatchId(repo, batchId)
  // 原始行全部保留（含归一化失败的行），映射修好后可以重放
  if (records.length > 0) await repo.putRawRecords(records)
  if (txns.length > 0) await repo.putTxns(txns)
  if (changes.length > 0) await repo.putChanges(changes)

  return {
    batch,
    txns,
    decisions,
    warnings,
    failedRows,
    ...(changes.length > 0 ? { changes } : {}),
    stats,
  }
}

/**
 * 导入一份账单文件。
 *
 * 认不出来源时抛错（含「无法识别」），其余情况一律允许部分成功：
 * 坏行进 `failedRows`，好行照常产出 Txn 与 Decision。
 */
export async function importBytes(
  input: ParseInput,
  repo: Repo,
  opts: ImportOptions,
): Promise<ImportResult> {
  const sniffed = sniffSource(input, opts.parsers)
  const parser = sniffed.parser
  if (parser === null) {
    throw new Error(
      t('err.import.unknownSource', {
        file: input.fileName,
        confidence: sniffed.confidence,
      }),
    )
  }

  const createdAt = (opts.now ?? defaultNow)()
  const fileHash = fileHashHex(input.bytes)
  // 与 importRecords 的同类路径一样串行化：两个同文件、同时间戳的并发导入
  // 若同时读到 listBatches() 的同一份快照，会拿到同一个 batchId， Txnc id
  // `${batchId}:${rowNo}` 随之撞车、两批数据混进一个批次。
  const batchId = await serializeBatchId(() => nextBatchId(repo, parser.id, fileHash, createdAt))

  const parsed = await parser.parse(input, batchId)

  return importRecords(
    {
      source: parsed.source,
      fileName: input.fileName,
      records: parsed.records,
      warnings: parsed.warnings,
      failedRows: parsed.failedRows,
      fileHash,
      batchId,
      createdAt,
    },
    repo,
    opts,
  )
}
