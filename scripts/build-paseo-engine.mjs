#!/usr/bin/env node
/**
 * Build the pure, zero-injection embedded Paseo Agent engine into
 * `lib/paseo-engine.mjs` directly from the pinned `@getpaseo/server` package
 * in `devDependencies`.
 *
 * Why build from `node_modules/@getpaseo/server` instead of checking Paseo
 * sources into git:
 *   1. Upgrading Paseo is literally bumping `@getpaseo/server` + `@getpaseo/protocol`
 *      in `package.json` and rebuilding — zero copied source trees to drift.
 *   2. Published users never install `@getpaseo/server`, so `node-pty`,
 *      `sherpa-onnx-node`, `@xterm/*`, `express`, `qrcode`, `@getpaseo/relay`,
 *      and Paseo's bundled skills never enter the published dependency tree.
 *   3. Hard forbidden-module assertions guarantee none of those subsystems or
 *      orchestration skills can ever sneak into `lib/paseo-engine.mjs`.
 */

import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'lib')
const OUT_FILE = join(OUT_DIR, 'paseo-engine.mjs')
const META_FILE = join(OUT_DIR, 'paseo-engine.meta.json')
const OPENCODE_OUT = join(OUT_DIR, 'opencode-bridge')
const ENTRY_FILE = join(ROOT, 'scripts/paseo-engine/entry.ts')

const SERVER_PKG_DIR = join(ROOT, 'node_modules/@getpaseo/server')
const SERVER_DIST_DIR = join(SERVER_PKG_DIR, 'dist/server')
const SERVER_INTERNAL_DIR = join(SERVER_DIST_DIR, 'server')
const BUILTIN_PLUGINS_DIR = join(SERVER_DIST_DIR, 'builtin-plugins')
const PROTOCOL_PKG_DIR = join(ROOT, 'node_modules/@getpaseo/protocol')
const PLUGIN_PKG_DIR = existsSync(join(SERVER_PKG_DIR, 'node_modules/@getpaseo/plugin'))
  ? join(SERVER_PKG_DIR, 'node_modules/@getpaseo/plugin')
  : join(ROOT, 'node_modules/@getpaseo/plugin')

/**
 * Only provider plugins are loaded — usage sources, tunnels (`cloudflared-tunnel`,
 * `tailscale-funnel`), and `worktree-include` are intentionally excluded.
 */
const BUILTIN_PROVIDER_PLUGINS = [
  'antigravity-provider',
  'fx-provider',
  'goose-provider',
  'hermes-provider',
  'hoplite-provider',
  'mistral-vibe-provider',
  'muse-provider',
]

/** Hard guard: if any of these ever enter the bundle graph, fail the build. */
const FORBIDDEN_MODULES = [
  'node-pty',
  'sherpa-onnx-node',
  '@xterm/',
  'qrcode',
  'bcryptjs',
  '@getpaseo/relay',
  '@getpaseo/client',
  'orchestration-skills',
  'websocket-server',
  'owner-ipc',
  'bootstrap.js',
  'terminal-worker',
  'cloudflared-tunnel',
  'tailscale-funnel',
  'worktree-include',
  'paseo-tools.js',
  '@silvia-odwyer/photon-node',
  'pino-pretty',
]

const FORBIDDEN_PACKAGE_NAMES = ['express']

/**
 * Runtime packages kept external (listed in `package.json` dependencies or
 * loaded natively by Node). Pure JS packages are bundled directly into
 * `lib/paseo-engine.mjs`.
 */
const EXTERNAL_PACKAGES = [
  '@anthropic-ai/claude-agent-sdk',
]

const requireFromServer = createRequire(join(SERVER_PKG_DIR, 'package.json'))
const { build } = requireFromServer('esbuild')

