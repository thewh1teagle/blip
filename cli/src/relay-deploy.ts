// `blip relay deploy`: puts the relay on the person's own Cloudflare account. Not written yet.
//
// To implement it: deploy the files in RELAY_BUNDLE (relay/dist, copied by scripts/bundle-relay.mjs at pack time), then
// return `relayStep({ dir, url })` from steps.ts, which checks the new relay and saves it. Send progress to `log`
// (stderr); the report becomes the JSON line on stdout.
import { fileURLToPath } from "node:url";
import { nodeProblem, type Report } from "./steps.ts";

export const RELAY_BUNDLE = fileURLToPath(new URL("./relay", import.meta.url));

export interface DeployOptions {
  /** Arguments after "deploy", without --json. */
  args: string[];
  json: boolean;
  dir: string;
  signal: AbortSignal;
  log: (line: string) => void;
}

export async function deployRelay(_: DeployOptions): Promise<Report> {
  const problem = nodeProblem();
  if (problem) return { ok: false, status: "old_node", message: problem, exit: 3 };
  return { ok: false, status: "not_implemented", message: "blip relay deploy is not implemented yet", exit: 3 };
}
