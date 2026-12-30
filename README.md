# dsh-mcp-cards

为 DeepSeek Harness（DSH）提供标准 **MCP Apps** 交互卡片渲染与会话上下文回写的插件（协议与 UI 层 fork 自 [sugarforever/dsh-mcp-apps](https://github.com/sugarforever/dsh-mcp-apps)），并内置详情页多服务器管理面板。

已在 **DSH 0.4.0-rc.1**（Web profile）完成端到端验证。

## 安装

这是一个声明了 `dsh.bundle` 的标准 DSH 组合包（同时包含 Host 与 Web Client 半包）。

- **从 npm 安装**（发布到 npm 后）：
  ```bash
  dsh plugin --profile web add dsh-mcp-cards
  ```
  或在 DSH 的 **插件 → 添加插件** 中输入 `dsh-mcp-cards` 安装。
- **从 GitHub Release 预构建包安装**：把仓库 Release 中的 `dsh-mcp-cards-<version>.tgz` 下载到本机后执行：
  ```bash
  dsh plugin --profile web add /path/to/dsh-mcp-cards-<version>.tgz
  ```
- **本地源码 link 开发**：
  ```bash
  pnpm install
  pnpm run build
  dsh plugin --profile web add link:$(pwd)
  ```

## 使用与管理

安装后插件在 **插件 → 我的** 列表中显示为 **“MCP Apps 卡片”**（包名 `dsh-mcp-cards`）。

### 在界面上新增和管理 MCP 服务器（推荐）

1. 打开 **插件 → 我的 → MCP Apps 卡片** 进入详情页。
2. 在 **MCP Apps 服务器** 面板中点击 **“+ 新增 MCP 服务器”**。
3. 填写：
   - 服务器标识（字母/数字/下划线/短横线，如 `my-server`；对应工具前缀 `mcp__<标识>__*`）；
   - 连接方式：`Streamable HTTP`（填 URL + 请求头，每行 `Key: Value`）或 `stdio`（填命令与参数）；
   - 是否立即启用。
4. 点击 **保存并生效**。插件通过 DSH 的 `configEditor` 将配置原子写入当前 profile 的 `cordis.patch.yml` 并热重载本插件行（行 id 为 `mcp-cards`），**无需重启 DSH**。保存后列表会显示连接状态、传输方式、鉴权方式、超时与工具数；展开可查看工具明细，未连接时显示失败原因并支持重试连接。

服务器声明 `tools.listChanged` 能力并发出工具变更通知时，插件会自动重新拉取工具列表并更新模型工具；已连接的服务器也可以在卡片上点击 **刷新工具** 手动刷新，无需停用再启用。

> 说明：DSH 连接器页自带的“添加 MCP 服务器”创建的是普通 `mcp-client`，只提供文本工具、不渲染卡片；需要卡片的 MCP 请在本插件详情页添加。每个服务器使用不同的 `serverName` 标识，并避免与已有 `mcp-client` 的 `serverName` 重复，以免工具前缀冲突。

### 在 `cordis.patch.yml` 中配置（可选）

所有服务器配置存放在 `mcp-cards` 行的 `config.servers` 映射中：

```yaml
- id: mcp-cards
  config:
    servers:
      my-server:
        transport: streamable-http
        enabled: true
        url: https://your-mcp-endpoint.example.com/mcp
        # headers 按目标 MCP 服务的要求填写，不需要鉴权时可省略
        headers:
          Authorization: Bearer <token>
        toolCallTimeoutMs: 60000
```

## 能力

- 自带 stdio / Streamable HTTP MCP 客户端连接（每个配置服务器一条连接），声明 `io.modelcontextprotocol/ui` 扩展。
- 保留工具定义 `resourceUri` 和结果 `_meta`（如 `viewUUID`）；结果 `_meta` 只进卡片展示层，不进模型可见文本。
- 官方 `AppBridge` + 沙箱 iframe 渲染，支持卡片内 `tools/call`（仅限 app-visible 工具）与 `resources/read`（仅限 `ui://`）。
- 提交信息回写：`ui/update-model-context` 经 `agent.inject()` 注入完整 `structuredContent` 参数到模型上下文（不作为用户气泡展示）；`ui/message` 经 `agent.followup()` 发送可见用户消息并触发后续生成。
- 兼容 `ui/initialize` 中旧版 `clientInfo` 字段。

## 开发

环境要求：Node.js `^22.19.0 || >=24.0.0`、pnpm。

```bash
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
```

## License

MIT © sugarforever, ligyff（详见 `LICENSE`）
