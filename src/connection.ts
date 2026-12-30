import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio'
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/app-bridge'
import type { ResolvedServerConfig } from './config.ts'
import type { ConnectedMcpClient } from './index.ts'

const IMPLEMENTATION = { name: 'dsh-mcp-cards', version: '0.1.2' }

export async function createMcpClient(
  config: ResolvedServerConfig,
  onToolsChanged?: () => void,
): Promise<ConnectedMcpClient> {
  const client = new Client(IMPLEMENTATION, {
    capabilities: {
      extensions: {
        'io.modelcontextprotocol/ui': {
          mimeTypes: [RESOURCE_MIME_TYPE],
        },
      },
    },
    ...(onToolsChanged === undefined ? {} : {
      listChanged: {
        tools: {
          autoRefresh: false,
          debounceMs: 300,
          onChanged: () => { onToolsChanged() },
        },
      },
    }),
  })
  const transport = config.transport === 'stdio'
    ? new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: { ...getDefaultEnvironment(), ...config.env },
        ...config.cwd === '' ? {} : { cwd: config.cwd },
      })
    : new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers },
      })

  try {
    await client.connect(transport)
  } catch (error) {
    await transport.close().catch(() => undefined)
    throw error
  }

  return {
    client: {
      listTools: (params, options) => client.listTools(params, options),
      listResources: params => client.listResources(params),
      readResource: params => client.readResource(params),
      callTool: (request, options) => client.callTool(request, options),
    },
    close: () => client.close(),
  }
}
