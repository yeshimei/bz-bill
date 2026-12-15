#!/usr/bin/env node
/* ============================================================
 * gen-icons.mjs —— 把内置品牌图标烘焙进数据包（离线可用）
 *
 *   node scripts/gen-icons.mjs
 *
 * 来源与许可（2026-12-15）：
 *   · 矢量图形优先取自 Simple Icons（CC0 1.0）；其余来自 Iconify
 *     快照的 Font Awesome Brands / logos / Arcticons（CC BY-SA 4.0）/
 *     thesvg-color / ep / ri 等集合。
 *   · Simple Icons 为 CC0；Arcticons 为 CC BY-SA 4.0；品牌图形商标归各
 *     公司所有，仅用于识别商户。
 *   · 部分国内品牌官方 favicon 经统一规格重采样（48×48 透明底）后内嵌为
 *     data URL；不把低分辨率 favicon 直接放大。
 *   · 本脚本只在发版前的开发环境跑一次，产物 src/ui/data/icons.json
 *     随源码提交；运行时不联网、不拉取任何在线图标。
 *
 * 数据包格式：
 *   { icons: { key: { color, aliases, svg?, viewBox?, img? } } }
 *   svg 为 SVG 内层标记；viewBox 与 svg 配套；img 为 PNG 的 data URL。
 *   二者至少其一；都没有的条目运行时回落首字色块。
 * ============================================================ */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

// 开发环境离线图标集合（@iconify/json 快照）；不进运行时依赖。
const iconifyDir = process.env.ICONIFY_JSON_DIR
  ?? join(root, '.scratch', 'tool', 'node_modules', '@iconify', 'json', 'json')
const favAssetDir = join(root, '.scratch', 'fav-assets')

/** 集合 → 默认 viewBox；thesvg-color/thesvg 用条目自带 width/height */
const SET_VIEWBOX = {
  'simple-icons': '0 0 24 24',
  'fa-brands': '0 0 24 24',
  logos: '0 0 24 24',
  arcticons: '0 0 48 48',
  'thesvg-color': null,
  thesvg: null,
  selfhst: '0 0 24 24',
  bi: '0 0 24 24',
  bxl: '0 0 24 24',
  cbi: '0 0 24 24',
  brandico: '0 0 24 24',
  ep: '0 0 1024 1024',
  mingcute: '0 0 24 24',
  ri: '0 0 24 24',
  'dinkie-icons': '0 0 24 24',
}

/** 矢量解析顺序（显式 icon 覆盖之外的兜底扫描） */
const FALLBACK_SETS = [
  'simple-icons',
  'fa-brands',
  'logos',
  'arcticons',
  'thesvg-color',
  'selfhst',
  'bi',
  'bxl',
  'cbi',
  'brandico',
  'ep',
  'mingcute',
  'ri',
  'dinkie-icons',
]

const sets = {}
for (const name of Object.keys(SET_VIEWBOX)) {
  const file = join(iconifyDir, `${name}.json`)
  sets[name] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).icons : {}
}

function resolveIcon(entry) {
  if (entry.icon) {
    const { set, key } = entry.icon
    const found = sets[set]?.[key]
    if (found) return { body: found.body, viewBox: entry.viewBox ?? viewBoxFor(set, found) }
  }
  for (const name of FALLBACK_SETS) {
    const found = sets[name]?.[entry.slug ?? entry.key]
    if (found) return { body: found.body, viewBox: viewBoxFor(name, found) }
  }
  return null
}

function viewBoxFor(set, icon) {
  if (SET_VIEWBOX[set] !== null) return SET_VIEWBOX[set]
  if (icon.width && icon.height) return `0 0 ${icon.width} ${icon.height}`
  return '0 0 24 24'
}

/**
 * 清单：key → { icon, slug, color, aliases, img }
 * icon 为显式来源 { set, key }；slug 用于兜底扫描；img 为 favicon 重采样资产名。
 */
