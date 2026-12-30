# MCP Apps 卡片

让支持 [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)（`_meta.ui.resourceUri`）的 MCP 服务器在 DSH 对话中以交互卡片形式呈现，并把卡片里的操作回写给模型或当前会话。

## 使用方式

1. 打开 **插件 → 我的 → MCP Apps 卡片** 进入详情页。
2. 在 **MCP Apps 服务器** 面板点击 **+ 新增 MCP 服务器**。
3. 填写服务器标识（如 `my-server`，模型工具前缀为 `mcp__my-server__*`）：
   - **Streamable HTTP**：填写服务 URL，以及可选的请求头（每行一个 `Key: Value`，如 `Authorization: Bearer <token>`）。
   - **stdio**：填写本地启动命令与参数。
4. 点击 **保存并生效**。配置通过 DSH 的 `configEditor` 写入当前 profile 的 `cordis.patch.yml` 并热重载，无需重启 DSH。

保存后列表会显示每个服务器的连接状态、暴露给模型的工具数与卡片数。服务器工具列表发生变化时，插件会在收到 `tools/list_changed` 通知后自动刷新；已连接的服务器也可点击 **刷新工具** 手动刷新，无需停用再启用。

## 工作原理

- 插件为每个启用的服务器建立独立 MCP 连接（stdio 或 Streamable HTTP），并在连接能力中声明 `io.modelcontextprotocol/ui`。
- 工具定义中的 `_meta.ui.resourceUri` 用于关联卡片资源；工具结果中的 `_meta` 只传给卡片展示层，不混入模型可见文本。
- 卡片渲染在带 CSP 的沙箱 iframe 中，基于官方 `AppBridge` 通信：
  - 卡片内 `tools/call` 仅允许调用声明为 app-visible 的工具；`resources/read` 仅允许读取 `ui://` 资源。
  - `ui/update-model-context` 把提交内容写入模型上下文（不弹出用户气泡）。
  - `ui/message` 作为一条可见的用户消息发送，并触发后续模型生成。

## 注意事项与限制

- 本插件自己维护 MCP 连接，**不要**把同一个 MCP 服务再配置到 DSH 内置的普通 MCP 客户端（连接器页），否则模型会看到重复工具（普通客户端也不渲染卡片）。
- 每个服务器的「服务器标识」必须唯一，且符合 `[A-Za-z0-9_-]{1,32}`。
- 请求头里的密钥保存在本机 profile 的 `cordis.patch.yml` 中，请自行保管该文件，不要提交到公开仓库。
- 仅支持 `streamable-http` 与 `stdio` 传输；`sse` 旧传输请改用 Streamable HTTP 端点。
- 安装命令与手动 YAML 配置示例见包内 `README.md`。
