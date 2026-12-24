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

This setup uses `ai-model-router` and native `google-vertex` through configuration (`models.json` and `settings.json`), with no runtime provider-allowlist patch. Unconfigured built-in providers (such as `amazon-bedrock`) can appear in `--list-models` and the all-models picker scope (Tab).

Direct provider overrides, region maps, and shell helpers remain retired. Router routes keep their upstream metadata, regardless of the router's backing service. Historical sessions and spend records remain unchanged. Shared AWS access and credentials are not changed.

Maintenance commands from this repo:

```sh
zsh -f scripts/test-pi-resource-hooks.zsh
node scripts/test-retired-bedrock.mjs
```

Run `node scripts/test-retired-bedrock.mjs` after updating projections or model roles. It checks retired config and helpers only (not runtime provider lists) and confirms that router and Vertex remain configured. Historical allowlist decisions remain in git history and in https://github.com/luiul/dotfiles/issues/115 and https://github.com/luiul/dotfiles/issues/119.

## History

Replaces orchard (too complicated: it re-probed everything on every sync) and the older Python `pi-model-sync`. Earlier decisions remain in https://github.com/luiul/dotfiles/issues/27 and https://github.com/luiul/orchard/issues/9.
