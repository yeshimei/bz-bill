import { access, appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * 文件读写适配器。
 *
 * `src/core/` 不直接依赖宿主：Obsidian 用 Vault adapter，Node/测试用 NodeFilePort。
 * 路径一律是宿主能理解的绝对或相对路径，core 只负责拼接。
 */
export interface FilePort {
  /** 文件不存在返回 null，其他错误继续抛 */
  readText(path: string): Promise<string | null>
  /** 覆盖写；父目录不存在时自动创建 */
  writeText(path: string, content: string): Promise<void>
  /** 覆盖写二进制（附件/备份包）；父目录不存在时自动创建 */
  writeBinary(path: string, bytes: Uint8Array): Promise<void>
  /** 读二进制；不存在返回 null */
  readBinary(path: string): Promise<Uint8Array | null>
  /** 追加写；父目录不存在时自动创建 */
  appendText(path: string, content: string): Promise<void>
  exists(path: string): Promise<boolean>
  /** 删除文件；不存在时静默成功 */
  remove(path: string): Promise<void>
  /** 列目录条目名；目录不存在返回 [] */
  listDir(path: string): Promise<string[]>
  mkdirp(path: string): Promise<void>
  /**
   * 改名 / 移动，目标已存在时覆盖。
   *
   * 可选：实现不了的环境可以不实现，`JsonlRepo` 会退化成直接覆盖写。
   * 实现后用于「先写 .tmp 再换名」的原子落盘，避免写到一半崩溃把整月分片截断。
   */
  rename?(from: string, to: string): Promise<void>
}

function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 'ENOENT'
  )
}

/** 基于 `node:fs/promises` 的实现，用于测试与 Node 环境。 */
export class NodeFilePort implements FilePort {
  async readText(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8')
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async writeText(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content, 'utf8')
  }

  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, bytes)
  }

  async readBinary(path: string): Promise<Uint8Array | null> {
    try {
      return await readFile(path)
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async appendText(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, content, 'utf8')
  }

  async exists(path: string): Promise<boolean> {
    try {
      await access(path)
      return true
    } catch {
      return false
    }
  }

  async remove(path: string): Promise<void> {
    await rm(path, { force: true })
  }

  async listDir(path: string): Promise<string[]> {
    try {
      return await readdir(path)
    } catch (err) {
      if (isNotFound(err)) return []
      throw err
    }
  }

  async mkdirp(path: string): Promise<void> {
    await mkdir(path, { recursive: true })
  }

  async rename(from: string, to: string): Promise<void> {
    await mkdir(dirname(to), { recursive: true })
    await rename(from, to)
  }
}
