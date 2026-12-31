// Runs before `npm pack`: puts the built relay into dist/relay, so that `blip relay deploy` works from the package alone.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const relay = fileURLToPath(new URL("../../relay", import.meta.url));
const target = fileURLToPath(new URL("../dist/relay", import.meta.url));
// stdout belongs to npm: `npm pack --json` prints its result there.
const bun = (...args) => execFileSync("bun", args, { cwd: relay, stdio: ["ignore", 2, 2] });

bun("install", "--frozen-lockfile");
bun("run", "bundle");
if (!existsSync(`${relay}/dist`)) throw new Error("the relay bundle was not made");
cpSync(`${relay}/dist`, target, { recursive: true, filter: (file) => !file.endsWith(".map") });
