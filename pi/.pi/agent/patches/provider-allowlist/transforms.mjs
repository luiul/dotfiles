// Reviewed against Pi 1.10.0. Patch both the SDK modules and the shipped CLI/RPC chunks.
export const VERSION = '1.10.0';
export const PROVIDERS = ['ai-model-router', 'google-vertex'];
const allowed = 'new Set(["ai-model-router", "google-vertex"])';
const check = id => `if (!${allowed}.has(${id})) throw new Error("Provider is not supported by this setup: " + ${id});`;
const compactCheck = id => `if(!new Set(["ai-model-router","google-vertex"]).has(${id}))throw new Error("Provider is not supported by this setup: "+${id});`;
// Built-in extensions register optional providers during startup. Ignore excluded registrations without failing startup.
const skip = id => `if (!${allowed}.has(${id})) return;`;
const compactSkip = id => `if(!new Set(["ai-model-router","google-vertex"]).has(${id}))return;`;
export const replacements = {
  'dist/core/model-runtime.js': [
    ['        const providers = [\n            ...builtinProviderCatalog.builtinProviders(),\n            builtinProviderCatalog.googleAiUltraProvider(PI_GOOGLE_AI_ULTRA_CLIENT),\n        ].map((provider) => {', `        const providers = [\n            ...builtinProviderCatalog.builtinProviders(),\n            builtinProviderCatalog.googleAiUltraProvider(PI_GOOGLE_AI_ULTRA_CLIENT),\n        ].filter((provider) => ${allowed}.has(provider.id)).map((provider) => {`],
    ['    recomposeProvider(providerId) {\n', `    recomposeProvider(providerId) {\n        // Apply before composition, auth and refresh. Config, cache and extensions cannot restore excluded providers.\n        if (!${allowed}.has(providerId)) {\n            this.models.deleteProvider(providerId);\n            return undefined;\n        }\n`],
    ['    registerNativeProvider(provider) {\n', `    registerNativeProvider(provider) {\n        ${skip('provider.id')}\n`],
    ['    registerProvider(providerId, config) {\n', `    registerProvider(providerId, config) {\n        ${skip('providerId')}\n`],
    ['    registerVirtualModel(definition) {\n', `    registerVirtualModel(definition) {\n        ${skip('definition.provider')}\n`],
  ],
  'dist/core/agent-session.js': [
    ['this._scopedModels = config.scopedModels ?? [];', `this._scopedModels = (config.scopedModels ?? []).filter(({ model }) => ${allowed}.has(model.provider));`],
    ['this._scopedModels = scopedModels;', `this._scopedModels = scopedModels.filter(({ model }) => ${allowed}.has(model.provider));`],
  ],
  'dist/modes/interactive/components/model-selector.js': [
    ['this.scopedModels = scopedModels;', `this.scopedModels = scopedModels.filter(({ model }) => ${allowed}.has(model.provider));`],
  ],
  'dist/core/sdk.js': [
    ['export async function createAgentSession(options = {}) {\n', `export async function createAgentSession(options = {}) {\n    if (options.model) { ${check('options.model.provider')} }\n`],
  ],
  'dist/bundle/chunks/chunk-NNJPE6BD.js': [
    ['providers=[...builtinProviders(),googleAiUltraProvider(PI_GOOGLE_AI_ULTRA_CLIENT)].map(', 'providers=[...builtinProviders(),googleAiUltraProvider(PI_GOOGLE_AI_ULTRA_CLIENT)].filter(provider=>new Set(["ai-model-router","google-vertex"]).has(provider.id)).map('],
    ['recomposeProvider(providerId){let provider=', 'recomposeProvider(providerId){if(!new Set(["ai-model-router","google-vertex"]).has(providerId)){this.models.deleteProvider(providerId);return}let provider='],
    ['registerNativeProvider(provider){', `registerNativeProvider(provider){${compactSkip('provider.id')}`],
    ['registerProvider(providerId,config){', `registerProvider(providerId,config){${compactSkip('providerId')}`],
    ['registerVirtualModel(definition){', `registerVirtualModel(definition){${compactSkip('definition.provider')}`],
  ],
  'dist/bundle/chunks/chunk-A6IMDCBN.js': [
    ['this._scopedModels=config.scopedModels??[]', 'this._scopedModels=(config.scopedModels??[]).filter(({model})=>new Set(["ai-model-router","google-vertex"]).has(model.provider))'],
    ['this._scopedModels=scopedModels}', 'this._scopedModels=scopedModels.filter(({model})=>new Set(["ai-model-router","google-vertex"]).has(model.provider))}'],
    ['this.scopedModels=scopedModels,', 'this.scopedModels=scopedModels.filter(({model})=>new Set(["ai-model-router","google-vertex"]).has(model.provider)),'],
    ['async function createAgentSession(options={}){', `async function createAgentSession(options={}){if(options.model){${compactCheck('options.model.provider')}}`],
  ],
};
export function transform(source, edits, reverse = false) {
  for (const [before, after] of reverse ? [...edits].reverse() : edits) {
    const from = reverse ? after : before;
    const to = reverse ? before : after;
    if (source.split(from).length !== 2) throw new Error('Pi patch anchor is missing or ambiguous');
    source = source.replace(from, to);
  }
  return source;
}
export const launcherAnchor = 'exec "$pi_release_bin" "$@"';
export const launcherGuard = '# Refuse an unreviewed or replaced runtime before any model discovery.\nnode "$pi_agent_dir/patches/provider-allowlist/check.mjs" --package-dir "$pi_release_dir/node_modules/@earendil-works/pi-coding-agent" || exit $?\n' + launcherAnchor;
