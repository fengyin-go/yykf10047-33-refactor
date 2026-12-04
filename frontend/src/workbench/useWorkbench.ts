/**
 * 工作台共用处理分发：登记、动作回包识别、重查代际控制都收拢在这里，
 * 观测记录与偏差记录等全部模块的 WorkbenchView 只负责渲染。
 *
 * 竞态约定：
 * 1. 列表重查使用单调递增的代际序号，只有最新一次重查的结果可以落表，
 *    旧重查（含倒序结束的两个旧请求）的迟到响应一律丢弃，错误提示同理。
 * 2. 动作按 `模块#编号#动作` 身份加在途锁，回包迟到期间重复点击不会
 *    第二次提交；同一动作的回包经 recognizeReceipt 核对身份后，凭回执
 *    携带的权威 entry 立即回写本域清单对应行，再按当前筛选规则重查收拢。
 * 3. 回执只回写自己票据对应的模块与编号；即便随后的重查迟到或失败，
 *    已确认状态也不会被旧快照换回“尚未受理”。
 */
import { computed, onMounted, reactive, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/backend-service'
import type { EntryRow } from '@/data/types'
import { actionIdentityKey, recognizeReceipt } from './receipt'

export function useWorkbench(moduleKey: string) {
  const meta = moduleMeta(moduleKey)
  const rows = ref<EntryRow[]>([])
  const total = ref(0)
  const errorMessage = ref('')
  const filters = ref<Record<string, string>>({})
  const filterFields = meta.fields.slice(0, 3)

  const showCreate = ref(false)
  const creating = ref(false)
  const createValues = ref<Record<string, string>>({})

  /** 在途动作身份集合：键为 actionIdentityKey，阻止同一动作重复提交。 */
  const pendingKeys = reactive(new Set<string>())

  const stats = computed(() => [
    { label: meta.metrics[0], value: total.value },
    { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
    {
      label: meta.metrics[2],
      value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
    },
  ])
  const statusSummary = computed(() =>
    meta.statuses.map((status) => ({
      status,
      count: rows.value.filter((row) => String(row.status) === status).length,
    })),
  )

  /** 列表重查代际：每次发起 +1，过期响应不得落表。 */
  let queryGeneration = 0
  /** 动作票据序号：每次点击 +1，供回执与本次发起关联。 */
  let actionToken = 0

  function isActionPending(id: number | string, action: string): boolean {
    return pendingKeys.has(actionIdentityKey(meta.key, id, action))
  }

  function resetFilters() {
    filters.value = {}
    void reload()
  }

  async function exportRows() {
    errorMessage.value = ''
    try {
      await downloadEntries(meta.key, filters.value)
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : '导出失败'
    }
  }

  function openCreate() {
    createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
    errorMessage.value = ''
    showCreate.value = true
  }

  /** 登记提交：缺项等业务失败时弹窗与已填表单原样保留，提示沿用后端消息。 */
  async function submitCreate() {
    creating.value = true
    errorMessage.value = ''
    try {
      const result = await createEntry(meta.key, createValues.value)
      if (!result.ok) throw new Error(result.message)
      showCreate.value = false
      await reload()
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : '登记失败'
    } finally {
      creating.value = false
    }
  }

  /** 用动作回执里的权威行就地更新本域清单（编号匹配才写入）。 */
  function applyReceiptRow(entry: EntryRow) {
    const index = rows.value.findIndex((row) => Number(row.id) === Number(entry.id))
    if (index === -1) return
    rows.value[index] = { ...rows.value[index], ...entry }
  }

  /**
   * 动作分发：所有模块（含观测记录、偏差记录）共用这一条路径。
   * 回包先经共用回执识别，再决定是否凭回执核验状态并刷新本域清单。
   */
  async function runAction(action: string, row: EntryRow) {
    const id = Number(row.id)
    const key = actionIdentityKey(meta.key, id, action)
    // 回包迟到时用户重复点击同一动作：直接忽略，绝不第二次提交。
    if (pendingKeys.has(key)) return
    pendingKeys.add(key)
    errorMessage.value = ''

    const ticket = { moduleKey: meta.key, id, action, token: ++actionToken }
    try {
      const raw = await applyAction(meta.key, id, action)
      const receipt = recognizeReceipt(ticket, raw)
      if (!receipt.ok) {
        throw new Error(receipt.message || '操作失败')
      }
      // 本次返回记录与目标记录同模块同编号：凭回执权威行立即核验真实状态。
      if (receipt.matchesTarget && receipt.entry) {
        applyReceiptRow(receipt.entry)
      }
      // 沿用当前筛选规则重查，收拢总数与统计；代际守卫会挡住更旧的迟到查询。
      await reload()
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : '操作失败'
    } finally {
      pendingKeys.delete(key)
    }
  }

  /** 按当前筛选规则重查列表；只有最新一代请求的结果/错误可以生效。 */
  async function reload() {
    const generation = ++queryGeneration
    errorMessage.value = ''
    try {
      const payload = await listEntries(meta.key, filters.value)
      if (generation !== queryGeneration) return
      rows.value = payload.items
      total.value = payload.total
    } catch (error) {
      if (generation === queryGeneration) {
        errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
      }
    }
  }

  onMounted(reload)

  return {
    meta,
    rows,
    total,
    errorMessage,
    filters,
    filterFields,
    showCreate,
    creating,
    createValues,
    stats,
    statusSummary,
    isActionPending,
    resetFilters,
    exportRows,
    openCreate,
    submitCreate,
    runAction,
    reload,
  }
}
