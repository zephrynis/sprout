# Shared components

Folders here (`button/`, `dialog/`, `select/` and so on), `lib/`, `motion-tokens.ts` and most of `foundation.css` come from
the free, MIT-licensed components of [Arc](https://uiarc.dev); their notice is in [LICENSE](LICENSE). Keep them close to the
original so they stay easy to update: `npx shadcn add @uiarc/<name>` fetches one
(into `components/arc/`; move it here), and anything from Arc Pro must not be added.

Changed from the original: small buttons use the whole control radius (`button/button.module.css`), so that they match the
fields beside them. Menus and tooltips use the `--overlay` colours, tooltips wait longer, chosen segments and toggles are
neutral instead of blue, and the initials in avatars are centred on their capitals.

Single files are Sprout's own, built from those parts. Sprout's changes to the theme live in `src/index.css`.
