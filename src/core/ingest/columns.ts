/**
 * 表头识别：把任意 App 导出的列名映射到统一字段名。
 *
 * 电商/银行导出的列名比支付宝/微信更随意：「交易时间」也可能叫「订单时间」，
 * 「交易对方」也可能叫「商户名称」或「对方户名」。这里用别名表 + 两步匹配：
 *
 * 1. 精确匹配（忽略全角/半角、空白、BOM）
 * 2. 包含匹配，取最长的别名——保证「收入金额」不会被「收入」抢走，
 *    也保证「金额(元)」不会因为先匹配到「金额」而错位
 *
 * 输出统一字段名与 `to-txn.ts` 里通用来源的 FIELD_MAPS 一致。
 *
 * 英文导出（Chase / Amex / YNAB / PayPal / Monzo …）的列名走同一张别名表；
 * 方向不靠列名猜，靠 `direction-words.ts` 的词表与 `amount-shape.ts` 的形态。
 */

import type { RawRecord } from '../model/types'

/** 列名规范化：只用于比较，不用于输出。大小写一并折叠：全大写导出
 *  （`TRANSACTION ID` / `AMOUNT`）与混合大小写别名是同一列，比较前统一小写 */
export function canonHeader(raw: string): string {
  return raw
    .replace(/\uFEFF/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/／/g, '/')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

/** 统一字段名 → 该字段可能出现的列名（按优先级） */
export type AliasMap = Record<string, readonly string[]>

/**
 * 只允许整串精确命中的别名。
 *
 * `Details` / `Type` 是通用英文列名，包含匹配会把 `Extended Details`
 * 当成收支列，整份账单因此被判成「不计收支」；`State` 会被
 * `Appears On Your Statement As` 命中（`Statement` 开头就是 `State`）。
 * 它们的词义太泛，只认表头原文与别名完全相等。
 */
const EXACT_ONLY_ALIASES: ReadonlySet<string> = new Set(
  ['Details', 'Type', 'State'].map((alias) => canonHeader(alias)),
)

export interface HeaderMatch {
  /** 表头在 rows 里的下标 */
  headerIndex: number
  /** 统一字段名 → 列下标 */
  columns: Map<string, number>
  /** 表头原文（保留给 fields 的键，便于回查） */
  headers: string[]
}

/** 在前若干行里找表头：必须同时命中全部 `required` 字段 */
export function findHeader(
  rows: string[][],
  aliases: AliasMap,
  required: readonly string[],
  maxScan = 40,
  overrides?: Record<string, string>,
): HeaderMatch | null {
  const limit = Math.min(rows.length, maxScan)
  for (let index = 0; index < limit; index += 1) {
    const header = rows[index]
    if (header === undefined) continue
    // 表头行至少要有一列像样子的文字，纯数字行直接跳过
    if (header.every((cell) => cell.trim() === '')) continue

    const columns = matchColumns(header, aliases)
    applyColumnOverrides(header, columns, overrides)
    if (required.every((key) => columns.has(key))) {
      return { headerIndex: index, columns, headers: header.map((cell) => cell.trim()) }
    }
  }
  return null
}

/**
 * 用户手选的列覆盖。
 *
 * 通用解析器靠别名表猜列，猜不中时整批会失败。预览弹窗让用户直接指定
 * 「哪一列是金额」，这里把选择合并进别名匹配结果——空值表示「没有这一列」。
 * 只覆盖用户点过的字段，其余仍走别名表。
 */
export function applyColumnOverrides(
  header: string[],
  columns: Map<string, number>,
  overrides?: Record<string, string>,
): void {
  if (overrides === undefined) return
  const canon = header.map(canonHeader)

  for (const [target, name] of Object.entries(overrides)) {
    if (name === undefined || name.trim() === '') {
      columns.delete(target)
      continue
    }
    const index = canon.indexOf(canonHeader(name))
    if (index >= 0) columns.set(target, index)
  }
}

/**
 * 按别名表匹配一行的列。
 *
 * 一个目标字段只取一列：精确命中优先；否则在包含命中里取别名最长者
 * （别名越长越具体）。同一列可以被两个字段命中——例如银行流的「摘要」
 * 既是「商品」也是「备注」，宁可都存。
 */
export function matchColumns(header: string[], aliases: AliasMap): Map<string, number> {
  const canon = header.map(canonHeader)
  const columns = new Map<string, number>()

  for (const target of Object.keys(aliases)) {
    const list = aliases[target] ?? []

    let exact = -1
    for (const alias of list) {
      const index = canon.indexOf(canonHeader(alias))
      if (index >= 0) {
        exact = index
        break
      }
    }
    if (exact >= 0) {
      columns.set(target, exact)
      continue
    }

    let best = -1
    let bestLength = 0
    for (let index = 0; index < canon.length; index += 1) {
      const cell = canon[index] ?? ''
      if (cell === '') continue
      for (const alias of list) {
        const needle = canonHeader(alias)
        if (needle === '' || needle.length <= bestLength) continue
        if (EXACT_ONLY_ALIASES.has(needle)) continue
        if (cell.includes(needle)) {
          best = index
          bestLength = needle.length
        }
      }
    }
    if (best >= 0) columns.set(target, best)
  }

  return columns
}

/** 按列下标取值，越界返回空串 */
export function cellAt(cells: string[], index: number | undefined): string {
  if (index === undefined) return ''
  return (cells[index] ?? '').trim()
}

/**
 * 单号列唯一性体检：整列常量（卡号 / 账户号）或重复率过高的列不是交易单号。
 *
 * 别名表仍可能把 `Reference` / 账户号这类属性列认成交易号；整份账单共用
 * 一个值时，同 dedupKey 会让除第一条外的行被 L1 判「重复导入」丢掉。这种
 * 列整批撤掉，单号留空交给 L2 指纹兜底。
 *
 * 样本少于 3 行不按重复率判：两笔共用单号的真实退款配对不该被误伤。
 */
export function nonUniqueIdColumn(values: readonly string[]): boolean {
  const nonEmpty = values.map((value) => value.trim()).filter((value) => value !== '')
  if (nonEmpty.length === 0) return false
  const distinct = new Set(nonEmpty)
  if (distinct.size === 1) return true
  if (nonEmpty.length < 3) return false
  const counts = new Map<string, number>()
  for (const value of nonEmpty) counts.set(value, (counts.get(value) ?? 0) + 1)
  const max = Math.max(...counts.values())
  return max / nonEmpty.length >= 0.5
}

/** 体检不过的单号列从记录里撤掉；字段名是通用来源的统一字段「交易号」 */
export function stripNonUniqueId(records: RawRecord[]): void {
  const values = records.map((record) => record.fields['交易号'] ?? '')
  if (!nonUniqueIdColumn(values)) return
  for (const record of records) delete record.fields['交易号']
}

// ============================================================
// 通用电商/App 账单别名
// ============================================================

/**
 * 美团 / 京东 / 淘宝 / 拼多多 / 抖音 / YNAB / PayPal / Monzo 等导出的通用列名。
 *
 * 目标字段名与 `to-txn.ts` 的 `CANONICAL_FIELDS` 一致。
 */
export const APP_ALIASES: AliasMap = {
  交易时间: [
    '交易时间',
    '交易日期',
    '付款时间',
    '支付时间',
    '下单时间',
    '创建时间',
    '成交时间',
    '入账时间',
    '发生时间',
    '记账日期',
    '日期',
    '时间',
    // 英文导出：交易日优先于入账日（对账看交易日）
    'Transaction Date',
    'Started Date',
    'Completed Date',
    'Posting Date',
    'Posted Date',
    'Post Date',
    'Booking Date',
    'Value Date',
    'Date',
  ],
  '金额(元)': [
    '金额(元)',
    '金额',
    '实付金额',
    '实付款',
    '支付金额',
    '应付金额',
    '订单金额',
    '交易金额',
    '发生额',
    '总金额',
    // 英文导出：Gross 是交易额，Net 扣完手续费，优先 Gross
    'Amount',
    'Transaction Amount',
    'Gross',
    'Net',
  ],
  '收/支': [
    '收/支',
    '收支',
    '收支类型',
    '收支方向',
    '交易方向',
    '资金方向',
    '方向',
    '借贷标志',
    '借贷',
    // 英文导出：Chase 支票的 Details 直接写 DEBIT/CREDIT；
    // 卡组织的 Type 写 Sale/Payment/Return，由中英词表归一
    'Details',
    'Debit/Credit',
    'Direction',
    'Type',
  ],
  交易对方: [
    '交易对方',
    '对方户名',
    '对方名称',
    '商户名称',
    '商户',
    '商家',
    '店铺名称',
    '店铺',
    '收款方',
    '付款方',
    '交易对象',
    '对方',
    // 英文导出
    'Description',
    'Payee',
    'Merchant',
    'Counterparty',
    'Name',
  ],
  商品: [
    '商品名称',
    '商品说明',
    '商品',
    '摘要',
    '交易摘要',
    '用途',
    '订单描述',
    '订单标题',
    '标题',
    'Item',
    'Item Title',
    'Product',
  ],
  交易状态: ['交易状态', '当前状态', '订单状态', '状态', 'Status', 'State', 'Cleared'],
  交易号: [
    '交易号',
    '交易单号',
    '订单号',
    '商户单号',
    '交易流水号',
    '流水号',
    '交易ID',
    // 英文导出
    'Transaction ID',
    'Transaction Id',
    'FITID',
    'Reference Number',
    'Reference',
    'Check or Slip #',
    'Check Number',
  ],
  备注: [
    '备注',
    '附言',
    '说明',
    'Memo',
    'Notes',
    'Note',
    'Original Description',
    'Original Statement',
    'Payment Reference',
    'Tag',
    'Tags',
  ],
  支付方式: [
    '支付方式',
    '付款方式',
    '收/付款方式',
    '支付渠道',
    'Account',
    'Account Name',
    'Account #',
    'Card No.',
    'Payment Method',
  ],
  交易类型: ['交易类型', '业务类型', '类型', '交易场景', 'Transaction Type'],
  // 原币：与本位币不同时 to-txn 会标出来，汇总不再按 1:1 计入（design §27）
  币种: ['币种', 'Currency', 'Currency Code', '货币'],
}

/**
 * 银行流水别名。比电商多两列（收入 / 支出分开记），少一列「收/支」。
 *
 * 交易日期与交易时间必须分开匹配：工行/建行把日、时拆成两列，
 * 只取日期会让同一天的多笔账全部挤在 00:00，指纹大面积碰撞。
 */
export const BANK_ALIASES: AliasMap = {
  交易日期: [
    '交易日期',
    '记账日期',
    '入账日期',
    '交易日',
    '日期',
    '交易时间',
    // 英文导出
    'Transaction Date',
    'Posting Date',
    'Posted Date',
    'Post Date',
    'Booking Date',
    'Value Date',
    'Date',
  ],
  时刻: ['交易时间', '交易时刻', '时间', 'Time'],
  收入: [
    '收入金额',
    '收入',
    '贷方发生额',
    '贷方金额',
    '贷方',
    '存入',
    '转入',
    // 英文导出（Citi / Capital One / Xero / YNAB）
    'Credit',
    'Credit Amount',
    'Deposit',
    'Money In',
    'Paid In',
    'Inflow',
  ],
  支出: [
    '支出金额',
    '支出',
    '借方发生额',
    '借方金额',
    '借方',
    '支取',
    '转出',
    // 英文导出
    'Debit',
    'Debit Amount',
    'Withdrawal',
    'Money Out',
    'Paid Out',
    'Outflow',
  ],
  '金额(元)': ['发生额', '交易金额', '金额', 'Amount', 'Transaction Amount'],
  // 不能收「收/支」：那是电商账单的列，银行用它当形态判据会把普通 csv 抢走
  借贷标志: ['借贷标志', '收支标志', '借贷', 'Debit/Credit', 'Dr/Cr'],
  交易对方: [
    '对方户名',
    '对方名称',
    '交易对方',
    '对方账号',
    '收款方',
    '付款方',
    '商户名称',
    '商户',
    // 英文导出
    'Description',
    'Payee',
    'Merchant',
    'Counterparty',
    'Name',
  ],
  商品: ['交易摘要', '摘要', '用途', '交易用途', 'Memo', 'Reference'],
  交易号: [
    '交易流水号',
    '流水号',
    '交易号',
    '凭证号',
    '业务流水号',
    // 英文导出
    'Transaction ID',
    'Reference Number',
    'Reference',
    'Check Number',
    'Check or Slip #',
    'FITID',
  ],
  备注: ['备注', '附言', '说明', 'Notes', 'Note'],
  交易状态: ['交易状态', '状态', 'Status', 'State', 'Cleared'],
  // 原币：与本位币不同时 to-txn 会标出来，汇总不再按 1:1 计入（design §27）
  币种: ['币种', 'Currency', 'Currency Code', '货币'],
}

/**
 * 银行流水嗅探需要的最强特征列：只有银行导出才会同时出现「余额」和
 * 收入/支出分列。电商账单不会有余额列。
 */
export const BANK_BALANCE_ALIASES: readonly string[] = [
  '余额',
  '账户余额',
  '可用余额',
  'Balance',
  'Running Bal.',
  'Running Balance',
  'Available Balance',
]
