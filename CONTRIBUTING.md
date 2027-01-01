# Contributing to Sprout

Contributions are welcome. For anything larger than a small fix, please open an issue first to discuss the change, so nobody builds something that cannot be merged.

## Making a change

1. Fork the repository and create a branch for your change.
2. Set up a local environment by following the [development guide](docs/development.md).
3. Make your change. The [roadmap](https://plan.zephrynis.me/public/58c08d56-24b4-4ac3-a0b1-2013168c5c01) shows what is built, what is not, and the known gaps.
4. Make sure `pnpm typecheck`, `pnpm lint` and `pnpm test` pass, and add API tests for backend changes. The web app only has tests for issue list order and addresses, for how Markdown is rendered and for what happens when a code host refuses something, so check interface changes by hand in the running app.
5. Open a pull request that explains what changed and why.

## Changing the database

Sprout applies its own database migrations when it starts, so people upgrade by running the new version and nothing else. To keep that true, every schema change must follow these rules:

1. **Add a new migration; never edit one that has been merged.** A migration runs once per database. Editing an old one changes nothing for existing installs and leaves them different from new ones.
2. **Only add.** New tables and new columns are fine. A new column must be nullable or have a default, so rows that already exist stay valid.
3. **Do not rename or remove in the same release.** During an upgrade the previous version keeps running for a moment against the new schema, and would break. To rename or remove something, add the new shape first and remove the old one in a later release, once no released code uses it.
4. **Move existing data in the migration** when a change needs it (for example, filling a new column), so no one has to run anything by hand.
5. **Never make a migration depend on something outside the database**, such as an environment variable or a file.
6. **Do not count on the order of migrations from different branches.** New databases run them by the time in their name, and existing ones in the order they were merged. If yours needs one that was merged after you generated it, or replaces the same function or trigger, delete it and generate it again.

CI enforces the first rule, catches most breaches of the last, and tests every change by upgrading a database built by the previous version, with demo data in it. `pnpm --filter @sprout/api db:check` runs the same comparison locally. How to generate a migration is in the [development guide](docs/development.md#changing-the-database).

## Reporting bugs and requesting features

Open an issue. For a bug, include what you did, what you expected and what happened instead.

Security problems are the exception: please report those privately, as described in the [security policy](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
