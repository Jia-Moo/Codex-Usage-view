/**
 * Minimal, privacy-preserving Codex multi-agent metadata and activity traces.
 * Do not persist prompts, tool outputs or arbitrary response bodies.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = value => value && typeof value === "object" && !Array.isArray(value);
const clean = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

export function agentFromSource(source, { showTitles = false } = {}) {
  if (!object(source)) return null;
  const subagent = source.subagent ?? source.subAgent;
  const spawn = subagent?.thread_spawn ?? subagent?.threadSpawn;
  if (!object(spawn)) return null;
  const parentId = spawn.parent_thread_id ?? spawn.parentThreadId;
  if (typeof parentId !== "string" || !UUID.test(parentId)) return null;
  const depth = Number.isSafeInteger(spawn.depth) && spawn.depth >= 1 && spawn.depth <= 32
    ? spawn.depth : null;
  const role = clean(spawn.agent_role ?? spawn.agentRole).slice(0, 60);
  // Agent path and nickname can be user-supplied task labels: privacy mode
  // must not retain them, just as it does not retain conversation titles.
  const path = showTitles ? clean(spawn.agent_path ?? spawn.agentPath).slice(0, 120) : "";
  const nickname = showTitles ? clean(spawn.agent_nickname ?? spawn.agentNickname).slice(0, 60) : "";
  const taskName = path ? path.split("/").filter(Boolean).at(-1) || "" : "";
  return { parentId, depth, role, path, nickname, taskName, evidence: "session_meta.source.subagent.thread_spawn" };
}

export function beginTurn(checkpoint, stamp) {
  if (stamp && !checkpoint.activeTurn) checkpoint.activeTurn = stamp;
}
export function finishTurn(checkpoint, spans, stamp) {
  if (checkpoint.activeTurn && stamp && stamp >= checkpoint.activeTurn) {
    spans.push({ start: checkpoint.activeTurn, end: stamp });
  }
  checkpoint.activeTurn = null;
}
function capActivity(sorted, max = 6000) {
  if (sorted.length <= max) return { activity: sorted, activityPartial: false };
  const half = Math.floor(max / 2);
  return { activity: [...sorted.slice(0, half), ...sorted.slice(-half)], activityPartial: true };
}
/**
 * Closed task_started -> task_complete/turn_aborted spans are observed turns.
 * Open turns are marked as partial. When turn markers are absent, render only
 * timestamp samples: do NOT infer continuous work from first/last seen.
 */
export function deriveActivity(accepted, selectedEvents) {
  const spans = new Map();
  for (const entry of accepted) {
    for (const span of entry._turnSpans || []) {
      if (!span?.start || !span?.end || Date.parse(span.end) < Date.parse(span.start)) continue;
      spans.set(span.start + "|" + span.end, { start: span.start, end: span.end, kind: "turn" });
    }
    const cp = entry._checkpoint;
    if (cp?.activeTurn && cp?.lastTimestamp && cp.lastTimestamp >= cp.activeTurn) {
      const span = { start: cp.activeTurn, end: cp.lastTimestamp, kind: "open" };
      spans.set("open|" + span.start + "|" + span.end, span);
    }
  }
  if (spans.size) {
    const sorted = [...spans.values()].sort((a, b) =>
      a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    return { ...capActivity(sorted), activitySource: "turn" };
  }
  const samples = [...new Set(selectedEvents.map(event => event.stamp).filter(Boolean))].sort();
  const limit = 1200;
  const selected = samples.length > limit
    ? Array.from({ length: limit }, (_, i) => samples[Math.floor(i * (samples.length - 1) / (limit - 1))])
    : samples;
  return {
    activity: selected.map(stamp => ({ start: stamp, end: stamp, kind: "sample" })),
    activityPartial: selected.length < samples.length,
    activitySource: "token",
  };
}

/** A spawn_agent request is a delegation event, NOT proof of an existing child. */
export function delegationFromCall(payload, stamp, showTitles = false) {
  if (!object(payload) || !["function_call", "custom_tool_call"].includes(payload.type) ||
      typeof payload.name !== "string" || !/(?:^|[./])spawn_agent$/.test(payload.name) ||
      !stamp || typeof payload.call_id !== "string" || payload.call_id.length > 128) return null;
  let taskName = "";
  if (showTitles && typeof payload.arguments === "string" && payload.arguments.length <= 262144) {
    try {
      const args = JSON.parse(payload.arguments);
      if (object(args)) taskName = clean(args.task_name ?? args.taskName).slice(0, 110);
    } catch { /* A malformed tool argument must not disrupt token parsing. */ }
  }
  return { callId: payload.call_id, at: stamp, taskName, acknowledgedAt: null };
}
export function mergeDelegations(accepted, limit = 1000) {
  const byCall = new Map();
  for (const entry of accepted) {
    for (const item of entry._delegations || []) {
      if (!item?.callId || !item.at) continue;
      const previous = byCall.get(item.callId);
      if (!previous || (item.acknowledgedAt && !previous.acknowledgedAt)) byCall.set(item.callId, item);
    }
  }
  const ordered = [...byCall.values()].sort((a, b) => a.at.localeCompare(b.at));
  return { delegations: ordered.slice(-limit), delegationPartial: ordered.length > limit };
}
