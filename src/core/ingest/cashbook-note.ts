/**
 * 支付宝记账本的「备注」→「交易对方」。
 *
 * 交易明细把商户单独放在「交易对方」列；记账本只有一列「备注」，商户名、
 * 商品标题、订单说明、转账对象都混在里面。导入时按备注的固定写法把商户
 * 还原出来，让商户词典、商户聚合与分类和交易明细走同一套口径。
 *
 * 只认平台自己写明的线索：平台前缀、转账对象、收款人、外卖 / 电影票后缀、
 * 药房与店铺名。**纯商品标题没有商户信息，一律返回空串**——把标题当商户
 * 会让「未识别商户」变成几十个假商户，词典也会按标题把分类带错。
 */

/** 平台前缀：备注以这些词开头时，平台就是交易对方 */
const PLATFORM_PREFIXES: readonly { readonly pattern: RegExp; readonly merchant: string }[] = [
  // 先长后短：`支付宝转入到余利宝` 不能被别的规则抢走
  { pattern: /^支付宝转入到余利宝/, merchant: '余利宝' },
  { pattern: /^支付宝小荷包/, merchant: '支付宝小荷包' },
  { pattern: /^余额宝/, merchant: '余额宝' },
  { pattern: /^余利宝/, merchant: '余利宝' },
  { pattern: /^花呗(?:自动|主动)还款/, merchant: '花呗' },
  { pattern: /^借呗/, merchant: '借呗' },
  { pattern: /^拼多多/, merchant: '拼多多' },
  { pattern: /^淘宝/, merchant: '淘宝' },
  { pattern: /^闲鱼/, merchant: '闲鱼' },
  { pattern: /^天猫/, merchant: '天猫' },
  { pattern: /^小黑盒/, merchant: '小黑盒' },
  { pattern: /^喜马拉雅/, merchant: '喜马拉雅' },
  { pattern: /^1688/, merchant: '1688' },
  // 买贵必赔的赔付方是浙江天猫技术有限公司
  { pattern: /^买贵必赔/, merchant: '天猫' },
  { pattern: /^转出到网商银行/, merchant: '网商银行' },
  { pattern: /^高德顺风车/, merchant: '高德顺风车' },
  { pattern: /^百度顺风车/, merchant: '百度顺风车' },
  // 词典里是「淘宝88VIP」，带上淘宝才能在词典里命中会员订阅
  { pattern: /^88VIP/i, merchant: '淘宝88VIP' },
  { pattern: /^分账-/, merchant: '支付宝' },
  { pattern: /^steam/i, merchant: 'Steam' },
]

/** 末尾括号是账号别名：`冰玉(侯冰玉)` 去掉别名后仍是一个人 */
function withoutAlias(text: string): string {
  return text.replace(/[（(][^）)]*[）)]$/, '').trim()
}

/**
 * 记账本备注 → 交易对方。认不出返回空串，调用方原样带下去，
 * 由 `cleanMerchant` 统一处理空值。
 */
export function cashbookCounterparty(note: string): string {
  let text = note.trim()
  if (text === '') return ''

  // 退款说明里带的是原商品或平台：先剥掉「退款-」再按同一套线索认。
  // 商品标题仍然认不出，宁可留空也不硬猜原商户。
  const isRefund = text.startsWith('退款-')
  if (isRefund) text = text.slice(3).trim()
  if (text === '') return ''

  // 个人转账：`转账-亲妈(**茹)`，别名不进商户名，同一个人才能归到一组
  if (!isRefund && text.startsWith('转账-')) return withoutAlias(text.slice(3))

  // 收款码：付款是「给某人 / 某店」，收款是渠道名（不同付款人不并成一个假商户）
  const scan = /^扫(?:收钱码|经营码)付款-给(.+)$/.exec(text)
  if (scan !== null) return (scan[1] ?? '').trim()
  if (text.startsWith('收钱码收款')) return '收钱码收款'

  // 美团：`美团-店铺-美团App-单号`，退款只在中间多一段「退款-」
  if (text.startsWith('美团-')) {
    let rest = text.slice(3)
    if (rest.startsWith('退款-')) rest = rest.slice(3)
    const end = rest.indexOf('-美团App')
    if (end > 0) return rest.slice(0, end).trim()
    return '美团'
  }

  // 外卖订单：整段就是店铺名，分店括号要保留
  const takeout = /^(.+?)外卖订单$/.exec(text)
  if (takeout !== null && takeout[1] !== undefined) return takeout[1].trim()

  // 电影票：`《片名》影院名电影票`。这里的「店」是影院名的一部分，
  // 不能被下面的店铺规则当成 `xx店`
  const movie = /^《[^》]*》(.+?)电影票$/.exec(text)
  if (movie !== null && movie[1] !== undefined) return movie[1].trim()

  for (const item of PLATFORM_PREFIXES) {
    if (item.pattern.test(text)) return item.merchant
  }

  // 话费：`为176****4080交费20.00元` / `为15675804339话费充值` / `手机充值`
  if (/^为.+?(?:话费充值|交费.+元)$/.test(text) || text === '手机充值') return '话费充值'

  if (text === '电费') return '电费'
  if (text.startsWith('公交-')) return '公交'

  // 电子卡充值 - 【银川云公交卡】
  const card = /^电子卡充值\s*-\s*【(.+)】$/.exec(text)
  if (card !== null && card[1] !== undefined) return card[1].trim()

  // 保险：`2025.2月保费缴清-无忧保...` / `退款-保险承保-...`
  if (text.includes('保费缴清')) return '保险'
  if (isRefund && text.startsWith('保险承保')) return '保险'

  // 店铺名：药房 / `品牌(分店)` / 超市便利店。只认短名；
  // 商品标题（含「旗舰店」「熟食」这类词）不在此列
  if (!isRefund) {
    if (/^[^，。！？]{2,20}(?:大药房|药房|药店)$/.test(text)) return text
    if (/^[^()（）]{2,14}[（(][^）)]{1,12}店[）)]$/.test(text)) return text
    if (/^[^，。！？]{2,20}(?:超市|便利店|小卖部)$/.test(text)) return text
  }

  return ''
}
