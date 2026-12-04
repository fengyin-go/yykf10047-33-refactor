/**
 * 共用动作回执识别。
 *
 * 观测记录与偏差记录（以及其余 18 个模块）的动作回包都走同一套判定：
 * 动作身份由三元组 (moduleKey, id, action) 唯一确定。不同模块上即使存在
 * 同数字编号的记录（例如 observation#2 与 deviation#2），它们的回执也
 * 只能回到各自发起的工作台，绝不互相覆盖或顶替。
 *
 * 后端动作接口统一返回 `{ ok, message, entry? }`，其中 `entry` 是动作
 * 落库后的权威行；识别时除结构校验外，还核对回执行编号与请求目标一致，
 * 这样迟到、倒序或被模拟替换的回包都不会把别的记录状态写进当前清单。
 */
import type { ActionResult, EntryRow } from '@/data/types'

/** 一次动作发起的身份票据；token 用于把本次点击与它的迟到回包关联。 */
export interface ActionTicket {
  moduleKey: string
  id: number
  action: string
  token: number
}

/** 识别后的回执：保留发起身份，并给出是否与目标记录匹配的结论。 */
export interface RecognizedReceipt extends ActionTicket {
  ok: boolean
  message: string
  entry: EntryRow | null
  /** 回执携带的行编号与本次动作目标一致（entry 存在且 id 相同）。 */
  matchesTarget: boolean
  receivedAt: number
}

/**
 * 跨模块动作的唯一身份键。
 * 用 `模块#编号#动作` 而不是裸数字编号做键，保证同数字编号跨模块不碰撞。
 */
export function actionIdentityKey(
  moduleKey: string,
  id: number | string,
  action: string,
): string {
  return `${moduleKey}#${String(id)}#${action}`
}

/** 判断任意值是否符合公开动作回执契约 `{ ok: boolean, message: string }`。 */
export function isActionResult(value: unknown): value is ActionResult {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.ok === 'boolean' && typeof candidate.message === 'string'
}

/** 宽松解析回执；结构不符时返回 null，由分发层按失败处理。 */
export function parseActionReceipt(raw: unknown): ActionResult | null {
  return isActionResult(raw) ? (raw as ActionResult) : null
}

function asEntryRow(value: unknown): EntryRow | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.id !== 'number' && typeof candidate.id !== 'string') return null
  return value as EntryRow
}

/**
 * 用发起票据识别动作回包。
 *
 * 纯函数、不触碰任何响应式状态：两个工作台各持一份票据调用同一函数，
 * 即可得到各自模块的识别结论。模块归属始终取自票据（请求就是发往该模块
 * 的路由），回执载荷本身不携带模块名。
 */
export function recognizeReceipt(ticket: ActionTicket, raw: unknown): RecognizedReceipt {
  const parsed = parseActionReceipt(raw)
  const entry = parsed?.entry ? asEntryRow(parsed.entry) : null
  return {
    ...ticket,
    ok: parsed?.ok ?? false,
    message: parsed?.message ?? '动作回执无法识别',
    entry,
    matchesTarget: entry !== null && Number(entry.id) === Number(ticket.id),
    receivedAt: Date.now(),
  }
}
