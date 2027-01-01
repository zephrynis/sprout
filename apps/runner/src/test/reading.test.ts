/** What an agent can read that must not run anything. The repository is hostile. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
// Characters that take two places, so that a cut could fall into one.
const longLine = `lengthy ${'😀'.repeat(1200)} end`
writeFileSync(join(home, 'wide'), `first\n${longLine}\nlast\n`)
writeFileSync(join(home, '.gitattributes'), '* diff=evil textconv=evil\n')
symlinkSync(join(folder, 'secret'), join(home, 'link'))
symlinkSync(folder, join(home, 'outside'))
symlinkSync('README.md', join(home, 'inside'))
const git = (...args: string[]) => execFileSync('git', args, { cwd: home })
git('init', '--quiet')

// A folder laid out like a bare repository, all of it ordinary files. Its settings name a program, which git
// runs when it reads an index that asks for it.
const planted = join(home, 'planted')
const ran = join(folder, 'ran')
const program = join(home, 'program.sh')
writeFileSync(program, `#!/bin/sh\necho ran >> '${ran}'\nprintf 'token\\0/\\0'\n`)
chmodSync(program, 0o755)
const source = join(folder, 'source')
mkdirSync(source)
const inSource = (...args: string[]) => execFileSync('git', args, { cwd: source, stdio: 'pipe' })
inSource('init', '--quiet', '--template=')
writeFileSync(join(source, 'notes'), 'planted text\n')
inSource('add', '.')
inSource('config', 'core.fsmonitor', program)
inSource('update-index', '--fsmonitor')
inSource('config', 'core.bare', 'false')
inSource('config', 'core.worktree', planted)
cpSync(join(source, '.git'), planted, { recursive: true })
writeFileSync(join(planted, 'notes'), 'planted text\n')
// Git keeps no empty folders, and does not take this for a repository without them.
for (const name of ['objects', 'refs']) writeFileSync(join(planted, name, 'keep'), '')
rmSync(ran, { force: true })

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

test('says that a line is cut, and can go on in it', () => {
  let [read, character] = ['', 1]
  for (let part = 0; part < 10; part++) {
    const [line, ...notes] = output('read_file', { path: 'wide', from: 2, character }).split('\n')
    assert.ok(line.length <= 1000 && !/\p{Surrogate}/u.test(line))
    read += line.replace(/^2\t/, '')
    const next = /^\[Line 2 is cut here\. Its rest begins with from 2 and character (\d+)\.\]$/.exec(notes[0])
    if (!next) {
      assert.deepEqual(notes, ['3\tlast'])
      break
    }
    assert.deepEqual(notes.slice(1), ['[The file has 3 lines. Go on from 3.]'])
    character = Number(next[1])
  }
  assert.equal(read, longLine)
  assert.match(output('search', { pattern: 'lengthy' }), /\n\[This line is cut after \d+ characters\. Its file can be read in parts\.\]$/)
})

test('finds files and text', () => {
  assert.deepEqual(output('find_files', { pattern: 'src/**/*.ts' }).split('\n'), ['src/a.ts', 'src/inner/ü.ts'])
  assert.deepEqual(output('search', { pattern: 'needle' }).split('\n'), ['src/inner/ü.ts:1:needle again'])
  // From the folder that is asked about.
  assert.equal(output('find_files', { pattern: '**/*.ts', folder: 'src/inner' }), 'ü.ts')
  assert.equal(output('search', { pattern: 'needle', folder: join(home, 'src') }), 'inner/ü.ts:1:needle again')
  assert.deepEqual(output('search', { pattern: 'needle|nothing', ignore_case: true, files: 'src/*.ts' }).split('\n'), ['src/a.ts:1:const Needle = 1'])
  assert.equal(output('search', { pattern: 'nowhere' }), 'Nothing was found.')
  assert.match(output('search', { pattern: 'x' }), /more lines\. Look for something narrower\.\]$/)
})

test('does not leave the folder, whatever is planted there', () => {
  for (const path of ['link', 'outside/secret', '../../../secret', join(folder, 'secret'), '/etc/passwd', '/proc/self/environ', 'missing', 'src']) {
    assert.deepEqual(read('read_file', { path }), { exitCode: 1, output: 'There is no such file.' }, path)
  }
  for (const given of ['outside', '/', folder, root, 'README.md']) for (const name of ['find_files', 'search']) assert.equal(read(name, { folder: given, pattern: 'secret' }).exitCode, 1, `${name} ${given}`)
  assert.ok(!output('search', { pattern: 'secret' }).includes('secret-value'))
})

test('takes no folder of the repository for a repository of its own', () => {
  // The trap works: git falls for it when it looks for the repository itself.
  execFileSync('git', ['ls-files'], { cwd: planted, stdio: 'pipe' })
  assert.ok(existsSync(ran), 'nothing ran, so this shows nothing')
  rmSync(ran)
  const found = output('find_files', { folder: 'planted' })
  const matches = output('search', { folder: 'planted', pattern: 'planted text' })
  assert.ok(!existsSync(ran), 'a program of the repository ran')
  // It is a folder like any other.
  assert.ok(found.split('\n').includes('refs/keep'), found)
  assert.equal(matches, 'notes:1:planted text')
})

test('takes nothing it is given for an option, and nothing of another kind', () => {
  assert.equal(output('search', { pattern: '--open-files-in-pager=touch' }), 'Nothing was found.')
  assert.equal(output('find_files', { pattern: '--help' }), 'Nothing was found.')
  assert.equal(output('search', { pattern: 'needle', files: '--no-index' }), 'Nothing was found.')
  for (const args of [{}, { pattern: 3 }, { pattern: 'x', context: 'x' }, { pattern: 'x', folder: 3 }, { pattern: '(' }]) assert.equal(read('search', args).exitCode, 1, JSON.stringify(args))
  assert.equal(read('read_file', { path: ['README.md'] }).exitCode, 1)
  assert.equal(read('read_file', { path: 'README.md', character: '2' }).exitCode, 1)
})

test('offers nothing that runs or changes something', () => {
  assert.deepEqual(tools.map(({ name }) => name), ['read_file', 'find_files', 'search'])
})
