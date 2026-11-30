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

## Retired direct setup

Direct Bedrock provider overrides, region maps, and shell helpers are retired from this setup. Stock Pi can still recognize Bedrock through its built-in catalog and ambient AWS credentials. Removing local setup does not disable upstream support or change shared AWS access.

Run `node scripts/test-retired-bedrock.mjs` after updating projections or model roles. It rejects retired config and helpers while checking that router and Vertex remain configured. Historical spend and probe records remain unchanged.

## History

Replaces orchard (too complicated: it re-probed everything on every sync) and the older Python `pi-model-sync`. Earlier decisions remain in https://github.com/luiul/dotfiles/issues/27 and https://github.com/luiul/orchard/issues/9.
