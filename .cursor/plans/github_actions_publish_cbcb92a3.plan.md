---
name: GitHub Actions publish
overview: Replace local PAT/`vsce publish --oidc` with a GitHub Actions Trusted Publishing workflow that publishes this extension to the Visual Studio Marketplace using OIDC, triggered by `workflow_dispatch` or `v*` tags.
todos:
  - id: add-publish-workflow
    content: "Add .github/workflows/publish.yml for workflow_dispatch and v* tags, with id-token: write, unit tests, tag/version check, and vsce publish --oidc --no-yarn"
    status: pending
  - id: bump-vsce
    content: Bump @vscode/vsce to ^4.1.1, refresh package-lock.json, and add a publish:ci script
    status: pending
  - id: update-repo-docs
    content: Point repository/README URLs at CommanderPho/pho-vscode-jupyter-cell-tags and document OIDC GitHub Actions publishing in AGENTS.md
    status: pending
  - id: verify-local-package
    content: Run compile, unit tests, and vsce package --no-yarn; do not publish from the agent session
    status: pending
isProject: false
---

# Publish via GitHub Actions OIDC

Local `vsce publish --oidc` failed because Marketplace OIDC only works inside GitHub Actions. The repo currently has no publish workflow, leftover Microsoft [`azure-pipeline.stable.yml`](azure-pipeline.stable.yml), and `@vscode/vsce` `^3.9.2`. Trusted Publishing needs `@vscode/vsce` **4.1.0+** and Node 22+.

Canonical GitHub repo is **`CommanderPho/pho-vscode-jupyter-cell-tags`** (public, default branch `main`). The old `vscode-jupyter-cell-tags` URL still redirects. The Marketplace policy must use the current repo name.

This change sets up publishing. It does not publish a VSIX from the agent session.

## Workflow

Add [`.github/workflows/publish.yml`](.github/workflows/publish.yml):

- Triggers: `workflow_dispatch` and `push` tags `v*`
- Job permissions: `contents: read`, `id-token: write`
- Node from [`.nvmrc`](.nvmrc) (`23.9.0`)
- `npm ci`, `npm run test:unit`, then `npx vsce publish --oidc --no-yarn`
- `--no-yarn` matches [`package.json`](package.json) `"package"` because `packageManager` is Yarn
- On tag runs, fail if the tag is not `v` + `package.json` version
- No `VSCE_PAT` / Marketplace secret

`.github/` is already excluded by [`.vscodeignore`](.vscodeignore).

## Package and docs

- Bump `@vscode/vsce` to `^4.1.1` in [`package.json`](package.json) and refresh `package-lock.json`
- Add a CI-only script such as `"publish:ci": "vsce publish --oidc --no-yarn"`
- Point [`package.json`](package.json) `repository.url` and the README source link at `https://github.com/CommanderPho/pho-vscode-jupyter-cell-tags`
- Update [`AGENTS.md`](AGENTS.md): Marketplace publish is GitHub Actions OIDC; do not publish from an agent session; do not store PATs in the repo

Leave [`azure-pipeline.stable.yml`](azure-pipeline.stable.yml) in place. It is the Microsoft leftover and defaults `publishExtension` to false.

## One-time Marketplace setup (you)

After the workflow is on `main`, create a Trusted Publishing policy for publisher `phohale`:

- Repository owner: `CommanderPho`
- Repository: `pho-vscode-jupyter-cell-tags`
- Workflow: `publish.yml`
- Environment: leave empty

Then run the workflow from Actions, or push a `v*` tag that matches `package.json`. The public repo policy does not need the 48-hour private-repo activation window.

## Verify

- `npm run compile` and `npm run test:unit`
- `npx vsce package --no-yarn` still packages locally
- Confirm the workflow YAML has `id-token: write` and `vsce publish --oidc --no-yarn`
- Do not run Marketplace publish from this session

## Security note

`vsce publish --help` in the local terminal printed a Marketplace PAT as the default `--pat` value. Revoke that token in Azure DevOps / Marketplace after OIDC publishing works. Do not commit it or reuse it in GitHub secrets.
