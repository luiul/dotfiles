# Pi model discovery and selection

**TLDR:** [grove](https://github.com/luiul/grove) fetches and validates models, stores the results, and projects them into `models.json`. Pi's native `/model` selects them. The grove store is the single source of truth. Pi config in this repo is a projection.

## Canonical concepts

The [grove README](https://github.com/luiul/grove#vocabulary) defines the terms: source, discovery, store, entry, status, partition, probe, validation, refresh, projection, region map, curated config. Use those instead of "available". A listing is never proof that a call works; only a probe is. The full spec lives in https://github.com/luiul/grove/issues/1.

## Files and ownership

- `~/projects/personal/grove/store.json`: the incremental database, committed to the grove repo. A model once validated is never probed again.
- `pi/.pi/agent/models.json`: the projection grove writes (its live file is stowed). Grove owns only `providers["ai-model-router"].models`. Its migration cleanup removes `grove.bedrock` and obsolete `grove.generatedAt`; it preserves unrelated custom metadata. The dotfiles migration separately removes the retired provider overrides. Native Vertex overrides remain curated by hand. The maintained projection must not restore `providers["amazon-bedrock"]` or `grove.bedrock`.
- `~/.pi/agent/settings.json` is Pi's live file. `pi/.pi/agent/settings.json` is the tracked snapshot, not a Stow symlink. grove never touches either. Save defaults or scope in Pi, then copy the live file to the snapshot.
- `~/projects/personal/grove/overlay.json` holds curated per-model fields (display names, corrections) merged into the projection. It replaces the old hand-maintained `model-registry.json`, which is deleted.

The router uses `AI_MODEL_ROUTER_API_KEY` (environment or the gitignored `.env`). Native `google-vertex` uses Google credentials. Never commit resolved credentials. Pi has no dedicated AWS SSO refresh or region-switching extension.

## Supported providers

The managed Pi runtime permits only `ai-model-router` and native `google-vertex`. The version-checked patch filters providers before catalog refresh and registry composition. Config, cached catalogs, and provider extensions cannot restore another provider. Both picker scopes, exact model lookup, and runtime-backed workers use that registry. Explicit SDK model overrides for another provider are rejected. Excluded provider registrations are ignored before reading their config or running refresh hooks. This lets Pi's optional built-in extensions load without restoring their providers or failing startup.

Direct provider overrides, region maps, and shell helpers remain retired. Router routes keep their upstream metadata, regardless of the router's backing service. Historical sessions and spend records remain unchanged. An old saved provider selection falls back through Pi's normal model restoration, without deleting history. Shared AWS access and credentials are not changed.

The reviewed patch targets Pi 1.11.0, six source and bundled runtime files, and the managed launcher. The patched managed launcher checks those files before starting Pi. An unknown version or changed file blocks startup before model discovery. This detects a package reinstall only while the launcher guard remains installed. A core update can replace both the runtime and launcher, so a successful startup does not prove the policy is active. After an update, review compatibility, run `pi-providers-patch`, and verify with `node ~/dotfiles/scripts/patch-pi-providers.mjs --check`. A new Pi version needs new source review, hashes and tests; do not bypass a remaining guard to start it. Restart existing Pi sessions after deployment. `/reload` cannot replace core modules already loaded in memory.

Maintenance commands from this repo:

```sh
node scripts/patch-pi-providers.mjs --check
node scripts/patch-pi-providers.mjs --apply
node scripts/patch-pi-providers.mjs --restore
node --test scripts/test-pi-provider-allowlist.mjs
PI_PROVIDER_LIVE_TEST=1 node --test scripts/test-pi-provider-allowlist.mjs
zsh -f scripts/test-pi-resource-hooks.zsh
node scripts/test-retired-bedrock.mjs
```

The default runtime suite uses private files, a local HTTP server and a private Rex terminal. Put the installed Rex CLI on the test process's `PATH`. The optional `PI_PROVIDER_LIVE_TEST=1` check makes bounded router and native Vertex calls using read-only live auth and a private model config. It verifies a read-tool call and nonzero cache reads on a warm request for each provider. It does not write live settings or auth.

Keep Pi stopped during patch maintenance and do not overlap it with the managed updater. The patcher takes the managed updater's lock when it targets a managed release. It checks each file again before replacement, but this is not an atomic compare-and-swap against an unrelated editor. `--apply` checks all inputs and transformed syntax before writing. Approved hashes permit recovery from a recognized mixed state. Each file replacement is atomic; a process kill during a multi-file update can leave a partial patch and an explicit lock. Keep Pi stopped, inspect the affected files and lock, then recover through the maintenance command. Do not remove an unverified lock. Handled failures restore the bytes changed by that invocation. `--restore` returns the reviewed package and launcher bytes; it removes the provider policy, so use it only for an approved rollback.

The check covers the managed CLI, RPC entry point and SDK modules in the reviewed Pi installation. It is a setup policy, not a security sandbox. Other installations, low-level direct API clients, malicious trusted extensions and modified launcher paths are outside that boundary. The upstream package still ships other providers and reference docs; the patch does not erase third-party source or historical records. Tests do not change real auth or settings files.

Run `node scripts/test-retired-bedrock.mjs` after updating projections or model roles. It rejects retired config and helpers while checking that router and Vertex remain configured. The runtime suite separately checks exclusion before fetching and selection. Track the original implementation at https://github.com/luiul/dotfiles/issues/115 and Pi 1.8.0 compatibility at https://github.com/luiul/dotfiles/issues/119.

## History

Replaces orchard (too complicated: it re-probed everything on every sync) and the older Python `pi-model-sync`. Earlier decisions remain in https://github.com/luiul/dotfiles/issues/27 and https://github.com/luiul/orchard/issues/9.
