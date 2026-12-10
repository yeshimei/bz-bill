/**
 * 转账 / 红包的对方归组与口径建议。纯函数，无 IO。
 *
 * 旧口径把「转账」「微信红包」「二维码收款」整体判成不计收支，一张卡全删：
 * 真实账单里这类行占四成，亲戚给的钱、收的房租、卖二手收的款全被一起抹掉。
 *
 * 这里换一种算法：**同一个人只做一次决定**。人对人不逐笔猜备注——真实样本
 * 262 笔转账里只有 10 笔写了有意义备注，逐笔看等于看 252 个默认值。
 * 归到人之后，一组只回答一个问题：这组算支出、收入、按方向，还是往来。
 *
 * 「净额」只给会互相垫钱的关系（家人 / 伴侣 / 室友）：两边都记会让收支
 * 各虚增三万；净额由一条「往来净额」的汇总账承载，明细全部不计收支。
 */

import type { Direction, FlowType, SourceId, SourceRef, Txn } from '../model/types'

/** 这张卡是什么类型的对方 */
export type CounterpartyKind =
  /** 自己账户之间搬运：提现 / 充值 / 零钱通 / 理财 / 还款 */
  | 'account'
  /** 红包与赞赏码：发出是人情支出，收到是人情收入 */
  | 'redpacket'
  /** 收款码 / 群收款：别人付给你 */
  | 'collect'
  /** 平台结算：云账户 / 爱发电 / 电商提现 */
  | 'platform'
  /** 具体某个人 */
  | 'person'
  /** 单笔小额、凑不出一张卡的散人 */
  | 'longtail'

/**
 * 一张卡能选的四种口径。
 *
 * `both` 是「按方向」：出去的算支出、进来的算收入，两边都全额记。
 */
export type TransferFlow = 'expense' | 'income' | 'both' | 'transfer'

/** 建议理由，UI 翻成人话；核心层不产出文案 */
export type TransferReason =
  | 'account'
  | 'redpacket'
  | 'collect'
  | 'platform'
  | 'family'
  | 'landlord'
  | 'friend'
  | 'small'
  | 'unknown'

export interface TransferRow {
  txnId: string
  occurredAt: string
  direction: Direction
  amountCents: number
  /** 押金 / 借款 / 退款这类本金往来：钱回来了也不算收入 */
  principal: boolean
  /** 房租水电这类居住开销：有这类用途就按房东处理，不按净额 */
  living: boolean
}

export interface TransferCard {
  /** 卡 key，同一批内稳定 */
  key: string
  /** 卡头名字：对方名；账户卡与长尾卡为空串，由 UI 给固定标题 */
  name: string
  merchantKey: string
  kind: CounterpartyKind
  rows: TransferRow[]
  /** 非本金支出合计 */
  outCents: number
  /** 非本金收入合计 */
  inCents: number
  /** 本金往来合计（押金 / 借款 / 退款） */
  principalCents: number
  /** 建议口径 */
  advice: TransferFlow
  reason: TransferReason
}

export interface TransferPlan {
  flow: TransferFlow
  /** 只记净额：明细全部不计，另生成一条净额汇总账 */
  net: boolean
  /** 押金 / 借款这类本金不计收支 */
  excludePrincipal: boolean
}

export interface TransferImpact {
  expenseCents: number
  incomeCents: number
  /** 不写进账本的金额 */
  skipCents: number
  /** 不写进账本的笔数 */
  skipCount: number
  /** 选的方向与净额相反：不写账，UI 提示改选另一边 */
  conflict: 'net-in' | 'net-out' | null
  /** 净额汇总账的金额与笔数；0 表示不生成 */
  netCents: number
  netCount: number
}

export interface TransferNet {
  flowType: 'expense' | 'income'
  cents: number
  /** 结算日：组里最晚的一笔 */
  occurredAt: string
  count: number
  grossOutCents: number
  grossInCents: number
}

// ============================================================
// 归类
// ============================================================

/**
 * 账户划转只看「交易类型 + 商品」，不看备注与对方名。
 *
 * 备注里写「还款」的个人转账很常见，拿整段文本判会把真实往来错划成
 * 账户搬运，一次全删。账户划转的特征本来就在交易类型里
 * （`零钱提现` / `转入零钱通-来自零钱` / `投资理财`）。
 */
