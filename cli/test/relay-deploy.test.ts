import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deployRelay, type Result, type Wrangler } from "../src/relay-deploy.ts";

const ID = "0123456789abcdef0123456789abcdef";
const ok = (value: unknown): Result => ({ code: 0, out: typeof value === "string" ? value : JSON.stringify(value), err: "" });
const bad = (err: string): Result => ({ code: 1, out: "", err });
const loggedIn = ok({ loggedIn: true, accounts: [{ id: ID, name: "Dana" }] });
const free = bad("[ERROR] A request failed.\n This Worker does not exist on your account. [code: 10007]");
const live = ok([{ created_on: "2026-01-02", versions: [{ version_id: "new" }] }, { created_on: "2026-01-01", versions: [{ version_id: "old" }] }]);
const blip = ok({ resources: { bindings: [{ name: "APK_URL" }, { name: "ROOMS", class_name: "Room" }] } });

/** Runs the command against scripted wrangler answers, keyed by the first word of the wrangler command. */
async function deploy(args: string[], answers: Record<string, Result>) {
  const calls: string[][] = [];
  const run: Wrangler = async (a) => {
    calls.push(a);
    const answer = answers[a[0]!];
    assert.ok(answer, `unexpected: wrangler ${a.join(" ")}`);
    return answer;
  };
  const dir = mkdtempSync(join(tmpdir(), "blip-test-"));
  const report = await deployRelay({ args, json: true, dir, signal: new AbortController().signal, log: () => {} }, run, 0);
  return { report, calls, next: report.next as Record<string, unknown> | undefined };
}

test("without a login, names the command for the person", async () => {
  const { report, next } = await deploy(["--yes"], { whoami: { ...ok({ loggedIn: false }), code: 1 } });
  assert.equal(report.status, "login_needed");
  assert.equal(next?.who, "person");
  assert.match(String(next?.command), /wrangler\S* login$/);
  assert.equal(next?.ask_first, true);
});

test("changes nothing without --yes", async () => {
  const { report, calls, next } = await deploy(["--name", "mine"], { whoami: loggedIn, deployments: free });
  assert.equal(report.status, "confirm");
  assert.equal(next?.command, "blip relay deploy --name mine --yes --json");
  assert.match(String(next?.tell), /create .*"mine".*"Dana"/);
  assert.ok(!calls.some(([c]) => c === "deploy"));
});

test("recognises its own relay by the newest version", async () => {
  const { report, calls, next } = await deploy([], { whoami: loggedIn, deployments: live, versions: blip });
  assert.equal(report.status, "confirm");
  assert.match(String(next?.tell), /update the relay/);
  assert.equal(calls.at(-1)?.[2], "new");
});

test("never touches another Worker with the same name", async () => {
  const other = ok({ resources: { bindings: [{ name: "APK_URL" }] } });
  const { report, calls, next } = await deploy(["--yes"], { whoami: loggedIn, deployments: live, versions: other });
  assert.equal(report.status, "name_taken");
  assert.equal(next?.command, "blip relay deploy --name <name> --json");
  assert.ok(!calls.some(([c]) => c === "deploy"));
});

test("stops if it cannot tell whether the name is free", async () => {
  const { report } = await deploy(["--yes"], { whoami: loggedIn, deployments: bad("[ERROR] Authentication error [code: 10000]") });
  assert.equal(report.status, "failed");
  assert.match(report.message, /10000/);
});

test("asks which account to use", async () => {
  const two = ok({ loggedIn: true, accounts: [{ id: ID, name: "Dana" }, { id: ID.replace("0", "f"), name: "Work" }] });
  const { report } = await deploy(["--yes"], { whoami: two });
  assert.equal(report.status, "choose_account");
  assert.equal((report.accounts as unknown[]).length, 2);
});

test("refuses unsafe arguments before running anything", async () => {
  for (const args of [["--name", "a b"], ["--name", "--yes"], ["--account", "x;y"], ["--force"]]) {
    const { report, calls } = await deploy(args, {});
    assert.equal(report.status, "usage", args.join(" "));
    assert.equal(calls.length, 0);
  }
});

test("on an old Node, asks before anything changes", async () => {
  const version = Object.getOwnPropertyDescriptor(process.versions, "node")!;
  Object.defineProperty(process.versions, "node", { ...version, value: "22.18.0" });
  try {
    const { report, calls, next } = await deploy(["--yes"], {});
    assert.equal(report.status, "old_node");
    assert.equal(next?.ask_first, true);
    assert.match(String(next?.tell), /22\.18\.0/);
    assert.doesNotMatch(String(next?.command), /relay deploy/); // or an agent would loop
    assert.equal(calls.length, 0);
  } finally {
    Object.defineProperty(process.versions, "node", version);
  }
});
