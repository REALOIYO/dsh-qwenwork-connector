/**
 * 0.2.3 本地增强的回归测试：
 *   - DeepSeek 思考档位只给经 gateway 实测确认的两个模型，其余目录不动
 *   - 选中的档位真实进入出站 parameters
 *   - 额度读数只对千问办公的选中 provider 发请求，刷新/失败/切走都正确
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseModelListing, type ModelEntry } from '../src/adapter/catalog.ts'
import { buildBody } from '../src/adapter/body.ts'
import type { Task } from '../src/adapter/session.ts'
import { AccountStore } from '../src/adapter/auth.ts'
import { QwenWorkAdapter } from '../src/adapter/qwenwork.ts'
import { apply } from '../src/index.ts'
import { selectedProviderOf, formatQuota, QUOTA_REFRESH_MS } from '../src/client/quota.ts'

const task: Task = { id: 'task', begin: 1700000000000, answered: false, name: 'test', used: 0 }

function modelsFrom(list: unknown[]): ModelEntry[] {
  return parseModelListing({ qwork: list })
}

test('DeepSeek：上游未声明档位时，两个经实测的模型提供 low/high/max', () => {
  const models = modelsFrom([
    { key: 'deepseek-flash', is_reasoning: true, thinking_config: null },
    { key: 'deepseek-v4-pro', is_reasoning: true, thinking_config: null },
  ])
  for (const m of models) {
    assert.deepEqual(m.efforts, ['low', 'high', 'max'], `${m.key} 应有实测阶梯`)
    assert.equal(m.defaultEffort, undefined, '不冒充上游声明了默认档')
  }
})

test('只覆盖确认过的 key：其它模型不猜档位，包括未声明的 DeepSeek 名字', () => {
  const models = modelsFrom([
    { key: 'flash', is_reasoning: true, thinking_config: null },
    { key: 'pro', is_reasoning: true, thinking_config: null },
    { key: 'deepseek-v4.1-flash', is_reasoning: true, thinking_config: null },
    { key: 'qwen4-max', is_reasoning: true, thinking_config: null },
    { key: 'glm-5.4', is_reasoning: true, thinking_config: null },
    { key: 'deepseek-v4-pro', is_reasoning: false, thinking_config: null },
  ])
  for (const m of models) assert.deepEqual(m.efforts, [], `${m.key} 不应被登记档位`)
})

test('上游一旦声明 thinking_config，优先于实测阶梯', () => {
  const [m] = modelsFrom([
    {
      key: 'deepseek-flash', is_reasoning: true,
      thinking_config: { enabled: { efforts: { low: {}, medium: { is_default: true }, high: {} } } },
    },
  ])
  assert.ok(m)
  assert.deepEqual(m.efforts, ['low', 'medium', 'high'])
  assert.equal(m.defaultEffort, 'medium')
})

test('出站参数：所选 low/high/max 原样发送，默认不带 reasoning_effort，小标题预算不强加档位', () => {
  const [flash] = modelsFrom([{ key: 'deepseek-flash', is_reasoning: true, thinking_config: null }])
  assert.ok(flash)
  const call = (extra: Record<string, unknown>): Record<string, unknown> => {
    const b = buildBody({ messages: [{ role: 'user', content: 'x' }], maxTokens: 32000, ...extra }, flash, 's', 'r', task)
    return b.parameters as Record<string, unknown>
  }
  for (const level of ['low', 'high', 'max']) {
    const p = call({ reasoningEffort: level })
    assert.equal(p.reasoning_effort, level)
    assert.equal(p.enable_thinking, true)
  }
  assert.equal('reasoning_effort' in call({}), false, '默认不伪造档位')
  const title = call({ maxTokens: 256 })
  assert.equal(title.enable_thinking, false)
  assert.equal('reasoning_effort' in title, false)
})

test('目录 → resolveModel → prepareCall：DeepSeek 档位如实交给宿主，其它模型保持无档位', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qw-effort-resolve-'))
  const store = new AccountStore(dir)
  await store.upsert({ uid: 'u1', access: 'tok', refresh: 'r', machineId: 'm', label: 'A' })
  const listing = { qwork: [
    { key: 'deepseek-flash', is_reasoning: true, thinking_config: null, max_input_tokens: 1000000 },
    { key: 'deepseek-v4-pro', is_reasoning: true, thinking_config: null, max_input_tokens: 1000000 },
    { key: 'qwen3.8-max-preview', is_reasoning: true, thinking_config: null, max_input_tokens: 1000000 },
  ] }
  const server: Server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(listing))
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  try {
    const adapter = new QwenWorkAdapter({ store, gateway: `http://127.0.0.1:${port}` })
    await adapter.refreshModels(true)
    const flash = adapter.resolveModel('qwenwork', 'deepseek-flash')
    assert.equal(flash.reasoning?.defaultEffort, undefined, '没有凭据就不伪造上游默认档')
    assert.deepEqual(flash.reasoning?.efforts.map(e => e.id), ['low', 'high', 'max'])
    assert.equal(flash.reasoning?.efforts[0]?.name, '低')
    const pro = adapter.resolveModel('qwenwork', 'deepseek-v4-pro')
    assert.deepEqual(pro.reasoning?.efforts.map(e => e.id), ['low', 'high', 'max'])
    const qwen = adapter.resolveModel('qwenwork', 'qwen3.8-max-preview')
    assert.equal(qwen.reasoning, undefined, '未声明的其它模型不能伪造档位')
    const prepared = await adapter.prepareCall('qwenwork', 'deepseek-flash')
    assert.deepEqual(prepared.model.reasoning?.efforts.map(e => e.id), ['low', 'high', 'max'])
    assert.equal(typeof prepared.stream, 'function')
  } finally {
    await new Promise<void>(r => server.close(() => r()))
  }
})

test('额度格式化与 provider 归属', () => {
  assert.equal(formatQuota(979.4953), '979.50')
  assert.equal(formatQuota(1234.5), '1,234.50')
  assert.equal(formatQuota(Number.NaN), '—')
  assert.equal(selectedProviderOf({ next: { provider: 'qwenwork' }, lastUsed: { provider: 'workbuddy' } }), 'qwenwork')
  assert.equal(selectedProviderOf({ lastUsed: { provider: 'qwenwork' } }), 'qwenwork')
  assert.equal(selectedProviderOf({ next: { provider: 'workbuddy' }, lastUsed: { provider: 'qwenwork' } }), 'workbuddy')
  assert.equal(selectedProviderOf({ next: { provider: '' } }), undefined)
  assert.equal(selectedProviderOf(undefined), undefined)
  assert.equal(QUOTA_REFRESH_MS, 300000)
})

test('GET /api/qwenwork/quota 只读刷新额度且不丢凭据、不改偏好/模型目录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qw-quota-'))
  const store = new AccountStore(dir)
  await store.upsert({ uid: 'u1', access: 'secret-access', refresh: 'secret-refresh', machineId: 'm1', label: 'acct', plan: '旧套餐', balance: '12.00 credits', syncedAt: 1 })
  const before = await readFile(join(dir, 'accounts.json'), 'utf8')
  const seen: string[] = []
  const server: Server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: { user: { id: 'u1', name: '测试' }, plan: { name: '个人基础版', next_due_date: '2027-01-18T00:00:00Z' }, quota: { remaining: 979.4953, exceeded: false } } }))
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  let registered: Record<string, unknown> | undefined
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    llm: { registerAdapter: () => () => {} }, emit() {}, effect() {},
    inject(deps: string[], fn: (c: unknown) => unknown) {
      if (deps.includes('connection')) fn({ connection: { fetch: { register: (route: Record<string, unknown>) => { if (route.path === '/api/qwenwork/quota') registered = route; return () => {} } } } })
    },
  }
  try {
    apply(ctx as never, { dataDir: dir, gateway: `http://127.0.0.1:${port}` })
    assert.ok(registered, '应注册 quota 路由')
    const handler = registered.fetch as (req: Request) => Promise<Response>
    // apply 的后台启动任务可能读一次目录；清空记录后单看 quota 路由访问了哪些上游路径。
    await new Promise(r => setTimeout(r, 80))
    seen.length = 0
    const res = await handler(new Request('http://local/api/qwenwork/quota'))
    const body = await res.json() as { ok: boolean; accounts: Array<Record<string, unknown>>; errors: string[] }
    assert.equal(res.status, 200)
    assert.equal(body.ok, true)
    assert.deepEqual(body.errors, [])
    assert.equal(body.accounts.length, 1)
    assert.equal(body.accounts[0]!.balance, '979.50 credits')
    assert.equal(body.accounts[0]!.plan, '个人基础版')
    assert.equal((body.accounts[0]!.quota as { remaining: number }).remaining, 979.4953)
    assert.ok((body.accounts[0]!.syncedAt as number) > 1)
    assert.equal(JSON.stringify(body).includes('secret-'), false, '不应泄露 token')
    assert.deepEqual(seen, ['GET /api/v1/adapter/user/account-context?include=user,plan,quota'], '只读接口不能重拉模型目录')
    const after = JSON.parse(await readFile(join(dir, 'accounts.json'), 'utf8'))
    assert.equal(after.accounts[0].access, 'secret-access')
    assert.equal(after.accounts[0].refresh, 'secret-refresh')
    assert.equal(after.accounts[0].quota.remaining, 979.4953)
    assert.ok(before.includes('旧套餐'))
    // 宿主缓存里的旧余额必须被这次只读同步覆盖。
    assert.equal(after.accounts[0].balance, '979.50 credits')
  } finally {
    await new Promise<void>(r => server.close(() => r()))
  }
})