const ACCOUNT_WORDS: readonly string[] = [
  '零钱提现',
  '零钱充值',
  // 支付宝的「提现 / 提现到银行卡」「充值」写在交易类型或商品里，
  // 不带「零钱」二字；漏了它们，一笔提现会被当成单边个人往来自动判成支出
  '提现',
  '充值',
  '零钱通',
  '理财通',
  '余额宝',
  '余利宝',
  '投资理财',
  '基金',
  '还款',
  '赎回',
  '申购',
  '定期',
  '存款',
]

/** 平台结算方：钱是平台打给你的，不是某个人还你的 */
const PLATFORM_WORDS: readonly string[] = [
  '云账户',
  '爱发电',
  '小黑盒',
  '点淘',
  '淘宝',
  '拼多多',
  '抖音',
  '快手',
  '闲鱼',
  '微店',
  '有赞',
  '美团',
  '饿了么',
  '京东',
  '得物',
  '哔哩',
  'B站',
  '知乎',
  '微博',
  '头条',
  '番茄',
  '百家号',
  '财付通',
  '微信支付',
  '支付宝',
]

const FAMILY_WORDS: readonly string[] = [
  '老爸',
  '老妈',
  '爸爸',
  '妈妈',
  '父亲',
  '母亲',
  '老公',
  '老婆',
  '媳妇',
  '爱人',
  '儿子',
  '女儿',
  '哥哥',
  '姐姐',
  '弟弟',
  '妹妹',
  '爷爷',
  '奶奶',
  '姥姥',
  '姥爷',
  '叔叔',
  '阿姨',
  '舅舅',
  '姑姑',
  '岳父',
  '岳母',
  '公公',
  '婆婆',
]

const LANDLORD_WORDS: readonly string[] = ['房东', '租房', '公寓', '物业', '中介', '民宿', '寓舍']

/** 本金往来：钱本来就要还回来 / 退回来，记成收支会虚增两边 */
const PRINCIPAL_WORDS: readonly string[] = ['押金', '保证金', '定金', '借款', '垫付', '退款', '退还']

/** 居住开销：出现这些用途，说明对方是房东 / 公寓，不能按净额一刀切 */
const LIVING_WORDS: readonly string[] = ['房租', '租金', '水电', '水费', '电费', '物业', '保洁', '取暖', '燃气']

/** 单笔低于 100 元、只有一笔的散人并进长尾 */
const LONGTAIL_MIN_CENTS = 10_000
/** 整组低于 20 元，建议别折腾，直接按往来 */
const SMALL_GROUP_CENTS = 2_000
/** 两边差额不到 1 元，视为平进平出 */
const EVEN_CENTS = 100
/** 平台结算低于 20 元当噪音 */
const PLATFORM_NOISE_CENTS = 2_000

function hasWord(text: string, words: readonly string[]): boolean {
  return words.some((word) => text.includes(word))
}

/** 账户 / 红包 / 收款码 / 平台 / 个人：一张卡只能属于一种 */
function kindOf(txn: Txn): CounterpartyKind {
  const type = txn.tradeType ?? ''
  const typeText = `${type} ${txn.description ?? ''}`
  if (hasWord(typeText, ACCOUNT_WORDS)) return 'account'
  if (type.includes('红包')) return 'redpacket'
  if (/二维码收款|群收款|赞赏码/.test(type)) return 'collect'
  if (txn.merchantKey !== '' && hasWord(txn.merchant, PLATFORM_WORDS)) return 'platform'
  if (txn.merchantKey !== '') return 'person'
  return 'longtail'
}

/** 本金行：备注 / 商品 / 交易类型里写着押金、借款、退款 */
function isPrincipalRow(txn: Txn): boolean {
  const text = `${txn.note ?? ''} ${txn.description ?? ''} ${txn.tradeType ?? ''}`
  return hasWord(text, PRINCIPAL_WORDS)
}

/** 居住开销行：备注里写着房租、水电、物业 */
function isLivingRow(txn: Txn): boolean {
  const text = `${txn.note ?? ''} ${txn.description ?? ''}`
  return hasWord(text, LIVING_WORDS)
}

