/** 额度读数的纯函数与常量；和 TSX 组件分开，便于 Node 直接测试。 */

export interface QuotaSelectionProjection {
  next?: { provider?: unknown; model?: unknown }
  lastUsed?: { provider?: unknown; model?: unknown }
}

/** 平常自动刷新间隔：上游是只读额度查询，不扣积分。 */
export const QUOTA_REFRESH_MS = 5 * 60 * 1000

/** 选中的 provider（next 优先于 lastUsed，与输入框显示一致）。 */
export function selectedProviderOf(projection: QuotaSelectionProjection | undefined): string | undefined {
  const provider = (projection?.next ?? projection?.lastUsed)?.provider
  return typeof provider === 'string' && provider !== '' ? provider : undefined
}

/** 额度的显示：保留两位小数，带千分位。 */
export function formatQuota(value: number): string {
  if (!Number.isFinite(value)) return '—'
  // 不走 toLocaleString：部分桌面宿主/Node ICU 下仅 en-US 小数格式就慢得异常。
  // 余额只保留两位，千分位手动加，各环境结果完全一致。
  const fixed = (Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2)
  const [whole, fraction] = fixed.split('.')
  return `${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`
}
