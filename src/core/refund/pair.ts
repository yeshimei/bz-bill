/**
 * 退款配对（纯函数）。
 *
 * 退款在账本里是独立一条（flowType='refund'），但用户真正想知道的是
 * 「这笔退款冲的是哪次消费」。统计上退款已经冲减了总支出，这里补的是
 * 归属关系：详情页能显示「冲销的原账」，分析页的「退款找不到原消费」
 * 才不会误报。
 *
 * 三条通道，优先级从高到低：
 * - **订单号强匹配（order）**：主交易单号，或同源的平台次单号（支付宝
 *   「商家订单号」、微信「商户单号」）指向同一单，直接认账；单号是平台
 *   给的唯一键，比商户名可靠，时间窗也放宽。
 * - **状态金额匹配（status）**：微信部分退款会把退了多少写在原单状态里
 *   （`已退款(¥24.88)`），金额对得上就是那一笔，比「金额最接近」可靠。
 * - **商户弱匹配（fuzzy）**：没有单号才退到「同商户 + 金额 + 时间相近」，
 *   商户名互相包含、或退款行的商户名写在支出行的商品里，都算同一家；
 *   退款日期不早于消费日期，且不超过 30 天。
 *
 * 单号口径有两处平台差异，不能一刀切：
 * - 支付宝退款回执沿用原单号，只在末尾追加 `_xxx_xxx`，要按前缀认；
 * - 微信退款行有自己的「交易单号」（5030…），与支出行（4200…）天然不同，
 *   所以「有单号就必须单号一致」只对「账本里真能查到相关单号」的退款生效；
 *   微信退款行的「商户单号」常是「28」这类短垃圾值，要过滤掉。
 *
 * 额度约束三条通道共用：退款金额不超过消费金额（支持部分退款，一笔支出
 * 可被多次退）；账本里已经挂好 `refundOf` 的退款同样占额度，全表重跑也
 * 不会超额冲销。
 *
 * 手工录入的退款**不参与自动配对**：用户是一笔一笔敲进去的，挂哪笔由他
 * 自己在弹窗里选，自动规则不替他决定。
 */

import type { Entry } from '../model/types'
import { fitsRefundQuota } from './attach'

/**
 * 配对通道：order = 单号一致，status = 状态金额一致，fuzzy = 商户 / 金额 / 时间推断，
 * orphan = refundOf 指向的支出已经不存在（不是可写库的配对，只用于待挂载判定）。
 */
export type RefundChannel = 'order' | 'status' | 'fuzzy' | 'orphan'

export interface RefundPair {
  refundId: string
  expenseId: string
  amountCents: number
  /** 1 表示金额完全相等，越小越不像 */
  score: number
  via: RefundChannel
  /**
   * `via === 'orphan'` 时为 true：`refundOf` 指向的支出已被删除。
   *
   * 这不是一条能写库的配对（applyRefundPairs 会跳过），只是把「父行没了」
   * 这件事带给下游：账单页据此把退款并入「待挂载」，否则它既不给挂接入口
   * （refundOf 非空被当成手动挂接），又被列表过滤掉，等于不可见。
   */
  orphan?: boolean
}

export interface RefundPairOptions {
  /** 退款最多往回找多少天，默认 30（只作用于 fuzzy 通道） */
  windowDays?: number
  /**
   * 已挂 `refundOf` 的退款是否跳过自动配对。默认 `true`：写库路径不重提已挂的退款；
   * 账单页反推「自动 / 手动」时传 `false`，让规则对已挂退款再算一遍。
   */
  skipLinked?: boolean
}

const DEFAULT_WINDOW_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 商户名是否算同一家。
 *
 * 真实账单里退款行的交易对方常比支出行多一截：拼多多支出是「拼多多」，
 * 退款是「拼多多平台商户」；归一化后仍是两个键，精确相等会永远配不上。
 * 短名至少两个字才做包含判断，避免「店」「城」这类单字把无关商户连起来。
 */
export function merchantsMatch(a: string, b: string): boolean {
  if (a === b) return true
  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a
  return shorter.length >= 2 && longer.includes(shorter)
}

/**
 * 退款行与支出行是否同一家。
 *
 * 除了商户名互相包含，还认「退款行的商户名原样写在支出行的商品描述里」：
 * 真实微信账单里高德打车的支出行商品写着「高德顺风车订单」，退款行的
 * 交易对方是「高德顺风车」——两个商户名不构成包含关系，只有描述能对上；
 * 对不上就会父行被删、退款成孤儿。
 */
