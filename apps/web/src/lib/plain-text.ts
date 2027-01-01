/** More than any one-line snippet shows, so that a long text costs a list nothing. */
const ENOUGH = 1000

/**
 * Markdown as a single line of words, for places that show only the start of a text. It knows the
 * common symbols rather than all of Markdown: a real parser would weigh more than the lists that use
 * this. What it returns is text, never HTML.
 */
export function plainText(markdown: string) {
  // Code and escaped characters are set aside, so that symbols in them stay.
  const kept: string[] = []
  const keep = (text: string) => `\uE000${kept.push(text) - 1}\uE001`

  const lines: string[] = []
  let fence: string | null = null
  for (const line of markdown.slice(0, ENOUGH).replace(/[\uE000\uE001]/g, '').split(/\r?\n/)) {
    const mark = /^[\s>]*(`{3,}|~{3,})([^`]*)$/.exec(line)
    if (fence !== null) {
      if (mark && mark[1].startsWith(fence) && mark[2].trim() === '') fence = null
      else lines.push(keep(line))
    } else if (mark) {
      fence = mark[1]
    } else if (!/^(?:([-*_])(?:\s*\1){2,}|=+|[|:\s-]*-[|:\s-]*)$/.test(line.trim())) {
      // Not a rule, the underline of a heading or that of a table's head.
      const words = line.replace(/^\s*(?:(?:>|#{1,6}\s|[-*+]\s+\[[ xX]\]\s|[-*+]\s)\s*)+/, '')
      lines.push(/^\s*\|/.test(words) ? words.replace(/(?<!\\)\|/g, ' ') : words)
    }
  }

  let text = lines
    .join(' ')
    .replace(/\\([!-/:-@[-`{-~])|(?<!`)(`+)(?!`)(.+?)(?<!`)\2(?!`)/g, (_all, escaped?: string, _ticks?: string, code?: string) => keep(escaped ?? code!))
    .replace(/<!--.*?(?:-->|$)/g, '')
    .replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, (_all, address: string) => keep(address))
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/!\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, (_all, alt: string) => alt || 'Image')
    .replace(/\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    // The start of a text can end in the middle of one.
    .replace(/!?\[([^[\]]*)\]\([^()\s]*$/, '$1')
    .replace(/!\[([^[\]]*)$/, '$1')
    .replace(/&#x([0-9a-f]{1,5});/gi, (_all, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    // Underscores and stars in bare addresses are part of them.
    .replace(/\bhttps?:\/\/[^\s*]+/gi, (address) => keep(address))
  // From the inside out, as deep as anyone nests these.
  for (let depth = 0; depth < 3; depth++) {
    text = text
      .replace(/(\*{1,3})(?=[^\s*])([^*]*[^\s*])\1/g, '$2')
      .replace(/(?<![\p{L}\p{N}_])(_{1,3})(?=[^\s_])(.*?[^\s_])\1(?![\p{L}\p{N}_])/gu, '$2')
      .replace(/~~(?=[^\s~])([^~]*[^\s~])~~/g, '$1')
  }
  // What was set aside can hold more of the same: an escaped character inside an address.
  const restore = (part: string): string => part.replace(/\uE000(\d+)\uE001/g, (_all, index: string) => restore(kept[Number(index)]))
  return restore(text).replace(/\s+/g, ' ').trim()
}
