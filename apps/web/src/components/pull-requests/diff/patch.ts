/** Working with the changes of one file, as the host sends them: from the first `@@` line on. */
import { type FileDiffMetadata, processFile } from '@pierre/diffs'
import type { ChangedFile, Side } from '@/lib/api/pull-requests'

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/**
 * Prepares a file for the viewer. The patch is read under a plain name and the real one is put in
 * afterwards, so that nothing in a file's name can be taken for part of the patch.
 */
export function toFileDiff(file: ChangedFile): FileDiffMetadata | null {
  if (file.patch === null) return null
  const [from, to] = [file.status === 'added' ? '/dev/null' : 'a/file', file.status === 'removed' ? '/dev/null' : 'b/file']
  const mode = file.status === 'added' ? 'new file mode 100644\n' : file.status === 'removed' ? 'deleted file mode 100644\n' : ''
  const text = `diff --git a/file b/file\n${mode}--- ${from}\n+++ ${to}\n${file.patch}\n`
  const parsed = processFile(text, { cacheKey: file.hash, isGitDiff: true })
  if (!parsed) return null
  parsed.name = file.path
  if (file.previousPath) {
    parsed.prevName = file.previousPath
    parsed.type = 'rename-changed'
  }
  return parsed
}

/** Every line number that appears in the changes, in the old and the new version. */
export function linesIn(patch: string | null) {
  const lines: Record<Side, Set<number>> = { old: new Set(), new: new Set() }
  let [oldAt, newAt] = [0, 0]
  for (const text of patch?.split('\n') ?? []) {
    const hunk = HUNK.exec(text)
    if (hunk) {
      ;[oldAt, newAt] = [Number(hunk[1]), Number(hunk[3])]
      continue
    }
    if (text.startsWith('\\')) continue
    if (!text.startsWith('+')) lines.old.add(oldAt++)
    if (!text.startsWith('-')) lines.new.add(newAt++)
  }
  return lines
}

/**
 * Works out the old version of a file from the new one and the changes between them, which saves
 * asking for it. Throws if they do not fit together, rather than showing lines that never were.
 */
export function undoPatch(contents: string, patch: string): string {
  const hasEnd = contents.endsWith('\n')
  const lines = (hasEnd ? contents.slice(0, -1) : contents).split('\n')
  const old: string[] = []
  let at = 0
  let previous = ''
  let endsWithout: Record<Side, boolean> | null = null
  const take = () => {
    if (at >= lines.length) throw new Error('The changes do not fit the file.')
    return lines[at++]
  }
  for (const text of patch.split('\n')) {
    const hunk = HUNK.exec(text)
    if (hunk) {
      // A hunk without new lines names the line before it.
      const start = Number(hunk[3]) - (hunk[4] === '0' ? 0 : 1)
      while (at < start) old.push(take())
      continue
    }
    const [sign, line] = [text[0], text.slice(1)]
    if (sign === '\\') {
      endsWithout ??= { old: false, new: false }
      if (previous !== '+') endsWithout.old = true
      if (previous !== '-') endsWithout.new = true
      continue
    }
    previous = sign
    if (sign === '-') old.push(line)
    else if (take() !== line) throw new Error('The changes do not fit the file.')
    else if (sign !== '+') old.push(line)
  }
  while (at < lines.length) old.push(lines[at++])
  const oldHasEnd = endsWithout ? !endsWithout.old : hasEnd
  return old.join('\n') + (oldHasEnd && old.length > 0 ? '\n' : '')
}