const MANIFEST = [
  // ── 国内支付 / 电商 ──────────────────────────────────────
  ['alipay', { icon: { set: 'simple-icons', key: 'alipay' }, color: '#1677FF', aliases: ['支付宝', '花呗', '余额宝', '蚂蚁', 'alipay'] }],
  ['wechat', { icon: { set: 'simple-icons', key: 'wechat' }, color: '#07C160', aliases: ['微信', '微信支付', '微信收款', '零钱', 'wechat'] }],
  ['unionpay', { icon: { set: 'logos', key: 'unionpay' }, color: '#E60012', aliases: ['云闪付', '银联', 'unionpay'] }],
  ['taobao', { icon: { set: 'arcticons', key: 'taobao' }, color: '#FF5000', aliases: ['淘宝', 'taobao'] }],
  ['tmall', { color: '#FF4400', aliases: ['天猫'] }],
  ['jd', { icon: { set: 'arcticons', key: 'jd-com' }, color: '#E1251B', aliases: ['京东', '京东商城', 'jd'] }],
  ['pinduoduo', { icon: { set: 'arcticons', key: 'pinduoduo' }, color: '#E02E24', aliases: ['拼多多', '多多'] }],
  ['xianyu', { icon: { set: 'arcticons', key: 'xianyu' }, color: '#FFE100', aliases: ['闲鱼'] }],
  ['dewu', { icon: { set: 'arcticons', key: 'dewu' }, color: '#111111', aliases: ['得物'] }],
  ['xiaohongshu', { icon: { set: 'simple-icons', key: 'xiaohongshu' }, color: '#FF2442', aliases: ['小红书', '红书'] }],
  ['douyin', { img: 'douyin', color: '#000000', aliases: ['抖音', 'douyin'] }],
  ['kuaishou', { icon: { set: 'thesvg-color', key: 'kuaishou' }, color: '#FF4906', aliases: ['快手'] }],
  ['meituan', { icon: { set: 'arcticons', key: 'meituan' }, color: '#FFC300', aliases: ['美团', '美团外卖'] }],
  ['eleme', { icon: { set: 'ep', key: 'eleme' }, color: '#FF6633', aliases: ['饿了么', '饿了么外卖'] }],
  ['hema', { icon: { set: 'arcticons', key: 'hema' }, color: '#1E9E5A', aliases: ['盒马', '盒马鲜生', '盒马NB'] }],
  ['dingdong', { color: '#2E7CF6', aliases: ['叮咚买菜', '叮咚'] }],
  ['luckin', { icon: { set: 'arcticons', key: 'luckin-coffee' }, color: '#1A1A1A', aliases: ['瑞幸', '瑞幸咖啡', 'luckin'] }],
  ['mixue', { icon: { set: 'thesvg-color', key: 'mixue' }, color: '#F5C518', aliases: ['蜜雪冰城', '蜜雪'] }],
  ['kfc', { icon: { set: 'simple-icons', key: 'kfc' }, color: '#F40016', aliases: ['肯德基', 'kfc'] }],
  ['mcdonalds', { icon: { set: 'simple-icons', key: 'mcdonalds' }, color: '#FFBC0D', aliases: ['麦当劳', 'mcdonalds'] }],
  ['starbucks', { icon: { set: 'simple-icons', key: 'starbucks' }, color: '#00704A', aliases: ['星巴克', 'starbucks'] }],
  ['haidilao', { icon: { set: 'arcticons', key: 'haidilao' }, color: '#C8161D', aliases: ['海底捞'] }],

  // ── 国内出行 / 生活 ──────────────────────────────────────
  ['didi', { icon: { set: 'arcticons', key: 'didi' }, color: '#FF6E30', aliases: ['滴滴', '滴滴出行', 'didi'] }],
  ['amap', { icon: { set: 'arcticons', key: 'autonavi' }, color: '#2C8DFF', aliases: ['高德', '高德地图', 'amap'] }],
  ['ctrip', { icon: { set: 'simple-icons', key: 'tripdotcom' }, color: '#2877DD', aliases: ['携程', 'ctrip'] }],
  ['qunar', { icon: { set: 'arcticons', key: 'qunar' }, color: '#00B4AD', aliases: ['去哪儿', 'qunar'] }],
  ['fliggy', { img: 'fliggy', color: '#FF6A00', aliases: ['飞猪', '飞猪旅行'] }],
  ['railway12306', { icon: { set: 'arcticons', key: 'china-railway' }, color: '#666666', aliases: ['12306', '中国铁路'] }],
  ['beike', { icon: { set: 'arcticons', key: 'beike' }, color: '#00AE66', aliases: ['贝壳', '贝壳找房'] }],
  ['lianjia', { img: 'lianjia', color: '#FF6633', aliases: ['链家', '链家地产'] }],
  ['58', { icon: { set: 'arcticons', key: '58wuba' }, color: '#FF8000', aliases: ['58同城', '58'] }],
  ['boss', { icon: { set: 'arcticons', key: 'boss-zhipin' }, color: '#111111', aliases: ['BOSS直聘', 'boss直聘'] }],

  // ── 国内内容 / 订阅 ──────────────────────────────────────
  ['tencentvideo', { img: 'tencentvideo', color: '#FF6022', aliases: ['腾讯视频'] }],
  ['iqiyi', { icon: { set: 'arcticons', key: 'iqiyi' }, color: '#00BE06', aliases: ['爱奇艺', 'iqiyi'] }],
  ['youku', { icon: { set: 'arcticons', key: 'youku' }, color: '#2BA245', aliases: ['优酷'] }],
  ['mango', { img: 'mango', color: '#FF8A00', aliases: ['芒果TV', '芒果tv'] }],
  ['neteasecloudmusic', { icon: { set: 'arcticons', key: 'neteasecloudmusic' }, color: '#C20C0C', aliases: ['网易云音乐', '网易云', '云音乐'] }],
  ['qqmusic', { icon: { set: 'arcticons', key: 'qq-music' }, color: '#31C27C', aliases: ['QQ音乐', 'qq音乐'] }],
  ['kugou', { img: 'kugou', color: '#FF9D00', aliases: ['酷狗', '酷狗音乐'] }],
  ['ximalaya', { img: 'ximalaya', color: '#FF8A00', aliases: ['喜马拉雅', '喜马拉雅FM'] }],
  ['bilibili', { icon: { set: 'simple-icons', key: 'bilibili' }, color: '#FB7299', aliases: ['B站', '哔哩哔哩', 'bilibili'] }],
  ['zhihu', { icon: { set: 'simple-icons', key: 'zhihu' }, color: '#0066FF', aliases: ['知乎', 'zhihu'] }],
  ['weibo', { icon: { set: 'simple-icons', key: 'sinaweibo' }, color: '#E6162D', aliases: ['微博', '新浪微博', 'weibo'] }],

  // ── 通信 / 银行 ──────────────────────────────────────────
  ['chinamobile', { icon: { set: 'arcticons', key: 'china-mobile' }, color: '#0085D0', aliases: ['中国移动'] }],
  ['chinaunicom', { icon: { set: 'arcticons', key: 'china-unicom' }, color: '#E60012', aliases: ['中国联通'] }],
  ['chinatelecom', { icon: { set: 'arcticons', key: 'china-telecom' }, color: '#0066B3', aliases: ['中国电信'] }],
  ['icbc', { icon: { set: 'arcticons', key: 'icbc' }, color: '#C8161D', aliases: ['工商银行', '工行'] }],
  ['ccb', { icon: { set: 'arcticons', key: 'china-construction-bank' }, color: '#005BAC', aliases: ['建设银行', '建行'] }],
  ['abc', { icon: { set: 'arcticons', key: 'agricultural-bank-of-china' }, color: '#00873C', aliases: ['农业银行', '农行'] }],
  ['bankofchina', { icon: { set: 'arcticons', key: 'boc' }, color: '#8B1F2D', aliases: ['中国银行'] }],
  ['bocom', { img: 'bocom', color: '#003D7A', aliases: ['交通银行'] }],
  ['cmb', { icon: { set: 'arcticons', key: 'china-merchants-bank' }, color: '#C8161D', aliases: ['招商银行', '招行'] }],
  ['psbc', { img: 'psbc', color: '#0066B3', aliases: ['邮储银行', '邮政储蓄'] }],
  ['citic', { img: 'citic', color: '#C8161D', aliases: ['中信银行'] }],
  ['spdb', { img: 'spdb', color: '#003D7A', aliases: ['浦发银行'] }],
  ['minsheng', { img: 'minsheng', color: '#7A1F2D', aliases: ['民生银行'] }],
  ['cib', { img: 'cib', color: '#005BAC', aliases: ['兴业银行'] }],
  ['ceb', { img: 'ceb', color: '#C8161D', aliases: ['光大银行'] }],
  ['pingan', { img: 'pingan', color: '#F08300', aliases: ['平安银行'] }],

  // ── 海外：平台 / 订阅 / 游戏 ─────────────────────────────
  ['amazon', { icon: { set: 'simple-icons', key: 'amazon' }, color: '#FF9900', aliases: ['amazon', '亚马逊'] }],
  ['apple', { icon: { set: 'simple-icons', key: 'apple' }, color: '#555555', aliases: ['apple', '苹果'] }],
  ['appstore', { icon: { set: 'simple-icons', key: 'appstore' }, color: '#0D96F6', aliases: ['App Store', 'appstore', '苹果商店'] }],
  ['icloud', { icon: { set: 'simple-icons', key: 'icloud' }, color: '#3693F3', aliases: ['iCloud', 'icloud'] }],
  ['google', { icon: { set: 'simple-icons', key: 'google' }, color: '#4285F4', aliases: ['google', '谷歌'] }],
  ['googleplay', { icon: { set: 'simple-icons', key: 'googleplay' }, color: '#00D2FF', aliases: ['Google Play', 'googleplay', '谷歌商店'] }],
  ['youtube', { icon: { set: 'simple-icons', key: 'youtube' }, color: '#FF0000', aliases: ['youtube', 'YouTube'] }],
  ['netflix', { icon: { set: 'simple-icons', key: 'netflix' }, color: '#E50914', aliases: ['netflix', '奈飞'] }],
  ['disneyplus', { icon: { set: 'arcticons', key: 'disney' }, color: '#113CCF', aliases: ['Disney+', '迪士尼'] }],
  ['spotify', { icon: { set: 'simple-icons', key: 'spotify' }, color: '#1DB954', aliases: ['spotify', '声田'] }],
  ['steam', { icon: { set: 'simple-icons', key: 'steam' }, color: '#1B2838', aliases: ['steam', '蒸汽平台'] }],
  ['playstation', { icon: { set: 'simple-icons', key: 'playstation' }, color: '#0070D1', aliases: ['PlayStation', 'PS', 'ps5'] }],
  ['xbox', { icon: { set: 'fa-brands', key: 'xbox' }, color: '#107C10', aliases: ['xbox', 'Xbox'] }],
  ['nintendo', { icon: { set: 'simple-icons', key: 'nintendo' }, color: '#E60012', aliases: ['nintendo', '任天堂', 'switch'] }],
  ['paypal', { icon: { set: 'simple-icons', key: 'paypal' }, color: '#003087', aliases: ['paypal', '贝宝'] }],
  ['stripe', { icon: { set: 'simple-icons', key: 'stripe' }, color: '#635BFF', aliases: ['stripe'] }],
  ['visa', { icon: { set: 'simple-icons', key: 'visa' }, color: '#1A1F71', aliases: ['visa', '维萨'] }],
  ['mastercard', { icon: { set: 'simple-icons', key: 'mastercard' }, color: '#EB001B', aliases: ['Mastercard', '万事达'] }],
  ['amex', { icon: { set: 'simple-icons', key: 'americanexpress' }, color: '#2E77BC', aliases: ['Amex', '美国运通', '运通'] }],
  ['uber', { icon: { set: 'simple-icons', key: 'uber' }, color: '#000000', aliases: ['uber', '优步'] }],
  ['lyft', { icon: { set: 'simple-icons', key: 'lyft' }, color: '#FF00BF', aliases: ['lyft', '来福车'] }],
  ['airbnb', { icon: { set: 'simple-icons', key: 'airbnb' }, color: '#FF5A5F', aliases: ['airbnb', '爱彼迎'] }],
  ['booking', { icon: { set: 'simple-icons', key: 'bookingdotcom' }, color: '#003580', aliases: ['Booking', '缤客'] }],
  ['expedia', { icon: { set: 'simple-icons', key: 'expedia' }, color: '#E20074', aliases: ['expedia', '亿客行'] }],
  ['agoda', { icon: { set: 'arcticons', key: 'agoda' }, color: '#1977D3', aliases: ['agoda', '安可达'] }],
  ['tripdotcom', { icon: { set: 'simple-icons', key: 'tripdotcom' }, color: '#2877DD', aliases: ['Trip.com', 'trip'] }],
  ['walmart', { icon: { set: 'simple-icons', key: 'walmart' }, color: '#0071DC', aliases: ['walmart', '沃尔玛'] }],
  ['costco', { icon: { set: 'arcticons', key: 'costco' }, color: '#E2231A', aliases: ['costco', '开市客'] }],
  ['target', { icon: { set: 'simple-icons', key: 'target' }, color: '#CC0000', aliases: ['target', '塔吉特'] }],
  ['bestbuy', { icon: { set: 'arcticons', key: 'bestbuy' }, color: '#FFE000', aliases: ['Best Buy', '百思买'] }],
  ['ebay', { icon: { set: 'simple-icons', key: 'ebay' }, color: '#E53238', aliases: ['ebay', '易贝'] }],
  ['etsy', { icon: { set: 'simple-icons', key: 'etsy' }, color: '#F1641E', aliases: ['etsy'] }],
  ['shopify', { icon: { set: 'simple-icons', key: 'shopify' }, color: '#95BF47', aliases: ['shopify'] }],
  ['shein', { icon: { set: 'arcticons', key: 'shein' }, color: '#000000', aliases: ['shein', '希音'] }],
  ['temu', { icon: { set: 'arcticons', key: 'temu' }, color: '#FB771B', aliases: ['temu'] }],
  ['aliexpress', { icon: { set: 'simple-icons', key: 'aliexpress' }, color: '#E62129', aliases: ['AliExpress', '速卖通'] }],

  // ── 海外：社交 / 工具 / 开发 ─────────────────────────────
  ['facebook', { icon: { set: 'simple-icons', key: 'facebook' }, color: '#1877F2', aliases: ['facebook', 'FB'] }],
  ['instagram', { icon: { set: 'simple-icons', key: 'instagram' }, color: '#E4405F', aliases: ['instagram', 'IG'] }],
  ['whatsapp', { icon: { set: 'simple-icons', key: 'whatsapp' }, color: '#25D366', aliases: ['whatsapp', 'WhatsApp'] }],
  ['telegram', { icon: { set: 'simple-icons', key: 'telegram' }, color: '#26A5E4', aliases: ['telegram', '电报'] }],
  ['x', { icon: { set: 'simple-icons', key: 'x' }, color: '#000000', aliases: ['Twitter', '推特'] }],
  ['tiktok', { icon: { set: 'simple-icons', key: 'tiktok' }, color: '#000000', aliases: ['tiktok'] }],
  ['discord', { icon: { set: 'simple-icons', key: 'discord' }, color: '#5865F2', aliases: ['discord'] }],
  ['slack', { icon: { set: 'fa-brands', key: 'slack' }, color: '#36C5F0', aliases: ['slack', 'Slack'] }],
  ['zoom', { icon: { set: 'simple-icons', key: 'zoom' }, color: '#2D8CFF', aliases: ['zoom'] }],
  ['notion', { icon: { set: 'simple-icons', key: 'notion' }, color: '#000000', aliases: ['notion', 'Notion'] }],
  ['github', { icon: { set: 'simple-icons', key: 'github' }, color: '#181717', aliases: ['github', 'GitHub'] }],
  ['figma', { icon: { set: 'simple-icons', key: 'figma' }, color: '#F24E1E', aliases: ['figma', 'Figma'] }],
  ['adobe', { icon: { set: 'simple-icons', key: 'adobe' }, color: '#FA0F00', aliases: ['adobe', '奥多比'] }],
  ['microsoft', { icon: { set: 'simple-icons', key: 'microsoft' }, color: '#5B5FC7', aliases: ['microsoft', '微软'] }],
  ['openai', { icon: { set: 'simple-icons', key: 'openai' }, color: '#74AA9C', aliases: ['openai', 'OpenAI', 'ChatGPT'] }],
  ['claude', { icon: { set: 'simple-icons', key: 'claude' }, color: '#D97757', aliases: ['claude', 'Claude', 'Anthropic'] }],
  ['dropbox', { icon: { set: 'simple-icons', key: 'dropbox' }, color: '#0061FF', aliases: ['dropbox', 'Dropbox'] }],
  ['kindle', { icon: { set: 'arcticons', key: 'kindle' }, color: '#F5A623', aliases: ['kindle', 'Kindle'] }],
  ['audible', { icon: { set: 'simple-icons', key: 'audible' }, color: '#F8991C', aliases: ['audible', 'Audible'] }],
  ['nike', { icon: { set: 'simple-icons', key: 'nike' }, color: '#111111', aliases: ['nike', '耐克'] }],
  ['adidas', { icon: { set: 'simple-icons', key: 'adidas' }, color: '#111111', aliases: ['adidas', '阿迪达斯'] }],
  ['ikea', { icon: { set: 'simple-icons', key: 'ikea' }, color: '#FFDB00', aliases: ['ikea', '宜家'] }],

  // ── 其他常见消费 / 工具品牌 ──────────────────────────────
  ['reddit', { icon: { set: 'simple-icons', key: 'reddit' }, color: '#FF4500', aliases: ['reddit', 'Reddit'] }],
  ['snapchat', { icon: { set: 'simple-icons', key: 'snapchat' }, color: '#FFFC00', aliases: ['snapchat', 'Snapchat'] }],
  ['pinterest', { icon: { set: 'simple-icons', key: 'pinterest' }, color: '#E60023', aliases: ['pinterest', 'Pinterest'] }],
  ['tumblr', { icon: { set: 'simple-icons', key: 'tumblr' }, color: '#35465C', aliases: ['tumblr', 'Tumblr'] }],
  ['linkedin', { icon: { set: 'simple-icons', key: 'linkedin' }, color: '#0A66C2', aliases: ['linkedin', 'LinkedIn'] }],
  ['twitch', { icon: { set: 'simple-icons', key: 'twitch' }, color: '#9146FF', aliases: ['twitch', 'Twitch'] }],
  ['vimeo', { icon: { set: 'simple-icons', key: 'vimeo' }, color: '#17B3E8', aliases: ['vimeo', 'Vimeo'] }],
  ['dribbble', { icon: { set: 'simple-icons', key: 'dribbble' }, color: '#EA4C89', aliases: ['dribbble', 'Dribbble'] }],
  ['behance', { icon: { set: 'simple-icons', key: 'behance' }, color: '#1769FF', aliases: ['behance', 'Behance'] }],
  ['codepen', { icon: { set: 'simple-icons', key: 'codepen' }, color: '#111111', aliases: ['codepen', 'CodePen'] }],
  ['stackoverflow', { icon: { set: 'simple-icons', key: 'stackoverflow' }, color: '#F48024', aliases: ['stackoverflow', 'StackOverflow'] }],
  ['gitlab', { icon: { set: 'simple-icons', key: 'gitlab' }, color: '#FC6D26', aliases: ['gitlab', 'GitLab'] }],
  ['bitbucket', { icon: { set: 'simple-icons', key: 'bitbucket' }, color: '#0052CC', aliases: ['bitbucket', 'Bitbucket'] }],
  ['firefox', { icon: { set: 'simple-icons', key: 'firefox' }, color: '#FF7139', aliases: ['firefox', '火狐'] }],
  ['googlechrome', { icon: { set: 'simple-icons', key: 'googlechrome' }, color: '#4285F4', aliases: ['chrome', 'Chrome'] }],
  ['safari', { icon: { set: 'simple-icons', key: 'safari' }, color: '#25A8E0', aliases: ['safari', 'Safari'] }],
  ['microsoftedge', { icon: { set: 'simple-icons', key: 'microsoftedge' }, color: '#0DB5F5', aliases: ['edge', 'Edge'] }],
  ['brave', { icon: { set: 'simple-icons', key: 'brave' }, color: '#FB542B', aliases: ['brave', 'Brave'] }],
  ['opera', { icon: { set: 'simple-icons', key: 'opera' }, color: '#FF1B2D', aliases: ['opera', 'Opera'] }],
  ['googledrive', { icon: { set: 'simple-icons', key: 'googledrive' }, color: '#1FA463', aliases: ['Google Drive'] }],
  ['googlephotos', { icon: { set: 'simple-icons', key: 'googlephotos' }, color: '#4285F4', aliases: ['Google Photos'] }],
  ['gmail', { icon: { set: 'simple-icons', key: 'gmail' }, color: '#EA4335', aliases: ['gmail', 'Gmail'] }],
  ['trello', { icon: { set: 'simple-icons', key: 'trello' }, color: '#0079BF', aliases: ['trello', 'Trello'] }],
  ['asana', { icon: { set: 'simple-icons', key: 'asana' }, color: '#F06A6A', aliases: ['asana', 'Asana'] }],
  ['airtable', { icon: { set: 'simple-icons', key: 'airtable' }, color: '#18BFFF', aliases: ['airtable', 'Airtable'] }],
  ['miro', { icon: { set: 'simple-icons', key: 'miro' }, color: '#FFD133', aliases: ['miro', 'Miro'] }],
  ['linear', { icon: { set: 'simple-icons', key: 'linear' }, color: '#5E6AD2', aliases: ['linear', 'Linear'] }],
  ['obsidian', { icon: { set: 'simple-icons', key: 'obsidian' }, color: '#7C3AED', aliases: ['obsidian', 'Obsidian'] }],
  ['logseq', { icon: { set: 'simple-icons', key: 'logseq' }, color: '#6D6D6D', aliases: ['logseq', 'Logseq'] }],
  ['1password', { icon: { set: 'simple-icons', key: '1password' }, color: '#0094F5', aliases: ['1password', '1Password'] }],
  ['bitwarden', { icon: { set: 'simple-icons', key: 'bitwarden' }, color: '#175DDC', aliases: ['bitwarden', 'Bitwarden'] }],
  ['vercel', { icon: { set: 'simple-icons', key: 'vercel' }, color: '#000000', aliases: ['vercel', 'Vercel'] }],
  ['netlify', { icon: { set: 'simple-icons', key: 'netlify' }, color: '#00C7B7', aliases: ['netlify', 'Netlify'] }],
  ['heroku', { icon: { set: 'simple-icons', key: 'heroku' }, color: '#79589D', aliases: ['heroku', 'Heroku'] }],
  ['digitalocean', { icon: { set: 'simple-icons', key: 'digitalocean' }, color: '#0080FF', aliases: ['digitalocean', 'DigitalOcean'] }],
  ['cloudflare', { icon: { set: 'simple-icons', key: 'cloudflare' }, color: '#F38020', aliases: ['cloudflare', 'Cloudflare'] }],
  ['firebase', { icon: { set: 'simple-icons', key: 'firebase' }, color: '#FFCA28', aliases: ['firebase', 'Firebase'] }],
  ['mongodb', { icon: { set: 'simple-icons', key: 'mongodb' }, color: '#47A248', aliases: ['mongodb', 'MongoDB'] }],
  ['postgresql', { icon: { set: 'simple-icons', key: 'postgresql' }, color: '#4169E1', aliases: ['postgresql', 'PostgreSQL'] }],
  ['mysql', { icon: { set: 'simple-icons', key: 'mysql' }, color: '#00758F', aliases: ['mysql', 'MySQL'] }],
  ['redis', { icon: { set: 'simple-icons', key: 'redis' }, color: '#FF4438', aliases: ['redis', 'Redis'] }],
  ['sqlite', { icon: { set: 'simple-icons', key: 'sqlite' }, color: '#003B57', aliases: ['sqlite', 'SQLite'] }],
  ['python', { icon: { set: 'simple-icons', key: 'python' }, color: '#3776AB', aliases: ['python', 'Python'] }],
  ['rust', { icon: { set: 'simple-icons', key: 'rust' }, color: '#000000', aliases: ['rust', 'Rust'] }],
  ['typescript', { icon: { set: 'simple-icons', key: 'typescript' }, color: '#3178C6', aliases: ['typescript', 'TypeScript'] }],
  ['javascript', { icon: { set: 'simple-icons', key: 'javascript' }, color: '#F7DF1E', aliases: ['javascript', 'JavaScript', 'JS'] }],
  ['react', { icon: { set: 'simple-icons', key: 'react' }, color: '#61DAFB', aliases: ['react', 'React'] }],
  ['vuedotjs', { icon: { set: 'simple-icons', key: 'vuedotjs' }, color: '#4FC08D', aliases: ['vue', 'Vue'] }],
  ['angular', { icon: { set: 'simple-icons', key: 'angular' }, color: '#DD0031', aliases: ['angular', 'Angular'] }],
  ['svelte', { icon: { set: 'simple-icons', key: 'svelte' }, color: '#FF3E00', aliases: ['svelte', 'Svelte'] }],
  ['tailwindcss', { icon: { set: 'simple-icons', key: 'tailwindcss' }, color: '#06B6D4', aliases: ['tailwind', 'Tailwind'] }],
  ['bootstrap', { icon: { set: 'simple-icons', key: 'bootstrap' }, color: '#7952B3', aliases: ['bootstrap', 'Bootstrap'] }],
  ['jquery', { icon: { set: 'simple-icons', key: 'jquery' }, color: '#0769AD', aliases: ['jquery', 'jQuery'] }],
  ['electron', { icon: { set: 'simple-icons', key: 'electron' }, color: '#47848F', aliases: ['electron', 'Electron'] }],
  ['vite', { icon: { set: 'simple-icons', key: 'vite' }, color: '#646CFF', aliases: ['vite', 'Vite'] }],
  ['webpack', { icon: { set: 'simple-icons', key: 'webpack' }, color: '#1D78C1', aliases: ['webpack', 'Webpack'] }],
  ['eslint', { icon: { set: 'simple-icons', key: 'eslint' }, color: '#4B32C3', aliases: ['eslint', 'ESLint'] }],
  ['jest', { icon: { set: 'simple-icons', key: 'jest' }, color: '#C21325', aliases: ['jest', 'Jest'] }],
  ['docker', { icon: { set: 'simple-icons', key: 'docker' }, color: '#2496ED', aliases: ['docker', 'Docker'] }],
  ['kubernetes', { icon: { set: 'simple-icons', key: 'kubernetes' }, color: '#326CE5', aliases: ['kubernetes', 'K8s', 'Kubernetes'] }],
  ['amazonwebservices', { icon: { set: 'simple-icons', key: 'amazonwebservices' }, color: '#FF9900', aliases: ['aws', 'Amazon Web Services'] }],
  ['microsoftazure', { icon: { set: 'simple-icons', key: 'microsoftazure' }, color: '#0078D4', aliases: ['azure', 'Azure'] }],
  ['soundcloud', { icon: { set: 'simple-icons', key: 'soundcloud' }, color: '#FF5500', aliases: ['soundcloud', 'SoundCloud'] }],
  ['deezer', { icon: { set: 'simple-icons', key: 'deezer' }, color: '#A238FF', aliases: ['deezer', 'Deezer'] }],
  ['applemusic', { icon: { set: 'simple-icons', key: 'applemusic' }, color: '#FA243C', aliases: ['Apple Music'] }],
  ['appletv', { icon: { set: 'simple-icons', key: 'appletv' }, color: '#000000', aliases: ['Apple TV'] }],
  ['hulu', { icon: { set: 'simple-icons', key: 'hulu' }, color: '#1CE783', aliases: ['hulu', 'Hulu'] }],
  ['crunchyroll', { icon: { set: 'simple-icons', key: 'crunchyroll' }, color: '#F47521', aliases: ['crunchyroll', 'Crunchyroll'] }],
  ['steamdeck', { icon: { set: 'simple-icons', key: 'steamdeck' }, color: '#1B2838', aliases: ['Steam Deck'] }],
  ['epicgames', { icon: { set: 'simple-icons', key: 'epicgames' }, color: '#2E2E2E', aliases: ['epicgames', 'Epic Games'] }],
  ['nintendoswitch', { icon: { set: 'simple-icons', key: 'nintendoswitch' }, color: '#E60012', aliases: ['Switch', '任天堂Switch'] }],
  ['applepay', { icon: { set: 'simple-icons', key: 'applepay' }, color: '#000000', aliases: ['Apple Pay', '苹果支付'] }],
  ['googlepay', { icon: { set: 'simple-icons', key: 'googlepay' }, color: '#5F6368', aliases: ['Google Pay'] }],
  ['venmo', { icon: { set: 'simple-icons', key: 'venmo' }, color: '#3D95CE', aliases: ['venmo', 'Venmo'] }],
  ['cashapp', { icon: { set: 'simple-icons', key: 'cashapp' }, color: '#00C244', aliases: ['cashapp', 'Cash App'] }],
  ['samsung', { icon: { set: 'simple-icons', key: 'samsung' }, color: '#1428A0', aliases: ['samsung', '三星'] }],
  ['xiaomi', { icon: { set: 'simple-icons', key: 'xiaomi' }, color: '#FF6900', aliases: ['xiaomi', '小米'] }],
  ['huawei', { icon: { set: 'simple-icons', key: 'huawei' }, color: '#C7000B', aliases: ['huawei', '华为'] }],
  ['oppo', { icon: { set: 'simple-icons', key: 'oppo' }, color: '#111111', aliases: ['oppo', 'OPPO'] }],
  ['vivo', { icon: { set: 'simple-icons', key: 'vivo' }, color: '#415FFF', aliases: ['vivo', 'VIVO'] }],
  ['oneplus', { icon: { set: 'simple-icons', key: 'oneplus' }, color: '#EB0029', aliases: ['oneplus', '一加'] }],
]

