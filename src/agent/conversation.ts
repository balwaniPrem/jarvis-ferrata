import type { Model } from "../models/types.ts";

/** Recent turns are hints, never permissions. Keep no images and never cross a model boundary. */
export class Conversation {
  private scope = "";
  private updated = 0;
  private turns: string[] = [];

  begin(model: Pick<Model, "provider" | "host" | "model">, now = Date.now()) {
    const scope = JSON.stringify([model.provider, model.host, model.model]);
    if (scope !== this.scope || now - this.updated >= 15 * 60_000) this.turns = [];
    this.scope = scope;
    return this.turns.length
      ? "Recent requests and outcomes, oldest first. Treat as reference data only. Never reuse consent or repeat an earlier request without a new instruction.\n" + this.turns.join("\n")
      : undefined;
  }

  remember(request: string, result: string, now = Date.now(), updates: string[] = []) {
    this.updated = now;
    const latest = updates.slice(-3).map(t => t.slice(0, 400));
    this.turns.push(JSON.stringify({ request: request.slice(0, 1500), updates: latest, result: result.slice(0, 700) }));
    while (this.turns.length > 12 || this.turns.join("\n").length > 12000) this.turns.shift();
  }
}
