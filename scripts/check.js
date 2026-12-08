import { readdir, readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
let checked = 0
async function check(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', '.tmp', '.cache', 'coverage'].includes(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await check(path)
    else if (entry.name.endsWith('.js')) {
      const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' })
      if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr)
      checked += 1
    } else if (entry.name.endsWith('.json')) {
      JSON.parse(await readFile(path, 'utf8'))
      checked += 1
    }
  }
}
await check(root)
console.log(`Syntax and JSON checks passed (${checked} files).`)