function isForbidden(specifier) {
  if (FORBIDDEN_MODULES.some((pattern) => specifier.includes(pattern))) return true
  return FORBIDDEN_PACKAGE_NAMES.some((name) => new RegExp(`(^|[/\\\\])${name}([/\\\\]|$)`).test(specifier))
}

function readJson(path) {
  return readFile(path, 'utf8').then((text) => JSON.parse(text))
}

async function copyOpencodeBridgeAssets() {
  const srcRoot = join(SERVER_INTERNAL_DIR, 'agent/providers/opencode')
  await rm(OPENCODE_OUT, { recursive: true, force: true })
  await mkdir(join(OPENCODE_OUT, 'v2'), { recursive: true })
  const assets = [
    ['bridge-plugin.bundle.mjs', 'bridge-plugin.bundle.mjs'],
    ['v2/bridge-plugin.bundle.mjs', 'v2/bridge-plugin.bundle.mjs'],
    ['v2/state.mjs', 'v2/state.mjs'],
  ]
  for (const [from, to] of assets) {
    const srcPath = join(srcRoot, from)
    if (!existsSync(srcPath)) {
      throw new Error(`Missing required OpenCode bridge asset: ${srcPath}`)
    }
    await cp(srcPath, join(OPENCODE_OUT, to))
  }
}

