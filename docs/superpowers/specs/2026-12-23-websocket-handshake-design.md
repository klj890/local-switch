# WebSocket 握手与 Socket.IO Polling 诊断设计

## 范围

在 LocalSwitch 2.4.0 中补充 WebSocket 握手失败与 Socket.IO HTTP polling 诊断。包含 ws/wss 权限、协议与资源类型识别、网络错误、握手 HTTP 错误、等待提醒、四语展示、脱敏、权限撤销清理和真实 Chrome 测试。

不包含 WebSocket 关闭或消息帧、页面主世界注入、WebTransport、WebRTC、SSE 专门监听、CORS preflight、HTTP/2/3 帧、原始 TCP/UDP/DNS、普通 API HTTP 错误扩大采集或请求头采集。

## 数据模型

- `grants.origins` 与 manifest 可选网站权限增加 `ws://*/*`、`wss://*/*`。
- `siteHost()` 接受 `http:`、`https:`、`ws:`、`wss:`，继续排除回环、localhost、凭据不受支持页面等现有边界。
- `requestKind(url, type)` 在内部将 `type==='websocket'` 归一为 `websocket`；默认 Socket.IO endpoint `pathname==='/socket.io/'` 且 `transport=polling` 时归一为 `socketio`。其他类型保持原值。
- `responseFailure()` 仅对现有页面资源及新增 `websocket`、`socketio` 返回 HTTP 4xx/5xx 记录。普通 XHR/fetch 仍排除。
- `failureOf()` 使用同一分类，保留现有网络错误集合和 proxyError 标记。
- `start()` 只在新增协议分类时将 `resourceType` 写入 pending info，使等待提醒显示 WebSocket 或 Socket.IO；其他请求行为不变。
- 查询参数只允许用于当次 Socket.IO 分类，继续由 `requestInfo()` 删除，绝不写入会话、配置或日志。
- 新增 `resource_websocket` 和 `resource_socketio` 四语标签。

## 生命周期与安全

现有串行队列、40ms 写入合并、快照 flush、规则覆盖清理、关闭时 cancelWrites/finally clearAll、页面导航清理、32 域名/5 URL 上限和文档校验全部复用。新增协议不得绕过这些路径。

Socket.IO 的 HTTP 错误可以提示，但不默认勾选为代理建议，沿用现有 HTTP 错误选择策略。101 和其他低于 400 的响应不算失败。握手与 polling 网络错误是否代理仍由用户确认。

## 测试

新增 `tests/protocols.cjs` 与 `npm run test:protocols`，使用独立临时浏览器资料、本机 HTTP/WebSocket 服务和 `.test` 域名，覆盖：

- 101 成功握手不产生失败记录。
- WebSocket 服务端以 HTTP 500 拒绝握手；按 Chrome 实际暴露结果展示 HTTP 状态或通用握手错误。
- WebSocket 等待响应显示并在收到响应后清理。
- Socket.IO polling HTTP 500 显示 Socket.IO。
- 普通 `/api-missing` 的 HTTP 错误继续排除。
- 查询 token、sid 和凭据不进入会话记录。
- 关闭监控后清理记录并注销监听。

Node 单测覆盖 ws/wss URL、非法协议、HTTP 101、普通 XHR 排除、WebSocket/Socket.IO HTTP 错误、网络错误分类和查询脱敏。现有 52 个单测和 browser/diagnostics/loading/languages 四套回归必须全部通过。

## 文档与版本

Manifest 升级为 2.4.0。四份 README 说明握手与 polling 的覆盖范围及关闭/消息不覆盖边界；中英隐私声明增加 ws/wss 权限和相同会话脱敏策略，明确不读取消息帧、正文和请求头。没有新增请求头或消息内容权限说明。
