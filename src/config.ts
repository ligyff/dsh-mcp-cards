import Schema from '@deepseek-ai/schemastery'

export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/** One MCP Apps server entry inside the `servers` map (keyed by `serverName`). */
export interface ServerEntry {
  transport: 'stdio' | 'streamable-http'
  enabled: boolean
  url: string
  headers: Record<string, string>
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
  toolCallTimeoutMs: number
}

export interface ResolvedServerConfig extends ServerEntry {
  serverName: string
  failOnStartupError: boolean
}

export interface Config {
  servers: Record<string, ServerEntry>
  serverName: string
  transport: 'stdio' | 'streamable-http'
  url: string
  headers: Record<string, string>
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
  toolCallTimeoutMs: number
  failOnStartupError: boolean
}

const ServerEntrySchema = Schema.object({
  transport: Schema.union(['streamable-http', 'stdio']).default('streamable-http'),
  enabled: Schema.boolean().default(true),
  url: Schema.string().default(''),
  headers: Schema.dict(String).default({}),
  command: Schema.string().default(''),
  args: Schema.array(String).default([]),
  env: Schema.dict(String).default({}),
  cwd: Schema.string().default(''),
  toolCallTimeoutMs: Schema.number().min(1).default(60_000),
}) as Schema<unknown, ServerEntry>

export const ConfigSchema = Schema.object({
  servers: Schema.dict(ServerEntrySchema).default({}),
  serverName: Schema.string().default(''),
  transport: Schema.union(['streamable-http', 'stdio']).default('streamable-http'),
  url: Schema.string().default(''),
  headers: Schema.dict(String).default({}),
  command: Schema.string().default(''),
  args: Schema.array(String).default([]),
  env: Schema.dict(String).default({}),
  cwd: Schema.string().default(''),
  toolCallTimeoutMs: Schema.number().min(1).default(60_000),
  failOnStartupError: Schema.boolean().default(false),
}) as Schema<Partial<Config>, Config>

export const Config = ConfigSchema

/** Resolve the enabled/disabled server table, merging legacy top-level single-server fields when present. */
export function resolveServerConfigs(config: Config): Record<string, ResolvedServerConfig> {
  const servers: Record<string, ResolvedServerConfig> = {}
  for (const [key, entry] of Object.entries(config.servers ?? {})) {
    servers[key] = { ...entry, serverName: key, failOnStartupError: config.failOnStartupError }
  }
  if (config.serverName !== '' && servers[config.serverName] === undefined) {
    servers[config.serverName] = {
      serverName: config.serverName,
      transport: config.transport,
      enabled: true,
      url: config.url,
      headers: config.headers,
      command: config.command,
      args: config.args,
      env: config.env,
      cwd: config.cwd,
      toolCallTimeoutMs: config.toolCallTimeoutMs,
      failOnStartupError: config.failOnStartupError,
    }
  }
  return servers
}
