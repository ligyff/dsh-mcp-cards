import { defineConfig, type UserConfig } from 'tsdown'

const PLUGIN_ID = 'dsh-mcp-cards'

const CLIENT_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives/client',
  'zod',
] as const

export const clientBundleConfig: UserConfig = {
  entry: { client: 'src/client/index.tsx' },
  outDir: 'lib',
  format: ['cjs'],
  platform: 'browser',
  target: 'es2024',
  dts: false,
  clean: false,
  external: [...CLIENT_EXTERNALS],
  noExternal: (id: string) => (CLIENT_EXTERNALS as readonly string[]).includes(id) ? undefined : true,
  plugins: [{
    name: 'mcp-apps-zod-v4-alias',
    enforce: 'pre',
    resolveId(id: string) {
      // ext-apps imports zod/v4; DSH's shell seeds zod (which is v4) in its module table.
      if (id === 'zod/v4' || id.startsWith('zod/v4/')) return { id: 'zod', external: true }
      return null
    },
  }],
  outputOptions: {
    entryFileNames: 'client.js',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PLUGIN_ID)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
  },
}

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: true,
    clean: true,
    outExtensions: () => ({ dts: '.d.ts' }),
    deps: {
      neverBundle: [/^@deepseek-ai\//, /^@modelcontextprotocol\//],
    },
  },
  clientBundleConfig,
] satisfies UserConfig[])
