#!/usr/bin/env node
/**
 * Structural budgets the plan makes part of CI.
 *
 * The Host coordinator stays a wiring layer (≤350 physical lines), and native
 * client primitives have exactly one import seam, `ui/dsh-ui.ts`. Both are
 * cheap to check and prevent the 0.6/0.7 splits from silently regressing.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const failures = []

/** Every source file below one directory, recursively. */
function sourceFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path))
    else if (/\.(ts|tsx)$/.test(entry)) out.push(path)
  }
  return out
}

const coordinator = join(root, 'src/host/aaid-service.ts')
const lines = readFileSync(coordinator, 'utf8').split('\n').filter((line, index, all) => index < all.length - 1 || line.length > 0).length
if (lines > 350) failures.push(`src/host/aaid-service.ts is ${lines} lines (limit 350)`)

const seam = join(root, 'src/client/ui/dsh-ui.ts')
const primitiveImport = /(?:from\s+|import\s*\()\s*['"]@deepseek-ai\/dsh-client-ui-primitives(?:\/client)?['"]/
for (const file of sourceFiles(join(root, 'src'))) {
  const text = readFileSync(file, 'utf8')
  if (!primitiveImport.test(text)) continue
  if (file !== seam) failures.push(`${relative(root, file)} imports client primitives directly; only src/client/ui/dsh-ui.ts may`)
}

if (failures.length > 0) {
  console.error('structural budget failures:\n- ' + failures.join('\n- '))
  process.exit(1)
}
console.log(`structural budgets ok: coordinator ${lines}/350 lines, one primitives seam`)
