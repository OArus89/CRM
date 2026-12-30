# Contributing

MotoService is built by its owner with AI coding agents, as [docs/agent-workflow.md](docs/agent-workflow.md) describes. Contributions from people are welcome too.

## Issues

- **Bugs and ideas:** open an issue from one of the templates.
- **Security problems:** report them privately, as [SECURITY.md](SECURITY.md) describes.
- **Business rules** come from the [product specification](docs/spec/README.md), in English. Its [Russian original](docs/spec/source/motoservice-prd-technical-spec-v1.md) is frozen, and wins if the two ever disagree. The owner decides the questions it leaves open ([architecture](docs/architecture.md) §19).

## Pull requests

- Discuss a larger change in an issue first.
- **Branch names:** `<type>/<issue>-<slug>`, for example `fix/42-work-order-total`.
- **Titles** follow Conventional Commits (`feat:`, `fix:`, `docs:` and so on). PRs are squash-merged, so the title becomes the commit message, and it decides the version bump.
- **Before opening one,** run `pnpm lint && pnpm typecheck && pnpm test`, plus the Gradle checks from the README when the app changes.
- **CI must pass.** A PR from a fork waits until a maintainer approves its CI run.
- **Rules:** [CLAUDE.md](CLAUDE.md) sums them up for agents and people alike. Among them:
  - UI text is in Russian, and only in the string catalogs; everything else is in English;
  - money is in kopecks, never floating point;
  - changes to `/api/v1` are additive only.
- **Data:** never commit secrets or real customer data. Test data is synthetic.

## License

By contributing, you agree that your contribution is licensed under the project's license, [AGPL-3.0-only](LICENSE).
