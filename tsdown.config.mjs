/**
 * Browser half → `lib/client.js` (the `./client` export).
 *
 * DSH's client-modules runtime is a lazy CJS loader: the artifact registers
 * itself through `window.__ModuleLoader__.load({ id, factory })` instead of
 * shipping bare ESM. `require` answers the host's platform singletons, and
 * the platform table is now only the modules the bundle actually requires
 * (react, react/jsx-runtime, react-dom, react-dom/client,
 * @deepseek-ai/cordis, @deepseek-ai/dsh-client-ui-slots, zod), so those
 * stay external — bundling a second copy would duplicate React and break
 * hooks. DSH's own UI atoms are the one allowed UI dependency: the browser
 * half reaches them through `src/client/ui/dsh-ui.ts`, and that exact request
 * must stay external so the shell provides its copy. Store/dockkit packages
 * remain out of the external table (and out of the bundle).
 *
 * Everything else (our own modules, imported icon data, pure helpers) is
 * bundled inline. The bundle id must equal this package's name: the client
 * module registry keys manifests by package name.
 */
import { defineConfig } from 'tsdown'

const BUNDLE_ID = 'all-agents-in-dsh'

/** Host-provided platform singletons, resolved through the loader's `require`. */
const EXTERNAL = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives/client',
  'zod',
]

export default defineConfig({
  name: `${BUNDLE_ID}/client`,
  entry: { client: 'src/client/index.tsx' },
  outDir: 'lib',
  format: 'cjs',
  // `format: 'cjs'` implies a Node target, which would skip browser field
  // resolution; the loader runs this file in a browser, so say so explicitly.
  inputOptions: { platform: 'browser' },
  dts: false,
  sourcemap: true,
  clean: false,
  deps: {
    neverBundle: EXTERNAL,
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
  },
  outputOptions: {
    entryFileNames: 'client.js',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(BUNDLE_ID)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
  },
})
