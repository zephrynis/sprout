# Contributing to Sprout

Contributions are welcome. For anything larger than a small fix, please open an issue first to discuss the change, so nobody builds something that cannot be merged.

## Making a change

1. Fork the repository and create a branch for your change.
2. Set up a local environment by following the [development guide](docs/development.md).
3. Make your change. The [roadmap](TODO.md) shows what is built, what is not, and the known gaps.
4. Make sure `pnpm typecheck`, `pnpm lint` and `pnpm test` pass, and add API tests for backend changes. The web app has no automated tests yet, so check interface changes by hand in the running app.
5. Open a pull request that explains what changed and why.

## Reporting bugs and requesting features

Open an issue. For a bug, include what you did, what you expected and what happened instead.

Security problems are the exception: please report those privately, as described in the [security policy](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
