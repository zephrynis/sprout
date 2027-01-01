/**
 * Whether a short text would become a huge page: things nested in each other without end, or a table
 * whose every row is filled up to a very wide head. Nobody writes these, except to make a page hang.
 */
export function isHostile(text: string) {
  if (/^(?:[ \t]*(?:>|[-*+][ \t]|\d{1,9}[.)][ \t])){50}/m.test(text) || /[*_~]{100}[^\s*_~]/.test(text)) return true
  const lines = text.split(/\r\n?|\n/)
  const widest = lines.reduce((most, line) => (/^[\s|:>*+-]+$/.test(line) ? Math.max(most, line.split('|').length) : most), 0)
  return widest > 20 && widest * lines.length > 20_000
}
