/**
 * 数据容器搬迁（platform/data-root-move.ts）
 *
 * 换数据目录不是改一个字符串就完了——指针指过去而账本没跟着过去，用户看到
 * 的就是「换完目录钱全没了」。所以顺序固定：先出清单 → 目标必须空 → 复制 →
 * 逐份比对 → 通过才删旧。中途任何一步失败，旧目录都原样留着。
 *
 * 只用 adapter 的最小接口，方便用内存盘跑测试；不 import obsidian。
 */

import { t } from '../i18n/strings'

export interface VaultAdapterLike {
  exists(path: string): Promise<boolean>
  list(path: string): Promise<{ files: string[]; folders: string[] }>
  readBinary(path: string): Promise<ArrayBuffer>
  writeBinary(path: string, data: ArrayBuffer): Promise<void>
  mkdir(path: string): Promise<void>
  rmdir(path: string, recursive: boolean): Promise<void>
}

export interface MoveStep {
  from: string
  to: string
}

export interface RootMovePlan {
  ok: boolean
  reason?: string
  moves: MoveStep[]
}

function clean(path: string): string {
  const normalized = String(path || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .trim()
  // 层级段会让目标落到预期目录之外（../outside）。返回空串让上层拒绝。
  if (normalized.split('/').some((part) => part === '..')) return ''
  return normalized
}

function dirname(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

/** 旧根下的文件一对一映射到新根；父子/同目录/库根一律拒绝 */
export function planRootMove(paths: string[], fromRaw: string, toRaw: string): RootMovePlan {
  const from = clean(fromRaw)
  const to = clean(toRaw)
  const fail = (reason: string): RootMovePlan => ({ ok: false, reason, moves: [] })
  if (from === '' || from === '/') return fail(t('settings.data.move.fromRoot'))
  if (to === '' || to === '/') return fail(t('settings.data.move.toRoot'))
  if (from === to) return fail(t('settings.data.move.same'))
  if (to.startsWith(`${from}/`) || from.startsWith(`${to}/`)) {
    return fail(t('settings.data.move.parentChild'))
  }
  const moves: MoveStep[] = []
  const seen = new Set<string>()
  for (const raw of paths) {
    const path = clean(raw)
    if (!path.startsWith(`${from}/`)) continue
    const target = `${to}/${path.slice(from.length + 1)}`
    if (seen.has(target)) return fail(t('settings.data.move.duplicate', { target }))
    seen.add(target)
    moves.push({ from: path, to: target })
  }
  return { ok: true, moves }
}

async function tree(adapter: VaultAdapterLike, root: string): Promise<string[]> {
  if (!(await adapter.exists(root).catch(() => false))) return []
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const listing = await adapter.list(dir)
    out.push(...listing.files)
    for (const folder of listing.folders) await walk(folder)
  }
  await walk(root)
  return out.sort()
}

async function removeTree(adapter: VaultAdapterLike, root: string): Promise<void> {
  try {
    if (await adapter.exists(root)) await adapter.rmdir(root, true)
  } catch {
    /* 清理失败只影响残留，不改变迁移结果 */
  }
}

export interface RootMoveResult {
  ok: boolean
  moved: number
  message: string
}

interface PreparedMove {
  from: string
  to: string
  moves: MoveStep[]
}

function reasonOf(error: unknown): string {
  return (error as Error)?.message || t('settings.data.move.unknown')
}

function failed(message: string): RootMoveResult {
  return { ok: false, moved: 0, message }
}

/**
 * 目标目录现状分类：
 * - `empty`：没有文件，直接迁；
 * - `residual`：现有文件全是本次计划目标——上次迁移被硬杀留下的半份副本，
 *   可以清掉重试；
 * - `foreign`：混进计划外文件，是用户自己的数据，不许清，直接拒绝。
 */
export type ResidualKind = 'empty' | 'residual' | 'foreign'

export function classifyResidual(
  existing: readonly string[],
  plannedTargets: readonly string[],
): ResidualKind {
  if (existing.length === 0) return 'empty'
  const planned = new Set(plannedTargets)
  return existing.every((path) => planned.has(path)) ? 'residual' : 'foreign'
}

/** 校验目标为空、算出清单；这些检查全部在备份与复制之前 */
async function prepareMove(
  adapter: VaultAdapterLike,
  fromRaw: string,
  toRaw: string,
): Promise<{ plan: PreparedMove } | { failure: RootMoveResult }> {
  const from = clean(fromRaw)
  const to = clean(toRaw)
  try {
    const planned = planRootMove(await tree(adapter, from), from, to)
    if (!planned.ok) return { failure: failed(planned.reason || t('settings.data.move.invalid')) }

    const existing = await tree(adapter, to)
    const kind = classifyResidual(
      existing,
      planned.moves.map((move) => move.to),
    )
    if (kind === 'foreign') {
      return { failure: failed(t('settings.data.move.foreign', { to })) }
    }
    // 上次中断留下的半份副本：清掉再重试，不能因为「目标非空」把唯一迁移路径堵死
    if (kind === 'residual') await removeTree(adapter, to)

    return { plan: { from, to, moves: planned.moves } }
  } catch (error) {
    return { failure: failed(t('settings.data.move.readDir', { reason: reasonOf(error) })) }
  }
}

/** 复制并逐字节校验；失败时清掉半份副本，旧目录不动 */
async function copyMove(
  adapter: VaultAdapterLike,
  plan: PreparedMove,
  progress: (text: string) => void,
): Promise<RootMoveResult> {
  if (plan.moves.length === 0) return { ok: true, moved: 0, message: t('settings.data.move.emptySwitched') }

  try {
    for (const [i, step] of plan.moves.entries()) {
      progress(t('settings.data.move.progress', { i: i + 1, n: plan.moves.length }))
      const parent = dirname(step.to)
      if (parent !== '' && !(await adapter.exists(parent))) await adapter.mkdir(parent)
      const source = await adapter.readBinary(step.from)
      await adapter.writeBinary(step.to, source)
      /* 读回逐字节比对：只比长度会漏掉同长度的损坏（目标写了别的东西） */
      const copied = await adapter.readBinary(step.to)
      const srcBytes = new Uint8Array(source)
      const copiedBytes = new Uint8Array(copied)
      if (
        copiedBytes.byteLength !== srcBytes.byteLength ||
        !srcBytes.every((byte, index) => byte === copiedBytes[index])
      ) {
        throw new Error(t('settings.data.move.copyMismatch', { file: step.from }))
      }
    }
    return { ok: true, moved: plan.moves.length, message: t('settings.data.move.done', { n: plan.moves.length }) }
  } catch (error) {
    await removeTree(adapter, plan.to)
    return failed(t('settings.data.move.copyFail', { reason: reasonOf(error) }))
  }
}

/**
 * 执行搬迁：返回 ok 时旧目录已删、指针可以由调用方切换；失败时旧目录还在。
 * progress 用来把「正在搬 3/20」这类进度回给界面。
 */
export async function moveRoot(
  adapter: VaultAdapterLike,
  fromRaw: string,
  toRaw: string,
  progress: (text: string) => void,
): Promise<RootMoveResult> {
  const prepared = await prepareMove(adapter, fromRaw, toRaw)
  if ('failure' in prepared) return prepared.failure

  const copied = await copyMove(adapter, prepared.plan, progress)
  if (!copied.ok) return copied

  await removeTree(adapter, prepared.plan.from)
  return copied
}

export interface RootMoveHooks {
  /** 迁移前留底；抛错则中止，旧数据不动 */
  backup?: () => Promise<void>
  /** 指针落盘（写 data.json）；抛错由调用方回滚 */
  persist: () => Promise<void>
  /** persist 失败后把内存里的指针改回去 */
  rollback?: () => void
  /** 指针落盘后、删旧目录前执行（重建 repo 等） */
  afterPersist?: () => Promise<void> | void
}

/**
 * 带指针切换的整库搬迁：复制 + 校验 + 落盘指针 + 删旧。
 *
 * 顺序是硬要求：旧目录只在指针落盘成功后才删。落盘失败时回滚内存指针，
 * 新旧两份数据都保留——绝不能出现「旧目录已删、盘上指针还是旧的」。
 */
export async function relocateRoot(
  adapter: VaultAdapterLike,
  fromRaw: string,
  toRaw: string,
  hooks: RootMoveHooks,
  progress: (text: string) => void = () => undefined,
): Promise<RootMoveResult> {
  const prepared = await prepareMove(adapter, fromRaw, toRaw)
  if ('failure' in prepared) return prepared.failure
  const plan = prepared.plan

  if (hooks.backup !== undefined) {
    try {
      await hooks.backup()
    } catch (error) {
      return failed(t('settings.data.move.backupFail', { reason: reasonOf(error) }))
    }
  }

  const copied = await copyMove(adapter, plan, progress)
  if (!copied.ok) return copied

  try {
    await hooks.persist()
  } catch (error) {
    hooks.rollback?.()
    return failed(t('settings.data.move.persistFail', { reason: reasonOf(error) }))
  }

  let warning = ''
  try {
    await hooks.afterPersist?.()
  } catch (error) {
    warning = t('settings.data.move.afterPersistWarn', { reason: reasonOf(error) })
  }

  if (warning === '') await removeTree(adapter, plan.from)
  return {
    ok: true,
    moved: copied.moved,
    message:
      copied.moved === 0
        ? t('settings.data.move.emptySwitched')
        : t('settings.data.move.done', { n: copied.moved }) + warning,
  }
}
