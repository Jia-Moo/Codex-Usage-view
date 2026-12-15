import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, appendFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSession, scanCodex, priceReport } from "../src/core.mjs";
import { agentFromSource, delegationFromCall } from "../src/agent-trace.mjs";
import "../src/web/agents.js";

const ids = {
  root: "aaa00000-0000-4000-8000-000000000001",
  one: "aaa00000-0000-4000-8000-000000000002",
  two: "aaa00000-0000-4000-8000-000000000003",
  nested: "aaa00000-0000-4000-8000-000000000004",
  orphan: "aaa00000-0000-4000-8000-000000000005",
  missing: "aaa00000-0000-4000-8000-000000000099",
};
const at = time => "2026-11-20T" + time + ".000Z";
const rec = (time, type, payload) => JSON.stringify({ timestamp: at(time), type, payload }) + "\n";
const call = (time, input, cached, output) =>
  rec(time, "event_msg", { type: "token_count", info: {
    total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
  } });
const source = (parentId, depth, taskName) => ({ subagent: { thread_spawn: {
  parent_thread_id: parentId, depth, agent_path: "root/" + taskName,
  agent_nickname: "Nick-" + taskName, agent_role: "worker",
} } });
const rollout = (id, parentId, depth, taskName, start, tokenTime, end, input, cached, output) =>
  rec(start, "session_meta", { id, cwd: "/work/robot", timestamp: at(start),
    source: parentId ? source(parentId, depth, taskName) : "vscode" }) +
  rec(start, "turn_context", { model: "gpt-test" }) +
  rec(start, "event_msg", { type: "task_started" }) +
  call(tokenTime, input, cached, output) +
  rec(end, "event_msg", { type: "task_complete" });