export function merchantMatchesExpense(
  refundMerchant: string,
  expense: { merchantKey: string; description?: string },
): boolean {
  if (refundMerchant === '') return false
  if (merchantsMatch(refundMerchant, expense.merchantKey)) return true
  return refundMerchant.length >= 2 && (expense.description ?? '').includes(refundMerchant)
}

function dateMs(date: string): number | null {
  const ms = Date.parse(`${date}T00:00:00Z`)
  return Number.isNaN(ms) ? null : ms
}

/**
 * 订单号的两个写法：原样，以及第一个 `_` 之前的部分。
 *
 * 支付宝退款回执的单号是「原单号_商家单号尾段_流水号」，支出行只有前半截；
 * 逐字比较永远配不上，只能截前缀。
 */
export function orderVariants(id: string): string[] {
  if (id === '') return []
  const cut = id.indexOf('_')
  return cut > 0 ? [id, id.slice(0, cut)] : [id]
}

/**
 * 两个单号是否指向同一笔。
 *
 * 相等，或短的那个正好是长的整段前缀（后面紧跟 `_`）。只在同来源内比较，
 * 跨平台单号不通用。
 */
export function orderIdsMatch(a: string, b: string): boolean {
  if (a === '' || b === '') return false
  if (a === b) return true
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  return long.startsWith(`${short}_`)
}

/** 未映射列里的平台次单号：支付宝「商家订单号」、微信「商户单号」 */
const SECONDARY_ORDER_FIELDS: Partial<Record<Entry['sourceRef']['source'], string>> = {
  alipay: '商家订单号',
  wechat: '商户单号',
}

/** 次单号至少 6 位：微信退款行的「商户单号」常见「28」这类占位垃圾值 */
const MIN_SECONDARY_ORDER_ID_LENGTH = 6

function secondaryOrderIdOf(entry: Entry): string {
  const field = SECONDARY_ORDER_FIELDS[entry.sourceRef.source]
  if (field === undefined) return ''
  const text = (entry.extraFields?.[field] ?? '').trim()
  if (text.length < MIN_SECONDARY_ORDER_ID_LENGTH) return ''
  if (/^[/\\\-—_\s]+$/.test(text)) return ''
  return text
}

