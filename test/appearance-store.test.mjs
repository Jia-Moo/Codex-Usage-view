import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadAppearance, saveAppearance, validateAppearance } from "../src/appearance-store.mjs";

const valid = {
  preset:"scifi", accent:"cyan", background:"stars", motion:true,
  intensity:"subtle", glass:"medium", density:"comfortable",
};
test("appearance preferences persist in a local isolated profile without session data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cuv-appearance-store-"));
  const file = join(dir, "prefs", "appearance.json");
  try {
    assert.equal(await loadAppearance(file), null);
    const result = await saveAppearance({...valid, unexpected:"should-not-be-saved"}, file);
    assert.equal(result.preset, "scifi");
    assert.equal(result.unexpected, undefined);
    const bytes = await readFile(file, "utf8");
    assert.doesNotMatch(bytes, /should-not-be-saved/);
    assert.doesNotMatch(bytes, /token_count|auth\.json|session_meta/);
    assert.deepEqual(await loadAppearance(file), valid);
    if (process.platform !== "win32") {
      const info = await stat(file);
      assert.equal(info.mode & 0o077, 0, "only current OS user may read/write preferences");
    }
  } finally { await rm(dir, { recursive:true, force:true }); }
});
test("malformed or unrecognized appearance fields cannot be persisted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cuv-appearance-store-"));
  const file = join(dir, "appearance.json");
  try {
    await saveAppearance(valid, file);
    for (const bad of [
      null, {}, {...valid,preset:"<script>"}, {...valid,background:"url(https://external)"},
      {...valid,motion:"true"}, {...valid,glass:"very-strong"},
    ]) {
      assert.throws(() => validateAppearance(bad));
      await assert.rejects(() => saveAppearance(bad, file));
      assert.deepEqual(await loadAppearance(file), valid);
    }
    await writeFile(file, "{invalid json");
    assert.equal(await loadAppearance(file), null);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