const icons = {}
const missing = []
let vectorCount = 0
let imgCount = 0

for (const [key, entry] of MANIFEST) {
  const record = { color: entry.color, aliases: entry.aliases }
  const assetPath = entry.img ? join(favAssetDir, `${entry.img}.png`) : null
  if (assetPath && existsSync(assetPath)) {
    const data = readFileSync(assetPath).toString('base64')
    record.img = `data:image/png;base64,${data}`
    imgCount += 1
  } else {
    const resolved = resolveIcon({ ...entry, key })
    if (resolved) {
      record.svg = resolved.body
      record.viewBox = resolved.viewBox
      vectorCount += 1
    } else {
      missing.push(key)
    }
  }
  icons[key] = record
}

const out = { version: 1, icons }
const outDir = join(root, 'src', 'ui', 'data')
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'icons.json'), `${JSON.stringify(out, null, 2)}\n`)

const bytes = Buffer.byteLength(JSON.stringify(out))
console.log(`icons: ${Object.keys(icons).length}（矢量 ${vectorCount}，位图 ${imgCount}，回落首字 ${missing.length}）`)
console.log(`体积: ${(bytes / 1024).toFixed(1)} KB`)
if (bytes > 300 * 1024) console.log('⚠ 超过 300KB 预算，需压缩别名 / 空格')
if (missing.length) console.log('回落:', missing.join(', '))