/** 状态里写的退款金额（分）：微信「已退款(¥24.88)」「已退款¥2.00」两种写法都认 */
export function refundedAmountOfStatus(status: string): number | null {
  const match = /已退款\s*[（(]?\s*¥\s*([\d,]+(?:\.\d{1,2})?)/.exec(status)
  if (match === null) return null
  const yuan = Number(match[1]?.replace(/,/g, ''))
  if (!Number.isFinite(yuan) || yuan <= 0) return null
  return Math.round(yuan * 100)
}

export function pairRefunds(entries: Entry[], opts: RefundPairOptions = {}): RefundPair[] {
  const windowDays = opts.windowDays ?? DEFAULT_WINDOW_DAYS
  const windowMs = windowDays * DAY_MS
  const skipLinked = opts.skipLinked ?? true

  const expensesByMerchant = new Map<string, Entry[]>()
  const expensesByOrder = new Map<string, Entry[]>()
  const expensesBySecondary = new Map<string, Entry[]>()
  const expenses: Entry[] = []
  const expenseById = new Map<string, Entry>()
  for (const entry of entries) {
    if (entry.flowType !== 'expense') continue
    expenses.push(entry)
    expenseById.set(entry.id, entry)
    const merchantList = expensesByMerchant.get(entry.merchantKey)
    if (merchantList) merchantList.push(entry)
    else expensesByMerchant.set(entry.merchantKey, [entry])

    const orderId = entry.externalId ?? ''
    for (const variant of orderVariants(orderId)) {
      const key = `${entry.sourceRef.source}:${variant}`
      const orderList = expensesByOrder.get(key)
      if (orderList) orderList.push(entry)
      else expensesByOrder.set(key, [entry])
    }

    const secondaryId = secondaryOrderIdOf(entry)
    if (secondaryId !== '') {
      const key = `${entry.sourceRef.source}:${secondaryId}`
      const secondaryList = expensesBySecondary.get(key)
      if (secondaryList) secondaryList.push(entry)
      else expensesBySecondary.set(key, [entry])
    }
  }

  const pairs: RefundPair[] = []
  /** 每笔支出已经配掉的金额：一笔支出可以被多笔部分退款各配一次，但总和不能超过原额 */
  const matchedByExpense = new Map<string, number>()
  // 账本里已经挂好的退款同样占额度。main.ts 每次入库后都会对全表重跑，
  // 不把已有 refundOf 算进来，新退款就会挂到已经退满的支出上（P1-7）。
  for (const refund of entries) {
    if (refund.flowType !== 'refund') continue
    const expenseId = refund.refundOf ?? ''
    if (expenseId === '' || !expenseById.has(expenseId)) continue
    matchedByExpense.set(expenseId, (matchedByExpense.get(expenseId) ?? 0) + refund.amountCents)
  }

  const pairedRefundIds = new Set<string>()

  // 父行已被删除（或指向的不是支出）：报一条 orphan 记录供 UI 并入待挂载。
  // 这类退款不能按商户 / 金额重新猜一笔支出挂上去——那不是它冲的账。
  for (const entry of entries) {
    if (entry.flowType !== 'refund') continue
    const target = entry.refundOf ?? ''
    if (target === '' || expenseById.has(target)) continue
    pairs.push({
      refundId: entry.id,
      expenseId: target,
      amountCents: entry.amountCents,
      score: 0,
      via: 'orphan',
      orphan: true,
    })
  }

  /** 给一笔退款找原支出并落位；`exactOnly` 时只收整额（或单号认定） */
  const attach = (refund: Entry, exactOnly: boolean): void => {
    if (refund.flowType !== 'refund') return
    if (pairedRefundIds.has(refund.id)) return
    if (skipLinked && refund.refundOf !== undefined && refund.refundOf !== '') return
    // 孤儿退款不参与自动配对：父行已删，按商户 / 金额猜出来的「原账」是错的
    if (refund.refundOf !== undefined && refund.refundOf !== '' && !expenseById.has(refund.refundOf)) {
      return
    }
    // 手工录入不自动挂：交给用户在弹窗里手动选原账单
    if (refund.sourceRef.source === 'manual') return

    const refundMs = dateMs(refund.date)
    if (refundMs === null) return

    // 评估这笔退款自己挂回的支出时，额度要扣掉它自己已占的那一份：
    // 不然反推「自动 / 手动」时，已挂退款永远先被自己占的额度挡在门外。
    const usedOn = (expense: Entry): number =>
      Math.max(0, (matchedByExpense.get(expense.id) ?? 0) - (refund.refundOf === expense.id ? refund.amountCents : 0))

    let best: { expense: Entry; diff: number; days: number; via: RefundChannel } | null = null

    const considerOrderExpense = (expense: Entry): void => {
      const expenseMs = dateMs(expense.date)
      if (expenseMs === null || expenseMs > refundMs) return
      const already = usedOn(expense)
      if (!fitsRefundQuota(expense, already, refund.amountCents)) return

      const diff = expense.amountCents - already - refund.amountCents
      const days = Math.max(0, (refundMs - expenseMs) / DAY_MS)
      if (best === null || diff < best.diff || (diff === best.diff && days < best.days)) {
        best = { expense, diff, days, via: 'order' }
      }
    }

    // ── 通道一：订单号指向同一单 ─────────────────────────────────────
    const orderId = refund.externalId ?? ''
    const orderCandidates = new Set<Entry>()
    for (const variant of orderVariants(orderId)) {
      const list = expensesByOrder.get(`${refund.sourceRef.source}:${variant}`)
      if (list === undefined) continue
      for (const expense of list) orderCandidates.add(expense)
    }
    for (const expense of orderCandidates) {
      if (!orderIdsMatch(expense.externalId ?? '', orderId)) continue
      considerOrderExpense(expense)
    }

    // 平台次单号（支付宝商家订单号 / 微信商户单号）：主交易单号对不上时的强键
    const secondaryId = secondaryOrderIdOf(refund)
    if (secondaryId !== '') {
      const list = expensesBySecondary.get(`${refund.sourceRef.source}:${secondaryId}`) ?? []
      for (const expense of list) considerOrderExpense(expense)
    }

    /**
     * 「有单号就必须单号一致」只对「退款行沿用原单号」的平台生效（支付宝）。
     *
     * 支付宝回执沿用原单号，或次单号能对上某笔支出，就说明确实有那笔账，
     * 配不上是额度或时间的问题，不能再按商户猜；微信的退款行自带自己的
     * 交易单号（5030…），与支出行（4200…）天生不同，按严格的单号口径
     * 会一笔都配不上。
     */
    const hasRelatedOrder =
      (orderId !== '' &&
        orderVariants(orderId).some((variant) =>
          expensesByOrder.has(`${refund.sourceRef.source}:${variant}`),
        )) ||
      (secondaryId !== '' &&
        expensesBySecondary.has(`${refund.sourceRef.source}:${secondaryId}`))
    const perRowOrderIds = refund.sourceRef.source === 'wechat'
    const canFallback = !hasRelatedOrder && (orderId === '' || perRowOrderIds)

    // ── 通道二：状态里写明的退款金额 ─────────────────────────────────
    if (best === null && canFallback) {
      for (const expense of expenses) {
        const statusAmount = refundedAmountOfStatus(expense.sourceStatus ?? '')
        if (statusAmount === null || statusAmount !== refund.amountCents) continue
        if (!merchantMatchesExpense(refund.merchantKey, expense)) continue
        const expenseMs = dateMs(expense.date)
        if (expenseMs === null) continue
        const elapsed = refundMs - expenseMs
        if (elapsed < 0 || elapsed > windowMs) continue
        if (!fitsRefundQuota(expense, usedOn(expense), refund.amountCents)) continue

        // 状态里点名的就是这笔退款，金额口径已经对上；同日多笔时取最近的一笔
        const days = elapsed / DAY_MS
        const diff = expense.amountCents - usedOn(expense) - refund.amountCents
        if (best === null || days < best.days) {
          best = { expense, diff, days, via: 'status' }
        }
      }
    }

    // ── 通道三：商户 + 金额 + 时间弱配 ───────────────────────────────
    if (best === null && canFallback) {
      // 精确同名的先收，再把商户名互相包含、或写在支出描述里的补进来：
      // 拼多多平台商户 9 月的旧支出会占住精确桶，不补扫就永远配不到
      // 10-25 那笔「拼多多」
      const exact = expensesByMerchant.get(refund.merchantKey) ?? []
      const exactSet = new Set(exact)
      const candidates = exact.concat(
        expenses.filter(
          (expense) =>
            !exactSet.has(expense) && merchantMatchesExpense(refund.merchantKey, expense),
        ),
      )

      for (const expense of candidates) {
        const expenseMs = dateMs(expense.date)
        if (expenseMs === null) continue

        // 状态里点名了退款额的支出，只留给那个金额的退款：微信 18.61 的订单
        // 写着「已退款(¥3.00)」，不能让 12-06 那笔 16.63 按「金额最接近」抢走
        const declared = refundedAmountOfStatus(expense.sourceStatus ?? '')
        if (declared !== null && declared !== refund.amountCents) continue

        const elapsed = refundMs - expenseMs
        if (elapsed < 0 || elapsed > windowMs) continue
        const already = usedOn(expense)
        if (!fitsRefundQuota(expense, already, refund.amountCents)) continue

        const diff = expense.amountCents - already - refund.amountCents
        const days = elapsed / DAY_MS
        if (
          best === null ||
          diff < best.diff ||
          (diff === best.diff && days < best.days)
        ) {
          best = { expense, diff, days, via: 'fuzzy' }
        }
      }
    }

    if (best === null) return
    // 第一轮只认整额（或单号认定）；差额的留到第二轮，等整额的先落位
    if (exactOnly && best.via !== 'order' && best.diff !== 0) return

    const used = matchedByExpense.get(best.expense.id) ?? 0
    matchedByExpense.set(best.expense.id, used + refund.amountCents)
    pairedRefundIds.add(refund.id)
    pairs.push({
      refundId: refund.id,
      expenseId: best.expense.id,
      amountCents: refund.amountCents,
      score: best.expense.amountCents === 0 ? 0 : refund.amountCents / best.expense.amountCents,
      via: best.via,
    })
  }

  /**
   * 两轮走：第一轮只收「剩余额度正好等于退款额」和单号认定的，第二轮再收差额的。
   *
   * 全按文件顺序一轮走时，排在前面的小额退款会先占掉整额父单的额度：
   * 22.70 的父单被 21.65 的退款占掉，整额的 22.70 退款只能往下挤到 26.66、
   * 26.66 再挤到 33.00，三笔支出的「已退」徽章全错位。整额相等的没有歧义，
   * 必须先落位。
   */
  for (const exactOnly of [true, false]) {
    for (const refund of entries) attach(refund, exactOnly)
  }

  return pairs
}
