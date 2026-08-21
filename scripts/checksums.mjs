import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'

const root = resolve(process.argv[2] ?? 'release')
const output = resolve(root, 'SHA256SUMS')

const files = (await readdir(root, { withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => resolve(root, entry.name))
  .filter((path) => path !== output)
  .sort((left, right) => left.localeCompare(right, 'en'))

if (files.length === 0) throw new Error(`No release files found in ${root}`)

const resolved = await Promise.all(files.map(async (path) => {
  const digest = createHash('sha256').update(await readFile(path)).digest('hex')
  return `${digest}  ${relative(root, path).split(sep).join('/')}`
}))

await writeFile(output, `${resolved.join('\n')}\n`, 'utf8')
console.log(`Wrote ${resolved.length} checksums to ${output}`)
