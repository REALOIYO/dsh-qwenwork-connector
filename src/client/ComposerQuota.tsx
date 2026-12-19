/**
 * 千问办公的会话内剩余额度读数（`conversation.input.right`）。
 *
 * 设置页一直能看余额，但登录后写入的状态不会自己更新；主界面也没有把
 * 千问的余额画出来。这个小胶囊只在会话选中的 provider 是千问办公时出现，
 * 点右侧刷新按钮时向上游重新读一次，平时每 5 分钟只读刷新一次。
 * 拿不到实时余额时显示上次数值并标注，不把读取失败伪装成 0。
 *
 * 只依赖 React 与宿主槽位的公开 props（useProjection），不读其它插件的
 * DOM 或样式；自己的样式随组件内联，卸载即消失。
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import { text } from './i18n.ts'
import { formatQuota, QUOTA_REFRESH_MS, selectedProviderOf } from './quota.ts'

/** 接口返回的一份实时/缓存读数。 */
interface QuotaAccount {
  uid: string
  label: string
  plan?: string
  balance?: string
  quota?: { total?: number; used?: number; remaining?: number; exceeded?: boolean }
  renewsAt?: number
  period?: string
  syncedAt?: number
}

interface QuotaPayload {
  ok?: boolean
  accounts?: QuotaAccount[]
  errors?: string[]
}

export interface ComposerQuotaProps {
  useProjection?: (name: 'modelSelection') => { next?: { provider?: unknown; model?: unknown }; lastUsed?: { provider?: unknown; model?: unknown } } | undefined
  ownedProvider?: string
  /** 注入的读取函数（测试用）；生产走同源 API。 */
  fetchQuota?: (signal?: AbortSignal) => Promise<QuotaPayload>
  refreshIntervalMs?: number
}

/** 一次只读刷新，走同源 Cookie。 */
export async function fetchQuotaOnce(signal?: AbortSignal): Promise<QuotaPayload> {
  const res = await fetch('/api/qwenwork/quota', {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
    ...(signal === undefined ? {} : { signal }),
  })
  const value = (await res.json().catch(() => ({}))) as QuotaPayload & { error?: string }
  if (!res.ok) throw new Error(value.error ?? `HTTP ${res.status}`)
  return value
}

const styles = {
  root: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    height: 24,
    borderRadius: 8,
    fontSize: 12,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'nowrap' as const,
  },
  value: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 4px',
    borderRadius: 6,
  },
  refresh: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 20,
    height: 22,
    padding: 0,
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    cursor: 'pointer',
    fontSize: 12,
  },
} as const

/** 会话内读数：选中的 provider 不是千问时完全不渲染、不请求。 */
export function ComposerQuota(props: ComposerQuotaProps): React.ReactElement | null {
  const { useProjection, ownedProvider = 'qwenwork', fetchQuota = fetchQuotaOnce, refreshIntervalMs = QUOTA_REFRESH_MS } = props
  const projection = useProjection === undefined ? undefined : useProjection('modelSelection')
  const active = selectedProviderOf(projection) === ownedProvider

  const [accounts, setAccounts] = useState<QuotaAccount[] | undefined>(undefined)
  const [syncedAt, setSyncedAt] = useState<number | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const live = useRef(true)
  const inFlight = useRef<AbortController | null>(null)
  /** 每进入一次「选中千问」轮次递增，旧轮次的晚到响应直接丢弃。 */
  const round = useRef(0)

  const refresh = useCallback(async (external?: AbortSignal): Promise<void> => {
    if (external?.aborted === true || inFlight.current !== null) return
    const controller = new AbortController()
    inFlight.current = controller
    const onAbort = (): void => controller.abort()
    external?.addEventListener('abort', onAbort, { once: true })
    setBusy(true)
    try {
      const data = await fetchQuota(controller.signal)
      if (!live.current || controller.signal.aborted) return
      setLoaded(true)
      if (Array.isArray(data.accounts)) setAccounts(data.accounts)
      const first = Array.isArray(data.accounts) ? data.accounts[0] : undefined
      if (first !== undefined) {
        setSyncedAt(first.syncedAt ?? Date.now())
        setStale(data.ok === false || (data.errors !== undefined && data.errors.length > 0))
      }
      setError(data.errors !== undefined && data.errors.length > 0 ? data.errors.join('；') : '')
    } catch (e) {
      if (live.current && !controller.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e))
        setStale(true)
      }
    } finally {
      external?.removeEventListener('abort', onAbort)
      if (inFlight.current === controller) inFlight.current = null
      if (live.current) setBusy(false)
    }
  }, [fetchQuota])

  // 只有选中的是千问时才拉取；切到别的 provider 时中止在途请求，
  // 不从别的 provider 的界面里发千问的额度请求。轮询只在上一轮结束后
  // 才发下一次，不会重叠。
  useEffect(() => {
    live.current = true
    if (!active) return undefined
    const current = ++round.current
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | undefined
    const controller = new AbortController()
    setAccounts(undefined)
    setSyncedAt(undefined)
    setStale(false)
    setError('')
    setLoaded(false)
    setBusy(false)
    void refresh(controller.signal).then(() => {
      if (cancelled || round.current !== current) return
      timer = setInterval(() => {
        if (round.current === current) void refresh(controller.signal)
      }, refreshIntervalMs)
    })
    return () => {
      cancelled = true
      controller.abort()
      if (inFlight.current !== null) {
        inFlight.current.abort()
        inFlight.current = null
      }
      if (timer !== undefined) clearInterval(timer)
      live.current = true
      setBusy(false)
    }
  }, [active, refresh, refreshIntervalMs])

  useEffect(() => () => {
    live.current = false
    inFlight.current?.abort()
    inFlight.current = null
  }, [])

  if (!active) return null

  const account = accounts?.[0]
  const remaining = account?.quota?.remaining
  const credits = account?.balance !== undefined ? `${account.balance.replace(/\s*credits?$/i, '')} 积分` : undefined
  const shown = typeof remaining === 'number' ? `${formatQuota(remaining)} 积分` : credits
  const label = shown ?? (busy ? text('quotaLoading') : loaded ? text('quotaNoBalance') : text('quotaUnavailable'))
  const detail = error !== '' ? `${stale ? text('quotaStale') : text('quotaFailed')}：${error}` : stale ? text('quotaStale') : ''
  const title = [
    shown !== undefined ? text('quotaTitle', { value: shown }) : label,
    account?.plan !== undefined ? text('quotaPlan', { plan: account.plan }) : '',
    syncedAt !== undefined ? `${text('quotaSynced')} ${new Date(syncedAt).toLocaleString()}` : '',
    detail,
  ].filter(Boolean).join('\n')

  return (
    <span style={styles.root} data-qwenwork-quota="true" aria-label={text('quotaAria', { value: label })}>
      <span style={styles.value} title={title}>
        <span aria-hidden="true" style={{ fontSize: 11 }}>✦</span>
        <span>{label}</span>
        {stale && <span title={title} aria-label={text('quotaStale')} style={{ fontSize: 10 }}>•</span>}
      </span>
      <button
        type="button"
        style={{ ...styles.refresh, opacity: busy ? 0.45 : 1 }}
        title={text('quotaRefresh')}
        aria-label={text('quotaRefresh')}
        aria-busy={busy}
        disabled={busy}
        onClick={() => void refresh()}
      >
        {busy ? '…' : '↻'}
      </button>
    </span>
  )
}

export default ComposerQuota