// ============================================================
// 归组
// ============================================================

interface Acc {
  key: string
  name: string
  merchantKey: string
  kind: CounterpartyKind
  rows: TransferRow[]
}

function totalOf(rows: readonly TransferRow[]): number {
  let cents = 0
  for (const row of rows) cents += row.amountCents
  return cents
}

/** 建议口径：先看关系，再看方向与差额 */
function suggest(
  kind: CounterpartyKind,
  name: string,
  rows: readonly TransferRow[],
): { advice: TransferFlow; reason: TransferReason } {
  if (kind === 'account') return { advice: 'transfer', reason: 'account' }
  if (kind === 'longtail') return { advice: 'transfer', reason: 'small' }

  let out = 0
  let income = 0
  for (const row of rows) {
    if (row.principal) continue
    if (row.direction === 'out') out += row.amountCents
    else income += row.amountCents
  }
  const gross = out + income

  // 红包只有一边时「按方向」等于那一边：给出的建议必须是能按下去的那个按钮，
  // 否则卡上四个按钮一个都不亮，用户不知道这组现在算什么
  if (kind === 'redpacket') {
    if (out > 0 && income > 0) return { advice: 'both', reason: 'redpacket' }
    if (out > 0) return { advice: 'expense', reason: 'redpacket' }
    if (income > 0) return { advice: 'income', reason: 'redpacket' }
    return { advice: 'transfer', reason: 'redpacket' }
  }

  if (kind === 'collect') {
    if (income > 0 && out === 0) return { advice: 'income', reason: 'collect' }
    if (income > 0) return { advice: 'both', reason: 'collect' }
    return { advice: 'transfer', reason: 'collect' }
  }

  if (kind === 'platform') {
    if (totalOf(rows) < PLATFORM_NOISE_CENTS) return { advice: 'transfer', reason: 'small' }
    if (income > 0 && out === 0) return { advice: 'income', reason: 'platform' }
    return { advice: 'both', reason: 'platform' }
  }

  if (hasWord(name, LANDLORD_WORDS)) return { advice: 'expense', reason: 'landlord' }
  if (rows.some((row) => row.living)) return { advice: 'expense', reason: 'landlord' }

  if (gross < SMALL_GROUP_CENTS) return { advice: 'transfer', reason: 'small' }

  const dominant: TransferFlow = out > income ? 'expense' : income > out ? 'income' : 'both'
  const even = out > 0 && income > 0 && Math.abs(out - income) <= EVEN_CENTS
  if (even || dominant === 'both') return { advice: 'transfer', reason: 'friend' }

  const reason: TransferReason = hasWord(name, FAMILY_WORDS) ? 'family' : 'friend'
  return { advice: dominant, reason }
}

function toRow(txn: Txn): TransferRow {
  return {
    txnId: txn.id,
    occurredAt: txn.occurredAt,
    direction: txn.direction,
    amountCents: txn.amountCents,
    principal: isPrincipalRow(txn),
    living: isLivingRow(txn),
  }
}

/**
 * 把一批「不计收支」的个人往来归成若干张卡。
 *
 * 顺序固定：账户 → 红包 → 收款码 → 各对方（笔数多的在前）→ 长尾。
 * 账户卡与长尾卡永远只有一张，用户扫一眼就知道哪些是「不用管的」。
 */