function makeEnginePlugin(paseoVersion) {
  const requireFromServer = createRequire(join(SERVER_PKG_DIR, 'package.json'))
  const daemonVersionSource = `
export class DaemonVersionResolutionError extends Error {}
export function resolveDaemonVersion() { return ${JSON.stringify(paseoVersion)}; }
export const PASEO_ENGINE_VERSION = ${JSON.stringify(paseoVersion)};
`
  const preprocessImageSource = `
import { sniffRasterMimeType } from ${JSON.stringify(join(SERVER_INTERNAL_DIR, 'agent/image-dimensions.js'))};
export const MAX_IMAGE_DIMENSION = 2000;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_SOURCE_PIXELS = 50000000;
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGES_PER_PROMPT = 100;
export class ImageTooLargeError extends Error {
  constructor(info) {
    super(info?.reason ?? 'image too large');
    this.name = 'ImageTooLargeError';
    this.mimeType = info?.mimeType ?? '';
    this.encodedBytes = info?.encodedBytes ?? 0;
    this.width = info?.dimensions?.width ?? null;
    this.height = info?.dimensions?.height ?? null;
  }
}
export class ImageDecodeError extends Error {
  constructor(info) {
    super('image decode failed', info?.cause ? { cause: info.cause } : undefined);
    this.name = 'ImageDecodeError';
    this.mimeType = info?.mimeType ?? '';
    this.width = info?.dimensions?.width ?? 0;
    this.height = info?.dimensions?.height ?? 0;
  }
}
export class TooManyImagesError extends Error {
  constructor(info) {
    super('too many images: ' + String(info?.count ?? ''));
    this.name = 'TooManyImagesError';
    this.count = info?.count ?? 0;
    this.limit = info?.limit ?? MAX_IMAGES_PER_PROMPT;
  }
}
/** MIME sniffing + byte/count guard only (native photon-node resizing is excluded). */
export async function preprocessImage({ image, limits }) {
  const bytes = Buffer.from(image.data, 'base64');
  const maxBytes = limits?.maxBytes ?? MAX_IMAGE_BYTES;
  const sniffed = sniffRasterMimeType(bytes);
  const mimeType = sniffed && sniffed !== image.mimeType ? sniffed : image.mimeType;
  if (bytes.byteLength > maxBytes) {
    throw new ImageTooLargeError({
      reason: 'image exceeds ' + Math.round(maxBytes / (1024 * 1024)) + ' MB limit (' + bytes.byteLength + ' bytes); compress or resize the image before sending',
      mimeType,
      encodedBytes: bytes.byteLength,
      dimensions: null,
    });
  }
  return mimeType !== image.mimeType ? { data: image.data, mimeType } : image;
}
export async function preprocessImages({ images, limits }) {
  if (!images || images.length === 0) return images;
  if (images.length > MAX_IMAGES_PER_PROMPT) throw new TooManyImagesError({ count: images.length, limit: MAX_IMAGES_PER_PROMPT });
  const out = [];
  for (const image of images) out.push(await preprocessImage({ image, limits }));
  return out;
}
`
  const paseoHomeSource = `
import os from 'node:os';
import path from 'node:path';
let isolatedHome;
export function setEmbeddedPaseoHome(dir) {
  isolatedHome = path.resolve(dir);
}
function expandHomeDir(input) {
  if (input.startsWith('~/')) return path.join(os.homedir(), input.slice(2));
  if (input === '~') return os.homedir();
  return input;
}
export function resolvePaseoHome(env = process.env) {
  if (isolatedHome) return isolatedHome;
  const raw = env.PASEO_HOME ?? '~/.paseo';
  return path.resolve(expandHomeDir(raw));
}
`
  const esbuildStubSource = `
export async function build() {
  throw new Error('runtime esbuild compilation is disabled in the embedded Paseo engine');
}
`
  const mcpServerStubSource = `
export function createPaseoMcpServer() {
  throw new Error('Paseo internal MCP server is disabled in the embedded engine');
}
export function createAgentMcpServer() {
  throw new Error('Paseo internal MCP server is disabled in the embedded engine');
}
`
  const providersVirtualSource = () => {
    const active = BUILTIN_PROVIDER_PLUGINS.filter((id) =>
      existsSync(join(BUILTIN_PLUGINS_DIR, id, 'index.server.ts')),
    )
    const imports = active
      .map((id, i) => `import contribute_${i} from ${JSON.stringify(join(BUILTIN_PLUGINS_DIR, id, 'index.server.ts'))};`)
      .join('\n')
    const entries = active.map((id, i) => `[${JSON.stringify(id)}, contribute_${i}]`).join(',\n  ')
    return `
${imports}
export const BUILTIN_PROVIDER_PLUGIN_IDS = ${JSON.stringify(active)};
export function loadBuiltinProviderRegistrations(logger) {
  const registrations = [];
  const entries = [
  ${entries}
  ];
  for (const [id, contribute] of entries) {
    try {
      contribute({
        registerProvider(registration) { registrations.push(registration); },
        registerUsageSource() { /* usage-source plugins are excluded */ },
        registerTunnel() { /* tunnel plugins are excluded */ },
        registerWorktreeInclude() { /* worktree plugins are excluded */ },
        onSessionOpen() {},
        onEvent() {},
        logger: logger.child({ module: 'provider-plugin', plugin: id }),
      });
    } catch (error) {
      logger.warn({ err: error, plugin: id }, 'failed to load built-in provider plugin');
    }
  }
  return registrations;
}
`
  }

  return {
    name: 'paseo-embedded-engine',
    setup(pluginBuild) {
      // Virtual modules owned by this builder.
      pluginBuild.onResolve({ filter: /^virtual:paseo-daemon-version$/ }, () => ({
        path: 'virtual:paseo-daemon-version',
        namespace: 'paseo-virtual',
      }))
      pluginBuild.onResolve({ filter: /^virtual:paseo-builtin-providers$/ }, () => ({
        path: 'virtual:paseo-builtin-providers',
        namespace: 'paseo-virtual',
      }))
      pluginBuild.onResolve({ filter: /^virtual:paseo-home-override$/ }, () => ({
        path: 'virtual:paseo-home-override',
        namespace: 'paseo-virtual',
      }))
      pluginBuild.onResolve({ filter: /^esbuild$/ }, () => ({
        path: 'virtual:esbuild-stub',
        namespace: 'paseo-virtual',
      }))

      pluginBuild.onLoad({ filter: /.*/, namespace: 'paseo-virtual' }, (args) => {
        if (args.path === 'virtual:paseo-daemon-version') return { contents: daemonVersionSource, loader: 'js' }
        if (args.path === 'virtual:paseo-builtin-providers') return { contents: providersVirtualSource(), loader: 'js', resolveDir: ROOT }
        if (args.path === 'virtual:paseo-home-override') return { contents: paseoHomeSource, loader: 'js' }
        if (args.path === 'virtual:preprocess-image') return { contents: preprocessImageSource, loader: 'js', resolveDir: ROOT }
        if (args.path === 'virtual:esbuild-stub') return { contents: esbuildStubSource, loader: 'js' }
        if (args.path === 'virtual:mcp-server-stub') return { contents: mcpServerStubSource, loader: 'js' }
        return undefined
      })

      // Map @paseo-internal/* -> node_modules/@getpaseo/server/dist/server/server/*
      pluginBuild.onResolve({ filter: /^@paseo-internal\// }, (args) => {
        const sub = args.path.slice('@paseo-internal/'.length)
        return { path: join(SERVER_INTERNAL_DIR, sub) }
      })

      // Map @paseo-utils/* -> node_modules/@getpaseo/server/dist/server/utils/*
      pluginBuild.onResolve({ filter: /^@paseo-utils\// }, (args) => {
        const sub = args.path.slice('@paseo-utils/'.length)
        return { path: join(SERVER_DIST_DIR, 'utils', sub) }
      })

      // Resolve nested @getpaseo/plugin package cleanly.
      pluginBuild.onResolve({ filter: /^@getpaseo\/plugin(\/|$)/ }, (args) => {
        try {
          return { path: requireFromServer.resolve(args.path) }
        } catch {
          const sub = args.path.slice('@getpaseo/plugin'.length)
          return { path: join(PLUGIN_PKG_DIR, 'dist', sub || 'index.js') }
        }
      })

      // Alias daemon-version and preprocess-image to clean stubs.
      pluginBuild.onResolve({ filter: /daemon-version(\.js)?$/ }, (args) => {
        if (args.importer.includes('@getpaseo/server') || args.importer.includes('paseo-engine')) {
          return { path: 'virtual:paseo-daemon-version', namespace: 'paseo-virtual' }
        }
        return undefined
      })
      pluginBuild.onResolve({ filter: /preprocess-image(\.js)?$/ }, (args) => {
        if (args.importer.includes('@getpaseo/server')) {
          return { path: 'virtual:preprocess-image', namespace: 'paseo-virtual' }
        }
        return undefined
      })
      pluginBuild.onResolve({ filter: /[/\\]mcp-server(\.js)?$/ }, (args) => {
        if (args.importer.includes('@getpaseo/server')) {
          return { path: 'virtual:mcp-server-stub', namespace: 'paseo-virtual' }
        }
        return undefined
      })
      pluginBuild.onResolve({ filter: /[/\\]paseo-home(\.js)?$/ }, (args) => {
        if (args.importer.includes('@getpaseo/server')) {
          return { path: 'virtual:paseo-home-override', namespace: 'paseo-virtual' }
        }
        return undefined
      })

      // Hard guard against forbidden subsystems or native packages.
      pluginBuild.onResolve({ filter: /.*/ }, (args) => {
        if (args.namespace === 'paseo-virtual') return undefined
        if (isForbidden(args.path)) {
          return {
            errors: [{
              text: `Forbidden module "${args.path}" reached from "${args.importer}" — excluded from embedded Paseo engine`,
            }],
          }
        }
        return undefined
      })

      // Ensure OpenCode bridge asset URLs resolve cleanly from lib/paseo-engine.mjs.
      pluginBuild.onLoad({ filter: /opencode[/\\]bridge\.js$/ }, async (args) => {
        const original = await readFile(args.path, 'utf8')
        const source = original
          .replace(
            'new URL(`${directory}bridge-plugin.bundle.mjs`, moduleUrl)',
            'new URL(`./opencode-bridge/${directory === "./v2/" ? "v2/" : ""}bridge-plugin.bundle.mjs`, moduleUrl)',
          )
          .replace(
            'new URL("./v2/state.mjs", import.meta.url)',
            'new URL("./opencode-bridge/v2/state.mjs", import.meta.url)',
          )
        if (source === original || !source.includes('./opencode-bridge/v2/state.mjs') || !source.includes('opencode-bridge/${directory')) {
          throw new Error(`Unexpected OpenCode bridge layout in ${args.path}; update scripts/build-paseo-engine.mjs URL rewrite`)
        }
        return { contents: source, loader: 'js' }
      })

      // Inject real Paseo version into ACP clientInfo (bundled layout has no adjacent package.json).
      pluginBuild.onLoad({ filter: /acp-internal[/\\]connection\.js$/ }, async (args) => {
        const original = await readFile(args.path, 'utf8')
        const target = 'return "0.0.0";'
        if (!original.includes(target)) {
          throw new Error(`Unexpected ACP connection version fallback in ${args.path}; update scripts/build-paseo-engine.mjs`)
        }
        return { contents: original.replace(target, `return ${JSON.stringify(paseoVersion)};`), loader: 'js' }
      })
    },
  }
}

