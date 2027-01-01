# Contributing

Write commit messages and pull request titles in English using [Conventional Commits](https://www.conventionalcommits.org/). Use `type(scope): subject`; the scope and breaking-change `!` are optional. The subject must not be empty.

Commit examples:

- `feat(auth): add token inspection`
- `fix: correct expiry display`

Pull request title examples:

- `docs: clarify the learning guide`
- `refactor(protocol)!: remove legacy trace format`

## Checks

Pull requests check the title, every commit message, and the code; pushes to `main` run the same checks except the title. A single ESLint warning fails. Install dependencies with `npm ci`, then run every check locally (tests, lint, types, format, design file and build):

```sh
npm run check
```

Workflow files are checked with `uvx --from actionlint-py==1.7.12.25 actionlint` (needs [uv](https://docs.astral.sh/uv/)).

To check a commit message before committing:

```sh
printf '%s\n' 'docs: clarify the learning guide' | npx --yes --package @commitlint/cli@21.3.0 --package @commitlint/config-conventional@21.3.0 commitlint
```

Optionally install the repository hooks with `npx --yes lefthook@2.3.3 install`. On commit they check the message, format the staged files with Prettier, and run ESLint, types, the design file lint and actionlint on the matching changes. On push they run lint, format, types, design file lint and actionlint on the whole repository. Git hooks are shared across worktrees.

See the [README](README.md) for other setup and verification commands.

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md) and see the [Security Policy](SECURITY.md) for reporting vulnerabilities.

## Releases

Update the version, then add the new changelog entry with the following command (without `-r 0`):

```sh
printf '{"version":"%s"}\n' '<version>' > "$TMPDIR/version.json"
npx --yes --package conventional-changelog@8.1.3 --package conventional-changelog-conventionalcommits@10.4.3 \
  conventional-changelog -p conventionalcommits -c "$TMPDIR/version.json"
```

Merge the changes, then run `gh release create v<version> --generate-notes`.