export function buildTransferCards(txns: readonly Txn[]): TransferCard[] {
  const accounts: TransferRow[] = []
  const redpacket: TransferRow[] = []
  const collect: TransferRow[] = []
  const persons = new Map<string, Acc>()

  for (const txn of txns) {
    const kind = kindOf(txn)
    if (kind === 'account') {
      accounts.push(toRow(txn))
      continue
    }
    if (kind === 'redpacket') {
      redpacket.push(toRow(txn))
      continue
    }
    if (kind === 'collect') {
      collect.push(toRow(txn))
      continue
    }
    const key = txn.merchantKey !== '' ? txn.merchantKey : `\u0000${txn.merchant}`
    const name = txn.merchant !== '' ? txn.merchant : txn.merchantKey
    let acc = persons.get(key)
    if (acc === undefined) {
      acc = {
        key,
        name,
        merchantKey: txn.merchantKey,
        // 平台与个人先一视同仁，最后按名字再判一次
        kind: kind === 'platform' ? 'platform' : 'person',
        rows: [],
      }
      persons.set(key, acc)
    }
    acc.rows.push(toRow(txn))
  }

  const cards: TransferCard[] = []

  const push = (card: Acc): void => {
    let outCents = 0
    let inCents = 0
    let principalCents = 0
    for (const row of card.rows) {
      if (row.principal) {
        principalCents += row.amountCents
        continue
      }
      if (row.direction === 'out') outCents += row.amountCents
      else inCents += row.amountCents
    }
    const { advice, reason } = suggest(card.kind, card.name, card.rows)
    cards.push({
      key: card.key,
      name: card.name,
      merchantKey: card.merchantKey,
      kind: card.kind,
      rows: card.rows,
      outCents,
      inCents,
      principalCents,
      advice,
      reason,
    })
  }

  if (accounts.length > 0) push({ key: '\u0000account', name: '', merchantKey: '', kind: 'account', rows: accounts })
  if (redpacket.length > 0) push({ key: '\u0000redpacket', name: '', merchantKey: '', kind: 'redpacket', rows: redpacket })
  if (collect.length > 0) push({ key: '\u0000collect', name: '', merchantKey: '', kind: 'collect', rows: collect })

  const owned: Acc[] = []
  const longtail: TransferRow[] = []
  for (const acc of persons.values()) {
    const total = totalOf(acc.rows)
    if (acc.rows.length < 2 && total < LONGTAIL_MIN_CENTS) {
      longtail.push(...acc.rows)
      continue
    }
    owned.push(acc)
  }
  owned.sort(
    (a, b) =>
      b.rows.length - a.rows.length ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  )
  for (const acc of owned) push(acc)
  if (longtail.length > 0) {
    push({ key: '\u0000longtail', name: '', merchantKey: '', kind: 'longtail', rows: longtail })
  }

  return cards
}

// ============================================================
// 口径 → 影响
// ============================================================

/** 建议的按钮状态：房东默认排除押金、家人默认按净额 */
export function defaultPlan(card: TransferCard): TransferPlan {
  const excludePrincipal = card.reason === 'landlord' && card.principalCents > 0
  if (card.advice === 'transfer' || card.advice === 'both') {
    return { flow: card.advice, net: false, excludePrincipal }
  }
  const bothWays = card.outCents > 0 && card.inCents > 0
  const net = bothWays && (card.reason === 'family' || card.reason === 'friend')
  return { flow: card.advice, net, excludePrincipal }
}

function countableRows(card: TransferCard, plan: TransferPlan): TransferRow[] {
  return plan.excludePrincipal ? card.rows.filter((row) => !row.principal) : card.rows
}

function sumsOf(rows: readonly TransferRow[]): { out: number; in: number } {
  let out = 0
  let income = 0
  for (const row of rows) {
    if (row.direction === 'out') out += row.amountCents
    else income += row.amountCents
  }
  return { out, in: income }
}

export function impactOf(card: TransferCard, plan: TransferPlan): TransferImpact {
  const rows = countableRows(card, plan)
  const { out, in: income } = sumsOf(rows)

  let expenseCents = 0
  let incomeCents = 0
  let conflict: TransferImpact['conflict'] = null
  let netCents = 0
  let netCount = 0

  if (plan.flow === 'both') {
    expenseCents = out
    incomeCents = income
  } else if (plan.flow === 'expense') {
    if (plan.net) {
      if (income > out) {
        conflict = 'net-in'
      } else {
        expenseCents = out - income
        netCents = expenseCents
        netCount = expenseCents > 0 ? rows.length : 0
      }
    } else {
      expenseCents = out
    }
  } else if (plan.flow === 'income') {
    if (plan.net) {
      if (out > income) {
        conflict = 'net-out'
      } else {
        incomeCents = income - out
        netCents = incomeCents
        netCount = incomeCents > 0 ? rows.length : 0
      }
    } else {
      incomeCents = income
    }
  }

  const total = totalOf(card.rows)
  const skipCents = total - expenseCents - incomeCents
  const flows = rowFlows(card, plan)
  let skipCount = 0
  for (const flow of flows.values()) {
    if (flow === 'transfer') skipCount += 1
  }

  return {
    expenseCents,
    incomeCents,
    skipCents,
    skipCount,
    conflict,
    netCents,
    netCount,
  }
}

