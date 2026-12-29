---
name: ship-website
description: >-
  Deploy or update the Inference Bridge website (inferencebridge.app) via the
  site-prod branch: sync after browser store releases go live, cherry-pick
  site-only updates between releases, verify Vercel deployments, or roll back
  premature feature claims. Use whenever the user asks to deploy the website,
  publish site changes, update inferencebridge.app, sync site-prod, or check
  what is live on the website.
---

# Ship Inference Bridge website (`inferencebridge.app`)

`inferencebridge.app` deploys from the `site-prod` branch on Vercel, **not** `main`.

- **`main`** deploys as an SSO-protected Vercel Preview so extension PRs can update `site/` alongside code (keeping `site/check.mjs` green) without advertising unreleased features publicly.
- **`site-prod`** must always reflect the latest **shipped** browser store release, because `site/build.mjs` reads `manifest.json`, `PRIVACY.md`, `src/providers/`, and `ui/compat-presets.js` directly from the checked-out commit.

## Choose the deployment path

1. **Post-release sync** (after store review approves `vX.Y.Z`):
   Bring `site-prod` up to the shipped tag `vX.Y.Z`. Confirm with the user that the targeted browser store(s) are actually live before publishing new capability claims.
   - Fast-forward if `site-prod` has no diverging commits (`git merge --ff-only vX.Y.Z`), and still inspect `git diff --stat vX.Y.Z` afterward (catches the case where `vX.Y.Z` was previously merged and reverted, leaving `git merge --ff-only` reporting `Already up to date.`).
   - If `site-prod` received cherry-picked site-only commits since the last sync, merge normally (`git merge --no-edit vX.Y.Z`) and inspect `git diff --stat vX.Y.Z`. Because tags are pushed before store submission, site fixes cherry-picked during store review sit on `origin/main` after `vX.Y.Z` and are missing from the tag. Do **not** drop them to force an empty diff: allow differences only from site-only cherry-picks whose source commits (recorded by `git cherry-pick -x`) sit on `origin/main` after `vX.Y.Z`.
2. **Site-only update between extension releases**:
   Land the site-only fix on `main` first (via PR) so future post-release syncs retain it. Inspect `git show --stat <sha>` to confirm it only touches `site/` (or shipped-version-accurate docs, with no unreleased extension code or capability flags), then cherry-pick it onto `site-prod` (`git cherry-pick -x <sha>`).
3. **Emergency restore / rollback**:
   If premature claims or a broken build went live on `inferencebridge.app`, either promote the last clean `site-prod` Vercel deployment or revert on `site-prod` and push. Note that Vercel's instant rollback only covers recent production candidates; promoting a known-good production deployment ID (`vercel promote` or `request_promote`) works even for older builds.
   - Promoting an earlier Vercel deployment restores `inferencebridge.app` immediately, but leaves the rolled-back commits at the tip of `origin/site-prod`. Follow up by reverting those commits on `site-prod` (or resetting with explicit user approval) so `origin/site-prod` matches what is live; otherwise a later cherry-pick could republish the premature commits, and a later sync of that release will report `Already up to date.` with nothing to push.
   - If you rolled back by reverting commits on `site-prod`, those commits stay in `site-prod`'s git ancestry — a later `git merge --ff-only vX.Y.Z` will say `Already up to date.` and merging a later tag will keep the revert active. Before syncing `vX.Y.Z` (or a later tag) once it goes live, undo the rollback revert first (`git revert <revert-sha>`) and verify `git diff --stat vX.Y.Z` matches the tag plus only intentional post-tag site cherry-picks.

## Workflow

Copy and track:

```
Website deploy progress:
- [ ] 1. Inspect site-prod vs main and confirm shipped store version
- [ ] 2. Update site-prod (sync tag vX.Y.Z or cherry-pick site-only commit)
- [ ] 3. Validate locally (npm --prefix site ci && npm --prefix site run check)
- [ ] 4. Push site-prod and switch back to main
- [ ] 5. Verify Vercel production deployment and live inferencebridge.app pages
```

### 1. Inspect state and confirm shipped version

```bash
git fetch origin
git rev-parse origin/site-prod
git log origin/site-prod..origin/main --oneline
git show origin/site-prod:manifest.json
git show origin/main:manifest.json
git describe --tags --abbrev=0 origin/main
```

Compare `git rev-parse origin/site-prod` against the currently live Vercel deployment's commit SHA (`list_aliases` + `get_deployment` for `inferencebridge.app`, or `vercel api /v13/deployments/inferencebridge.app` and read `meta.githubCommitSha`). If the live deployment commit differs from `origin/site-prod` (for example after an earlier Vercel promote rolled back traffic without updating `site-prod`):

- **Before a site-only cherry-pick:** revert the rolled-back commits on `site-prod` first (or reset with explicit user approval) so pushing does not republish premature claims.
- **For a post-release sync when `origin/site-prod` already contains `vX.Y.Z`:** `git merge` will report `Already up to date.` and `git push` will have nothing to push. Verify `site-prod` matches the shipped release (plus any intentional post-tag cherry-picks) and promote the `READY` Vercel deployment for the tip of `site-prod`.

Confirm with the user which stores are live for the version/features being published.

### 2. Update `site-prod`

```bash
git switch site-prod
git pull --ff-only origin site-prod
```

- **Post-release sync:**
  ```bash
  # First check if a prior rollback revert is in site-prod history; if so, undo it:
  git log vX.Y.Z..HEAD --oneline
  # git revert <revert-sha>

  # Fast-forward when site-prod has no diverging commits, or merge when cherry-picks exist:
  git merge --ff-only vX.Y.Z
  # git merge --no-edit vX.Y.Z

  # Always verify history and diff against the tag after either path:
  git log vX.Y.Z..HEAD --oneline
  git diff --stat vX.Y.Z
  ```
  Confirm `git diff --stat vX.Y.Z` is empty, or that any remaining differences come solely from post-tag site-only commits cherry-picked with `-x` whose source commits sit on `origin/main` after `vX.Y.Z`.
- **Site-only update between releases:**
  ```bash
  git show --stat <sha>
  git cherry-pick -x <sha>
  ```

### 3. Validate locally on `site-prod`

```bash
npm --prefix site ci
npm --prefix site run check
git diff origin/site-prod..HEAD --stat
# If live Vercel deployment differed from origin/site-prod in Step 1:
# git diff <live-sha>..HEAD --stat
```

Verify the built `manifest.json` version, provider cards, capability matrix, and setup guides match what users can actually install from the browser stores today.

### 4. Push `site-prod`

```bash
git push origin site-prod
git switch main
```

If `origin/site-prod` was already at the intended commit (for example after an earlier Vercel promote rolled back traffic without reverting `site-prod`), `git push` will not trigger a new build — promote the `READY` Vercel deployment for the tip of `site-prod` (or trigger a fresh production deploy) instead.

Always switch back to `main` after pushing so subsequent work does not land on `site-prod` by accident.

### 5. Verify live deployment

1. Confirm the Vercel deployment for `site-prod` reaches `READY` and `inferencebridge.app` (and `www.inferencebridge.app`) aliases the new deployment.
2. Fetch affected live pages and sibling `.md` routes (for example `https://inferencebridge.app/providers.md` and `https://inferencebridge.app/providers/<provider>.md`) and verify the expected version and capabilities appear with no unreleased features.

## Guardrails

- Never deploy `main` directly to production while unreleased extension features sit on `main`.
- Never force-push `site-prod` without explicit user approval.
- Always land site-only fixes on `main` as well as cherry-picking to `site-prod` so the next post-release sync does not drop them.
