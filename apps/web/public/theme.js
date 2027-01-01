// Runs before the first paint, so that the page never starts in another theme. src/lib/theme.ts saves what this reads.
try {
  const { theme, vars } = JSON.parse(localStorage.getItem('sprout.theme'))
  const root = document.documentElement
  root.dataset.theme = theme.type
  if (theme.colors) root.dataset.accent = 'theme'
  for (const name in vars) root.style.setProperty(name, vars[name])
} catch {}
