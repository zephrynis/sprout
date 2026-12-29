/** What an agent can read that must not run anything. The repository is hostile. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { reading } from '../tools/reading.ts'

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'sprout-reading-')))
after(() => rmSync(folder, { recursive: true, force: true }))
const root = join(folder, 'work')
const home = join(root, 'acme/app')
mkdirSync(join(home, 'src/inner'), { recursive: true })
writeFileSync(join(folder, 'secret'), 'secret-value')
writeFileSync(join(home, 'README.md'), 'one\ntwo\nthree\n')
writeFileSync(join(home, 'src/a.ts'), 'const Needle = 1\n')
writeFileSync(join(home, 'src/inner/ü.ts'), 'needle again\n')
writeFileSync(join(home, 'binary'), Buffer.from([1, 0, 2]))
writeFileSync(join(home, 'long'), `${'x'.repeat(99)}\n`.repeat(50))
writeFileSync(join(home, '.gitattributes'), '* diff=evil textconv=evil\n')
symlinkSync(join(folder, 'secret'), join(home, 'link'))
symlinkSync(folder, join(home, 'outside'))
symlinkSync('README.md', join(home, 'inside'))
const git = (...args: string[]) => execFileSync('git', args, { cwd: home })
git('init', '--quiet')
git('add', '.')

const { tools, read } = reading(root, home, 1000, process.env)
const output = (name: string, args: Record<string, unknown>) => {
  const outcome = read(name, args)
  assert.equal(outcome.exitCode, 0, outcome.output)
  return outcome.output
}

test('reads files with their line numbers, in parts', () => {
  assert.equal(output('read_file', { path: 'README.md' }), '1\tone\n2\ttwo\n3\tthree')
  assert.equal(output('read_file', { path: `${home}/inside`, from: 2, lines: 1 }), '2\ttwo\n[The file has 3 lines. Go on from 3.]')
  const long = output('read_file', { path: 'long' })
  assert.match(long, /\n\[The file has 50 lines\. Go on from 10\.\]$/)
  assert.ok(long.length < 1100)
  assert.equal(read('read_file', { path: 'binary' }).exitCode, 1)
})

test('finds files and text', () => {
  assert.deepEqual(output('find_files', { pattern: 'src/**/*.ts' }).split('\n'), ['src/a.ts', 'src/inner/ü.ts'])
  assert.deepEqual(output('search', { pattern: 'needle' }).split('\n'), ['src/inner/ü.ts:1:needle again'])
  assert.deepEqual(output('search', { pattern: 'needle|nothing', ignore_case: true, files: 'src/*.ts' }).split('\n'), ['src/a.ts:1:const Needle = 1'])
  assert.equal(output('search', { pattern: 'nowhere' }), 'Nothing was found.')
  assert.match(output('search', { pattern: 'x' }), /more lines\. Look for something narrower\.\]$/)
})

test('does not leave the folder, whatever is planted there', () => {
  for (const path of ['link', 'outside/secret', '../../../secret', join(folder, 'secret'), '/etc/passwd', '/proc/self/environ', 'missing', 'src']) {
    assert.deepEqual(read('read_file', { path }), { exitCode: 1, output: 'There is no such file.' }, path)
  }
  for (const given of ['outside', '/', folder, 'README.md']) for (const name of ['find_files', 'search']) assert.equal(read(name, { folder: given, pattern: 'secret' }).exitCode, 1, `${name} ${given}`)
  assert.ok(!output('search', { pattern: 'secret' }).includes('secret-value'))
})

test('takes nothing it is given for an option, and nothing of another kind', () => {
  assert.equal(output('search', { pattern: '--open-files-in-pager=touch' }), 'Nothing was found.')
  assert.equal(output('find_files', { pattern: '--help' }), 'Nothing was found.')
  assert.equal(output('search', { pattern: 'needle', files: '--no-index' }), 'Nothing was found.')
  for (const args of [{}, { pattern: 3 }, { pattern: 'x', context: 'x' }, { pattern: 'x', folder: 3 }, { pattern: '(' }]) assert.equal(read('search', args).exitCode, 1, JSON.stringify(args))
  assert.equal(read('read_file', { path: ['README.md'] }).exitCode, 1)
})

test('offers nothing that runs or changes something', () => {
  assert.deepEqual(tools.map(({ name }) => name), ['read_file', 'find_files', 'search'])
})
