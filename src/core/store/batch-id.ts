/**
 * 批次 id 落盘文件名守卫。
 *
 * `raw/<id>.jsonl`、`pending/<id>.jsonl`、`dropped/<id>.jsonl` 都用批次 id
 * 拼路径；id 里混进 `/`、`\`、`..` 或绝对路径前缀，删文件时就可能越出
 * storage 目录。这里只放行文件名字符；脏 id 返回 null，调用方必须跳过、
 * 不删任何东西（安全方向是少删，不是误删库外文件）。
 */

const SAFE_BATCH_ID_RE = /^[A-Za-z0-9_-]{1,120}$/

/** id 能安全地拼进 storage 子目录文件名时返回 true */
export function isSafeBatchId(id: string): boolean {
  return typeof id === 'string' && SAFE_BATCH_ID_RE.test(id)
}

/**
 * 把批次 id 拼进目录下的文件名；id 不安全或规范化后越出目录时返回 null。
 * 调用方拿到 null 必须跳过该批次，不做删除。
 */
export function safeBatchFilePath(dir: string, id: string, ext: string): string | null {
  if (!isSafeBatchId(id)) return null
  const normalizedDir = dir.replace(/\\/g, '/').replace(/\/+$/, '')
  const joined = `${normalizedDir}/${id}${ext}`
  if (joined.split('/').includes('..')) return null
  return joined
}