const prices = { "gpt-test": { inputPerMillion: 2, cachedPerMillion: 1, outputPerMillion: 5 } };
const C = globalThis.CodexAgents;
const rowsOf = report => report.sessions.flatMap(s => s.buckets.map(b => ({ ...b, session: s })));
const fmtTotal = sessions => sessions.reduce((sum, session) => sum + session.usage.input + session.usage.output, 0);
async function sandbox(fn) {
  const root = await mkdtemp(join(tmpdir(), "codex-agents-v09-"));
  try {
    await mkdir(join(root, "sessions"));
    await mkdir(join(root, "archived_sessions"));
    return await fn(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("source lineage requires explicit parent UUID and hides user-supplied task labels in privacy mode", () => {
  const evidence = source(ids.root, 2, "sensitive-task-name");
  assert.equal(agentFromSource(evidence, { showTitles: true }).parentId, ids.root);
  assert.equal(agentFromSource(evidence, { showTitles: true }).taskName, "sensitive-task-name");
  assert.equal(agentFromSource(evidence, { showTitles: false }).path, "");
  assert.equal(agentFromSource(evidence, { showTitles: false }).nickname, "");
  assert.equal(agentFromSource(evidence, { showTitles: false }).taskName, "");
  assert.equal(agentFromSource(evidence, { showTitles: false }).role, "worker");
  assert.equal(agentFromSource({ subagent: { thread_spawn: { parent_thread_id: "not-uuid" } } }), null);
  assert.equal(agentFromSource({ subagent: { review: {} } }), null);
  assert.equal(agentFromSource("vscode"), null);
  const delegation = delegationFromCall({
    type: "function_call", name: "spawn_agent", call_id: "call-xyz",
    arguments: JSON.stringify({ task_name: "audit", message: "PRIVATE PROMPT MUST NOT BE SAVED" }),
  }, at("10:01:00"), true);
  assert.equal(delegation.taskName, "audit");
  assert.equal(JSON.stringify(delegation).includes("PRIVATE PROMPT"), false);
  assert.equal(delegationFromCall({
    type: "function_call", name: "spawn_agent", call_id: "call-xyz",
    arguments: JSON.stringify({ task_name: "audit" }),
  }, at("10:01:00"), false).taskName, "");
});

test("multi-level agent trees attribute direct vs inclusive cost once, with true overlapping turn spans", () =>
  sandbox(async root => {
    const folder = join(root, "sessions");
    const data = [
      [ids.root, null, null, "root", "10:00:00", "10:05:00", "10:20:00", 100, 20, 10],
      [ids.one, ids.root, 1, "analysis", "10:04:00", "10:07:00", "10:14:00", 50, 10, 5],
      [ids.two, ids.root, 1, "design", "10:06:00", "10:08:00", "10:12:00", 70, 20, 7],
      [ids.nested, ids.one, 2, "audit", "10:09:00", "10:10:00", "10:11:00", 20, 5, 2],
      [ids.orphan, ids.missing, 1, "orphan", "09:00:00", "09:01:00", "09:02:00", 40, 0, 4],
    ];
    for (const record of data) {
      const base = rollout(...record);
      const extra = record[0] === ids.root
        ? rec("10:21:00", "response_item", { type: "function_call", name: "spawn_agent",
            call_id: "spawn-1", arguments: JSON.stringify({ task_name: "analysis", message: "private tool prompt" }) }) +
          rec("10:21:01", "response_item", { type: "function_call_output", call_id: "spawn-1",
            output: JSON.stringify({ task_name: "analysis" }) })
        : "";
      await writeFile(join(folder, "rollout-" + record[0] + ".jsonl"), base + extra);
    }
    // Multiple physical copies of one parent are deduplicated before tree costs.
    await writeFile(join(root, "archived_sessions", "rollout-copy-" + ids.root + ".jsonl"), rollout(...data[0]));
    const opts = { indexFile: join(root, "usage-index-v4.json"), showTitles: true };
    const scanned = await scanCodex(root, opts);
    assert.equal(scanned.sessions.length, 5);
    assert.equal(scanned.currentTotalTokens, fmtTotal(scanned.sessions));
    const rootSession = scanned.sessions.find(s => s.id === ids.root);
    assert.equal(rootSession.agent, null);
    assert.equal(rootSession.usage.input, 100);
    assert.equal(rootSession.delegations.length, 1);
    assert.equal(rootSession.delegations[0].taskName, "analysis");
    assert.equal(rootSession.delegations[0].acknowledgedAt, at("10:21:01"));
    assert.equal(JSON.stringify(rootSession).includes("private tool prompt"), false);
    assert.equal(scanned.duplicateEventsRemoved, 1);
    const one = scanned.sessions.find(s => s.id === ids.one);
    assert.equal(one.agent.parentId, ids.root);
    assert.equal(one.agent.depth, 1);
    assert.equal(one.agent.taskName, "analysis");
    assert.deepEqual(one.activity.map(x => x.kind), ["turn"]);
    assert.equal(one.activity[0].start, at("10:04:00"));
    assert.equal(one.activity[0].end, at("10:14:00"));
    const priced = priceReport(scanned, prices);
    const graph = C.analyze(priced.sessions, rowsOf(priced), { start: "2026-11-20", end: "2026-11-20" });
    assert.equal(graph.roots.length, 2, "root task and explicitly orphaned task");
    assert.equal(graph.linked, 3);
    assert.equal(graph.orphaned, 1);
    const rootNode = graph.nodes.get(ids.root);
    const child = graph.nodes.get(ids.one);
    const nested = graph.nodes.get(ids.nested);
    assert.equal(rootNode.descendants, 3);
    assert.equal(rootNode.direct.usage.input, 100);
    assert.equal(child.direct.usage.input, 50);
    assert.equal(child.inclusive.usage.input, 70);
    assert.equal(nested.inclusive.usage.input, 20);
    assert.equal(rootNode.inclusive.usage.input, 240);
    assert.equal(rootNode.inclusive.usage.output, 24);
    assert.equal(graph.aggregate.usage.input, 280);
    assert.equal(graph.aggregate.usage.output, 28);
    assert.equal(graph.aggregate.usd, graph.roots.reduce((s, r) => s + r.inclusive.usd, 0));
    const distinct = [...graph.nodes.values()].reduce((s, n) => s + n.direct.usd, 0);
    assert.ok(Math.abs(graph.aggregate.usd - distinct) < 1e-10, "sum of roots equals sum of direct costs");
    assert.equal(C.peakParallel(C.subtree(rootNode), graph.bounds).peak, 4);
    assert.equal(C.peakParallel(C.subtree(rootNode), graph.bounds).closed, 4);
    const html = C.render(graph, { rootId: ids.root });
    assert.match(html, /父子 Agent 树/);
    assert.match(html, /并行执行时间线/);
    assert.match(html, /audit/);
    assert.match(html, /未闭合轮次/);
    assert.match(html, /task_started/);
    assert.match(html, /已记录的 spawn_agent 委派/);
    assert.match(html, /已收到工具回复/);
    const csv = C.taskCSVRows(graph);
    assert.equal(csv.length, 6);
    assert.equal(csv[0].length, csv[1].length);
    assert.ok(csv.some(row => row[1] === ids.orphan && row.at(-1) === "是"));
    const cached = await scanCodex(root, opts);
    assert.equal(cached.cacheHits, 6);
    assert.equal(cached.sessions.find(s => s.id === ids.one).activity.length, 1);
    assert.equal(priceReport(cached, prices).sessions.find(s => s.id === ids.one).agent.taskName, "analysis");
    // A resumed JSONL append creates a second turn without replaying old costs.
    const childPath = join(folder, "rollout-" + ids.one + ".jsonl");
    await appendFile(childPath, rec("10:25:00", "event_msg", { type: "task_started" }) +
      call("10:26:00", 60, 10, 6) +
      rec("10:28:00", "event_msg", { type: "task_complete" }));
    const appended = await scanCodex(root, opts);
    assert.equal(appended.resumedFiles, 1);
    const updated = appended.sessions.find(s => s.id === ids.one);
    assert.equal(updated.activity.length, 2);
    assert.equal(updated.usage.input, 60);
  }));

test("copying an unrelated session header is not a parent-child relationship", () =>
  sandbox(async root => {
    const file = join(root, "sessions", "rollout-" + ids.one + ".jsonl");
    await writeFile(file, rec("10:00:00", "session_meta", { id: ids.one, source: "vscode" }) +
      rec("10:00:01", "session_meta", { id: ids.root, source: "vscode" }) +
      call("10:01:00", 12, 4, 3));
    const parsed = await parseSession(file, { showTitles: true });
    assert.equal(parsed.agent, null);
    assert.ok(parsed._checkpoint.copiedParentIds.includes(ids.root));
    const graph = C.analyze([{
      ...parsed, buckets: parsed.buckets.map(b => ({ ...b, pricing: { known: true, usd: .001, savedUSD: 0 } })),
    }], parsed.buckets.map(b => ({ ...b, pricing: { known: true, usd: .001, savedUSD: 0 }, session: parsed })));
    assert.equal(graph.roots.length, 1);
    assert.equal(graph.linked, 0);
  }));

test("graph rejects cycles, missing parents and date-trimmed spans without duplicating costs", () => {
  const x = "aaa00000-0000-4000-8000-000000000011", y = "aaa00000-0000-4000-8000-000000000012";
  const sessions = [x, y].map((id, i) => ({
    id, title: "Test", agent: { parentId: i ? x : y, role: "worker" },
    started: at("09:00:00"), activity: [
      { start: at("09:00:00"), end: at("09:15:00"), kind: "turn" },
    ],
  }));
  const rows = sessions.map(s => ({ session: s, date: "2026-11-20", model: "gpt-test",
    usage: { input: 10, cached: 0, output: 1, reasoning: 0 },
    pricing: { known: true, usd: .05, savedUSD: 0 } }));
  const graph = C.analyze(sessions, rows, { start: "2026-11-21", end: "2026-11-21" });
  assert.equal(graph.roots.length, 1);
  assert.equal(graph.cycles, 1);
  assert.equal(graph.aggregate.usage.input, 20);
  assert.equal(graph.aggregate.usd, .10);
  assert.equal(C.activityInBounds(sessions[0], graph.bounds).length, 0);
  const unknown = C.analyze(sessions, [{ ...rows[0], pricing: { known: false, usd: null } }]);
  assert.equal(unknown.aggregate.missing, 1);
  assert.equal(unknown.aggregate.usage.input, 10);
});


test("fork copies of ancestor token events are removed only with copied-header plus exact event identity", () =>
  sandbox(async root => {
    const folder = join(root, "sessions");
    const ancestor = ids.root, child = ids.one, independent = ids.two;
    const meta = (id, agentSource = "vscode") =>
      rec("10:00:00", "session_meta", { id, cwd: "/work/robot", source: agentSource }) +
      rec("10:00:01", "turn_context", { model: "gpt-test" });
    const original = call("10:05:00", 100, 20, 10);
    await writeFile(join(folder, "rollout-" + ancestor + ".jsonl"), meta(ancestor) + original);
    // The copied session_meta is explicit evidence of an inherited prefix.
    await writeFile(join(folder, "rollout-" + child + ".jsonl"),
      meta(child, source(ancestor, 1, "copy-fork")) +
      rec("10:00:02", "session_meta", { id: ancestor, cwd: "/work/old" }) +
      original + call("10:06:00", 120, 30, 12));
    // Coincidentally identical usage with no copied header must NOT be dropped.
    await writeFile(join(folder, "rollout-" + independent + ".jsonl"),
      meta(independent, source(ancestor, 1, "independent")) + original);
    const opts = { indexFile: join(root, "index-v4.json"), showTitles: true };
    let report = await scanCodex(root, opts);
    assert.equal(report.inheritedEventsRemoved, 1);
    assert.equal(report.sessions.find(s => s.id === child).usage.input, 20);
    assert.equal(report.sessions.find(s => s.id === child).usage.output, 2);
    assert.equal(report.sessions.find(s => s.id === child).inheritedEventsRemoved, 1);
    assert.equal(report.sessions.find(s => s.id === independent).usage.input, 100);
    assert.equal(report.currentTotalTokens, 242);
    const priced = priceReport(report, prices);
    const graph = C.analyze(priced.sessions, rowsOf(priced));
    assert.equal(graph.nodes.get(ancestor).inclusive.usage.input, 220);
    assert.equal(priced.meta.inheritedEventsRemoved, 1);
    report = await scanCodex(root, opts);
    assert.equal(report.cacheHits, 3);
    assert.equal(report.inheritedEventsRemoved, 1);
    assert.equal(report.previousTotalTokens, report.currentTotalTokens);
    assert.doesNotMatch(report.warnings.join(" "), /总 Token 比上次本机索引减少/);
  }));
