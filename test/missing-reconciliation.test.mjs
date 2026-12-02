import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rename, unlink, readFile, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { scanCodex, priceReport } from "../src/core.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const rootStamp = "2026-12-01T";
const row = (type, payload, stamp = rootStamp + "11:00:00Z") =>
  JSON.stringify({ timestamp: stamp, type, payload }) + "\n";
function rollout(sessionId, calls, model = "gpt-test") {
  return row("session_meta", { id: sessionId, cwd: "/work/local" }) +
    row("turn_context", { model }) +
    calls.map(({ time, input, cached, output }) =>
      row("event_msg", { type: "token_count", info: {
        total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
        last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
      } }, rootStamp + time + "Z")).join("");
}
async function sandbox(fn) {
  const root = await mkdtemp(join(tmpdir(), "cuv-missing-reconcile-"));
  await mkdir(join(root, "sessions"));
  await mkdir(join(root, "archived_sessions"));
  const indexFile = join(root, "usage-index-v3.json");
  const scan = (extra = {}) => scanCodex(root, { indexFile, ...extra });
  try { await fn({ root, indexFile, scan }); }
  finally { await rm(root, { recursive: true, force: true }); }
}
const call = (time, input, cached = 0, output = 10) =>
  ({ time, input, cached, output });
const total = s => s.currentTotalTokens;

test("JSONL to same-name ZST migration retires a fully covered stale path and backs up index", () =>
  sandbox(async ({ root, indexFile, scan }) => {
    const file = join(root, "sessions", "rollout-" + id + ".jsonl");
    const archive = file + ".zst";
    const log = rollout(id, [call("09:00:00", 100, 60, 10), call("09:30:00", 200, 100, 20)]);
    await writeFile(file, log);
    const initial = await scan();
    assert.equal(total(initial), 330);
    const before = await readFile(indexFile);
    await writeFile(archive, zstdCompressSync(Buffer.from(log)));
    await unlink(file);
    const migrated = await scan();
    assert.equal(migrated.sessions.length, 1);
    assert.equal(total(migrated), total(initial));
    assert.equal(migrated.retiredMissingFiles, 1);
    assert.equal(migrated.missingFiles, 0);
    assert.equal(migrated.missingSessionIds, 0);
    assert.equal(migrated.historicalSessions, 0);
    assert.ok(migrated.indexBackupFile?.includes(".before-prune-"));
    assert.deepEqual(await readFile(migrated.indexBackupFile), before,
      "the original index must be backed up before stale-key retirement");
    const index = JSON.parse(await readFile(indexFile, "utf8"));
    assert.equal(index.entries[file], undefined);
    assert.ok(index.entries[archive]);
    assert.doesNotMatch(migrated.warnings.join(" "), /旧索引路径|历史会话/);
    const warm = await scan();
    assert.equal(warm.cacheHits, 1);
    assert.equal(warm.retiredMissingFiles, 0);
    assert.equal(warm.missingFiles, 0);
    assert.equal(total(warm), total(initial));
    assert.equal(warm.indexBackupFile, null);
  }));

test("old ZST replaced by same-name JSONL is retired when exact per-model usage events match", () =>
  sandbox(async ({ root, scan }) => {
    const file = join(root, "archived_sessions", "rollout-" + id + ".jsonl");
    const archive = file + ".zst";
    const log = rollout(id, [call("10:00:00", 700, 600, 25)]);
    await writeFile(archive, zstdCompressSync(Buffer.from(log)));
    const initial = await scan();
    await writeFile(file, log + row("response_item", { type: "message", role: "assistant" }));
    await unlink(archive);
    const after = await scan();
    assert.equal(total(after), total(initial));
    assert.equal(after.retiredMissingFiles, 1);
    assert.equal(after.historicalSessions, 0);
    assert.equal(after.missingFiles, 0);
  }));

test("two stale paths for one complete session ID are not mislabeled as two missing sessions", () =>
  sandbox(async ({ root, scan }) => {
    const a = join(root, "sessions", "rollout-a-" + id + ".jsonl");
    const b = join(root, "sessions", "rollout-b-" + id + ".jsonl");
    const first = rollout(id, [call("09:00:00", 125, 100, 20)]);
    const second = rollout(id, [call("18:00:00", 60, 40, 5)]);
    await writeFile(a, first);
    await writeFile(b, second);
    const before = await scan();
    assert.equal(before.sessions.length, 1);
    assert.equal(total(before), 210);
    await writeFile(a + ".zst", zstdCompressSync(Buffer.from(first)));
    await writeFile(b + ".zst", zstdCompressSync(Buffer.from(second)));
    await unlink(a);
    await unlink(b);
    const after = await scan();
    assert.equal(total(after), 210);
    assert.equal(after.retiredMissingFiles, 2);
    assert.equal(after.missingFiles, 0);
    assert.equal(after.missingSessionIds, 0);
    assert.equal(after.historicalSessions, 0);
  }));

test("old source moved to archived_sessions is retired after proving complete event coverage", () =>
  sandbox(async ({ root, scan }) => {
    const file = join(root, "sessions", "rollout-" + id + ".jsonl");
    const moved = join(root, "archived_sessions", "rollout-" + id + ".jsonl");
    await writeFile(file, rollout(id, [call("12:00:00", 375, 220, 16)]));
    const old = await scan();
    await rename(file, moved);
    const result = await scan();
    assert.equal(total(result), total(old));
    assert.equal(result.retiredMissingFiles, 1);
    assert.equal(result.missingFiles, 0);
  }));