async function main() {
  const serverPkg = await readJson(join(SERVER_PKG_DIR, 'package.json'))
  const protocolPkg = await readJson(join(PROTOCOL_PKG_DIR, 'package.json'))
  if (serverPkg.version !== protocolPkg.version) {
    throw new Error(
      `Paseo version mismatch: @getpaseo/server is ${serverPkg.version} but @getpaseo/protocol is ${protocolPkg.version}. Keep them pinned together.`,
    )
  }

  await mkdir(OUT_DIR, { recursive: true })
  await copyOpencodeBridgeAssets()

  const result = await build({
    entryPoints: [ENTRY_FILE],
    outfile: OUT_FILE,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    sourcemap: process.env.AAID_ENGINE_SOURCEMAP === '1',
    metafile: true,
    // Prefer @getpaseo/server's nested node_modules so Paseo's pinned deps win.
    nodePaths: [join(SERVER_PKG_DIR, 'node_modules'), join(ROOT, 'node_modules')],
    external: ['node:*', ...EXTERNAL_PACKAGES],
    banner: {
      js: 'import { createRequire as __aaidCreateRequire } from "node:module"; const require = __aaidCreateRequire(import.meta.url);',
    },
    plugins: [makeEnginePlugin(serverPkg.version)],
    logLevel: 'info',
  })

  // Double-check the resolved input graph as a second line of defense.
  const leaked = Object.keys(result.metafile.inputs).filter((input) => isForbidden(input))
  if (leaked.length > 0) {
    throw new Error(`Forbidden inputs leaked into paseo-engine.mjs:\n- ${leaked.join('\n- ')}`)
  }

  const info = await stat(OUT_FILE)
  const includedProviders = BUILTIN_PROVIDER_PLUGINS.filter((id) =>
    existsSync(join(BUILTIN_PLUGINS_DIR, id, 'index.server.ts')),
  )
  const topInputs = Object.entries(result.metafile.inputs)
    .map(([file, entry]) => ({ file, bytes: entry.bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 15)
  const meta = {
    paseoVersion: serverPkg.version,
    protocolVersion: protocolPkg.version,
    builtAt: new Date().toISOString(),
    bundleBytes: info.size,
    builtinPluginProviders: includedProviders,
    excludedModules: FORBIDDEN_MODULES,
    externalPackages: EXTERNAL_PACKAGES,
    topInputs,
  }
  await writeFile(META_FILE, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  console.log(
    `paseo-engine: built ${serverPkg.version} -> lib/paseo-engine.mjs (${info.size} bytes, ${includedProviders.length} plugin providers)`,
  )
}

await main()
