/** What every command needs: the platform, policy, store, secrets, config, and the model the person chose. */
import { Store } from "./activity/store.ts";
import { loadConfig, saveConfig, type Config } from "./config.ts";
import { disclosure, disclosureKey, hasAccepted } from "./disclosure.ts";
import { buildModel, parseModelSpec } from "./models/index.ts";
import { ModelError, type Model, type ProviderId } from "./models/types.ts";
import { dataDir, ensureDir } from "./paths.ts";
import { loadPolicy, type Policy } from "./policy.ts";
import { pickPlatform, type Platform } from "./platform/index.ts";
import { systemSecrets, type Secrets } from "./secrets.ts";

export type Ctx = { platform: Platform; policy: Policy; store: Store; secrets: Secrets; config: Config };

export async function context(): Promise<Ctx> {
  ensureDir(dataDir());
  const config = loadConfig();
  return { platform: await pickPlatform(), policy: loadPolicy(), store: new Store(), secrets: systemSecrets(), config };
}

export class NeedsDisclosure extends Error {
  readonly lines: string[];
  constructor(lines: string[]) { super(lines.join("\n")); this.lines = lines; }
}

/** The model for a task: the spec given, or the configured one, checked against the policy and the disclosure. */
export async function modelFor(ctx: Ctx, spec?: string | null): Promise<Model> {
  const { provider, model } = spec ? parseModelSpec(spec) : { provider: ctx.config.provider, model: undefined };
  if (ctx.policy.allowedProviders && !ctx.policy.allowedProviders.includes(provider)) {
    throw new ModelError(`Your policy allows only these providers: ${ctx.policy.allowedProviders.join(", ")}.`);
  }
  if (!hasAccepted(provider, ctx.config)) throw new NeedsDisclosure(disclosure(provider, ctx.config));
  return buildModel(provider, ctx.config, ctx.secrets, { model });
}

export function acceptDisclosure(ctx: Ctx, provider: ProviderId) {
  ctx.config.disclosures[disclosureKey(provider, ctx.config)] = new Date().toISOString();
  saveConfig(ctx.config);
}