test("a truly missing only source keeps its Token history without unwanted pruning", () =>
  sandbox(async ({ root, scan, indexFile }) => {
    const file = join(root, "sessions", "rollout-" + id + ".jsonl");
    await writeFile(file, rollout(id, [call("09:00:00", 501, 451, 75)]));
    await scan();
    await unlink(file);
    const result = await scan();
    assert.equal(result.sessions.length, 1);
    assert.equal(total(result), 576);
    assert.equal(result.retiredMissingFiles, 0);
    assert.equal(result.missingFiles, 1);
    assert.equal(result.missingSessionIds, 1);
    assert.equal(result.historicalSessions, 1);
    assert.match(result.warnings.join(" "), /1 条旧索引路径.*1 个会话 ID/);
    assert.ok(JSON.parse(await readFile(indexFile, "utf8")).entries[file]?.missing);
    const same = await scan();
    assert.equal(same.missingFiles, 1);
    assert.equal(total(same), 576);
  }));

test("two truly missing source paths for the same session count as one session ID", () =>
  sandbox(async ({ root, scan }) => {
    const firstPath = join(root, "sessions", "rollout-a-" + id + ".jsonl");
    const secondPath = join(root, "sessions", "rollout-b-" + id + ".jsonl");
    await writeFile(firstPath, rollout(id, [call("09:00:00", 120, 80, 8)]));
    await writeFile(secondPath, rollout(id, [call("18:00:00", 75, 40, 5)]));
    const baseline = await scan();
    await unlink(firstPath);
    await unlink(secondPath);
    const unresolved = await scan();
    assert.equal(total(unresolved), total(baseline));
    assert.equal(unresolved.missingFiles, 2);
    assert.equal(unresolved.missingSessionIds, 1);
    assert.equal(unresolved.retiredMissingFiles, 0);
    assert.equal(unresolved.sessions.length, 1);
  }));

test("partially copied source retains the independent historical remainder", () =>
  sandbox(async ({ root, scan }) => {
    const file = join(root, "sessions", "rollout-" + id + ".jsonl");
    const newPath = join(root, "archived_sessions", "rollout-" + id + ".jsonl");
    const first = call("09:00:00", 100, 50, 10);
    const second = call("10:00:00", 70, 30, 8);
    await writeFile(file, rollout(id, [first, second]));
    const before = await scan();
    await writeFile(newPath, rollout(id, [first]));
    await unlink(file);
    const partial = await scan();
    assert.equal(partial.retiredMissingFiles, 0);
    assert.equal(partial.missingFiles, 1);
    assert.equal(partial.missingSessionIds, 1);
    assert.equal(partial.sessions.length, 1);
    assert.equal(total(partial), total(before));
    // Completing the new source must allow safe automatic retirement later.
    await writeFile(newPath, rollout(id, [first, second]));
    const complete = await scan();
    assert.equal(complete.retiredMissingFiles, 1);
    assert.equal(complete.missingFiles, 0);
    assert.equal(total(complete), total(before));
  }));

test("same event fingerprints but different model attribution must NOT retire the old source", () =>
  sandbox(async ({ root, scan }) => {
    const file = join(root, "sessions", "rollout-" + id + ".jsonl");
    const replacement = join(root, "archived_sessions", "rollout-" + id + ".jsonl");
    const usage = [call("09:00:00", 500, 400, 15)];
    await writeFile(file, rollout(id, usage, "model-old"));
    await scan();
    await writeFile(replacement, rollout(id, usage, "model-new"));
    await unlink(file);
    const result = await scan();
    assert.equal(result.retiredMissingFiles, 0);
    assert.equal(result.missingFiles, 1);
    assert.equal(result.missingSessionIds, 1);
    assert.match(result.warnings.join(" "), /旧索引路径/);
  }));

test("a matching fingerprint with a different full session ID cannot retire old history", () =>
  sandbox(async ({ root, scan }) => {
    const file = join(root, "sessions", "rollout-" + id + ".jsonl");
    const replacement = join(root, "archived_sessions", "rollout-" + otherId + ".jsonl");
    const usage = [call("09:00:00", 90, 50, 5)];
    await writeFile(file, rollout(id, usage));
    await scan();
    await writeFile(replacement, rollout(otherId, usage));
    await unlink(file);
    const result = await scan();
    assert.equal(result.retiredMissingFiles, 0);
    assert.equal(result.missingFiles, 1);
    assert.equal(result.missingSessionIds, 1);
    assert.equal(result.sessions.length, 2);
  }));

test("a live source that cannot be parsed must not provide coverage to remove history", () =>
  sandbox(async ({ root, scan }) => {
    const file = join(root, "sessions", "rollout-" + id + ".jsonl");
    const replacement = join(root, "archived_sessions", "rollout-" + id + ".jsonl.zst");
    await writeFile(file, rollout(id, [call("09:00:00", 300, 200, 20)]));
    await scan();
    await writeFile(replacement, Buffer.from("not-a-valid-zstd-file"));
    await unlink(file);
    const result = await scan();
    assert.equal(result.retiredMissingFiles, 0);
    assert.equal(result.missingFiles, 1);
    assert.equal(result.historicalSessions, 1);
    assert.match(result.warnings.join(" "), /无法读取/);
  }));

test("historical-only contribution remains visible while the matched independent live segment is present", () =>
  sandbox(async ({ root, scan }) => {
    const file = join(root, "sessions", "rollout-" + id + ".jsonl");
    const replacement = join(root, "archived_sessions", "rollout-" + id + ".jsonl");
    const first = call("09:00:00", 180, 90, 25);
    const second = call("18:00:00", 40, 20, 5);
    await writeFile(file, rollout(id, [first]));
    await scan();
    await writeFile(replacement, rollout(id, [second]));
    await unlink(file);
    const result = await scan();
    assert.equal(result.retiredMissingFiles, 0);
    assert.equal(result.missingFiles, 1);
    assert.equal(total(result), 250);
    assert.equal(result.sessions.length, 1);
  }));