/** 每笔最终写成什么流向：UI 与提交共用同一份判定 */
export function rowFlows(card: TransferCard, plan: TransferPlan): Map<string, FlowType> {
  const result = new Map<string, FlowType>()
  for (const row of card.rows) {
    if (plan.excludePrincipal && row.principal) {
      result.set(row.txnId, 'transfer')
      continue
    }
    if (plan.flow === 'both') {
      result.set(row.txnId, row.direction === 'out' ? 'expense' : 'income')
      continue
    }
    if (plan.flow === 'transfer') {
      result.set(row.txnId, 'transfer')
      continue
    }
    if (plan.net) {
      // 净额由单独一条汇总账承载，明细一律不计收支
      result.set(row.txnId, 'transfer')
      continue
    }
    if (plan.flow === 'expense') {
      result.set(row.txnId, row.direction === 'out' ? 'expense' : 'transfer')
      continue
    }
    result.set(row.txnId, row.direction === 'in' ? 'income' : 'transfer')
  }
  return result
}

/** 净额汇总账：需要时才返回，明细不承担金额 */
export function netAmountOf(card: TransferCard, plan: TransferPlan): TransferNet | null {
  if (!plan.net) return null
  const impact = impactOf(card, plan)
  if (impact.netCents <= 0 || impact.conflict !== null) return null

  const countable = countableRows(card, plan)
  const { out, in: income } = sumsOf(countable)
  let occurredAt = ''
  for (const row of countable) {
    if (row.occurredAt > occurredAt) occurredAt = row.occurredAt
  }

  return {
    flowType: plan.flow === 'expense' ? 'expense' : 'income',
    cents: impact.netCents,
    occurredAt,
    count: countable.length,
    grossOutCents: out,
    grossInCents: income,
  }
}

/** 净额汇总账要用到的批次信息，全部由调用方给，核心层不碰 IO */
export interface NetTxnSpec {
  batchId: string
  source: SourceId
  /** 卡头名字，账户卡与长尾卡由调用方给兜底名 */
  merchant: string
  note: string
  tag: string
  categoryId?: string
  subCategoryId?: string
  /** 组里最晚那一笔：汇总账沿用它的来源与账户，账单页能查回原行 */
  carrier?: { sourceRef: SourceRef; accountId?: string }
}

/**
 * 净额汇总账。
 *
 * 「收 3,196 / 支 3,479，净支出 283」不能靠删掉某一笔实现——283 不是任何一笔的
 * 金额。明细全部按往来不写库，钱单独记一条，金额才和账面一致。
 *
 * id 与指纹都带组 key 与结算日：同一组重新确认时是可替换的，不会越攒越多。
 */
export function netTxnOf(
  card: TransferCard,
  plan: TransferPlan,
  spec: NetTxnSpec,
): Txn | null {
  const net = netAmountOf(card, plan)
  if (net === null) return null

  const merchant = spec.merchant !== '' ? spec.merchant : card.name
  const merchantKey = card.merchantKey !== '' ? card.merchantKey : merchant
  const txn: Txn = {
    id: `net:${spec.batchId}:${card.key}`,
    batchId: spec.batchId,
    sourceRef:
      spec.carrier?.sourceRef ?? { source: spec.source, batchId: spec.batchId, rowNo: 0 },
    externalId: null,
    fingerprint: `net|${spec.source}|${merchantKey}|${net.occurredAt}|${net.cents}`,
    dedupKey: '',
    occurredAt: net.occurredAt,
    date: net.occurredAt.slice(0, 10),
    amountCents: net.cents,
    direction: net.flowType === 'expense' ? 'out' : 'in',
    flowType: net.flowType,
    merchant,
    merchantKey,
    tags: [spec.tag],
    note: spec.note,
  }
  if (spec.carrier?.accountId !== undefined) txn.accountId = spec.carrier.accountId
  if (spec.categoryId !== undefined) txn.categoryId = spec.categoryId
  if (spec.subCategoryId !== undefined) txn.subCategoryId = spec.subCategoryId
  return txn
}
