# 变更日志

## 0.2.3 — 2026-12-19（本地增强）

- **输入框剩余额度读数**：会话选中千问办公的模型时，在模型选择器左侧显示当前账号剩余积分（如 `979.50 积分`，保留两位小数）。首次进入自动读取，每 5 分钟只读刷新一次，也可点 ↻ 立即刷新；失败时保留上次数值并标出缓存，不会显示成 0。其它 provider 下不渲染也不请求。
- **只读额度接口** `GET /api/qwenwork/quota`：复用 `AccountStore.sync` 读上游 `account-context`，只更新账号缓存里的套餐/额度/同步时间，不重拉模型目录、不改上下文偏好。
- **DeepSeek 思考强度**：2026-12-19 实测千问办公网关对 `deepseek-flash`（DeepSeek-V4.1-Flash）和 `deepseek-v4-pro` 接受 `parameters.reasoning_effort=low/high/max`，请求带上所选档位后返回 `reasoning_tokens`。上游目录的 `thinking_config` 仍为 `null`，因此只有这两个模型在目录无档位声明时补上经实测的 `low/high/max`；其它模型仍完全按上游目录，不猜档位。上游一旦声明 `thinking_config`，自动以声明为准。推理长度会随输出波动，不宣称档位带来固定倍率或其预算限制。
- `off`/`none` 不暴露：实测 Flash 对 `enable_thinking:false`、`reasoning_effort:none` 仍会思考；网关对 `off` 直接拒绝，不能把「不思考」当成可用档位。
- 测试：补充目录、出站参数及额度组件的回归用例。原 139 项与新增用例全部通过。

## 0.2.2 — 2026-12-17

补齐 0.2.0 之后未发布的改动，并跟到 DSH 0.3 的兼容范围。

- **同一 index 出现新 id 时拆成两个工具调用**（`src/adapter/stream.ts`，提交 `678940f`）。
  上游会把两个调用塞进同一个 index：第二个的参数接在第一个后面拼成 `{"a"}{"b"}`，
  JSON 解不出来，工具结果还会配错 id。照 magpie 0.2.65（plugins#930）的判据：
  只有「两个都非空的 id 不同」才算新调用，没带 id 的续帧仍是同一个调用在写。
  换槽时旧调用就地收口，block index 挂在槽上而不是用上游 index 反查。
  补三条回归测试，其中两条在改动前失败。
- **缓存命中率显示腰斩**（提交 `aff56f1`）：上游 `prompt_tokens` 含缓存，DSH 的
  `inputTokens` 只算未命中，原样透传会让缓存被计两次（实测 96% 显示成 49%）。
  改为 `promptTotal - cached`，并把 cached 夹在 promptTotal 以内。
- **兼容 DSH 0.3**（`package.json`）：`engines.dsh` 由 `>=0.2.0-rc.1 <0.3.0-0`
  放宽为 `>=0.2.0-rc.1 <0.4.0-0`，`@deepseek-ai/dsh-llm` peer 增加 `^0.3.0-rc.1`。
  此前 0.3 运行时会把插件判为不兼容而跳过加载。
- 版本 0.2.1 → 0.2.2；新增本 CHANGELOG 并纳入发布清单；README 补兼容说明与更新日志入口。
- 测试：139 项全过。
