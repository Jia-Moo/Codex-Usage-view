/**
 * Read-only Codex session analyzer. Supports large files and append-only
 * resumption without retaining full prompts, tool output, or source code.
 */
import { copyFile, opendir, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { readJsonl } from "./jsonl-reader.mjs";
import { agentFromSource, beginTurn, finishTurn, deriveActivity, delegationFromCall, mergeDelegations } from "./agent-trace.mjs";
import { defaultIndexFile, fingerprint, loadIndex, saveIndex } from "./usage-index.mjs";

const METRICS = ["input", "cached", "output", "reasoning"];
const ZERO = () => ({ input: 0, cached: 0, output: 0, reasoning: 0 });
const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const safeNum = n => Number.isFinite(Number(n)) && Number(n) >= 0 ? Math.floor(Number(n)) : 0;
const iso = s => { const d = new Date(s); return Number.isFinite(d.getTime()) ? d.toISOString() : null; };
const dayOf = s => {
  const d = s ? new Date(s) : null;
  if (!d || !Number.isFinite(d.getTime())) return null;
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
};
export function normalizeUsage(value) {
  if (!isObj(value)) return null;
  const input = safeNum(value.input_tokens ?? value.input ?? 0);
  const output = safeNum(value.output_tokens ?? value.output ?? 0);
  return {
    input, cached: Math.min(input, safeNum(value.cached_input_tokens ?? value.cached ?? 0)),
    output, reasoning: Math.min(output, safeNum(value.reasoning_output_tokens ?? value.reasoning ?? 0)),
  };
}
export function addUsage(a, b) { return Object.fromEntries(METRICS.map(k => [k, (a?.[k] || 0) + (b?.[k] || 0)])); }
export function totalTokens(u) { return (u?.input || 0) + (u?.output || 0); }
export function hitRate(u) { return u?.input ? u.cached / u.input : 0; }

function deltaFrom(previous, current) {
  if (!previous) return current;
  const reset = current.input < previous.input || current.output < previous.output || current.cached < previous.cached;
  if (reset) return current;
  return Object.fromEntries(METRICS.map(k => [k, Math.max(0, current[k] - previous[k])]));
}
function sessionIdFromFile(path) {
  return basename(path).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i)?.[1]
    || basename(path).replace(/\.jsonl(?:\.zst)?$/i, "");
}
function projectLabel(path) {
  if (!path) return "未知项目";
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}
function cleanTitle(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 110) : "";
}
function responseUserTitle(payload) {
  if (!Array.isArray(payload.content)) return "";
  for (const item of payload.content) {
    if (isObj(item) && item.type === "input_text") {
      const title = cleanTitle(item.text);
      if (title) return title;
    }
  }
  return "";
}
function freshSession(filePath) {
  return {
    id: sessionIdFromFile(filePath), file: filePath, projectPath: "", project: "未知项目",
    title: "", started: null, lastSeen: null, turns: 0, source: "", agent: null,
    buckets: [], hours: [], _events: [], _turnSpans: [], _delegations: [], usage: ZERO(), warnings: 0,
    _checkpoint: {
      cursor: 0, previous: null, activeModel: "未知模型", firstTimestamp: null,
      lastTimestamp: null, eventUsers: 0, responseUsers: 0, titleFromUser: false,
      identityLocked: false, copiedParentIds: [], activeTurn: null,
    },
  };
}

/** Resume from a saved, derived checkpoint; do not use cumulative totals as per-file usage. */
export async function parseSession(filePath, { showTitles = false, maxLineBytes = 32 * 1024 * 1024, resume = null } = {}) {
  const session = resume ? structuredClone(resume) : freshSession(filePath);
  const checkpoint = session._checkpoint;
  if (!checkpoint || !Number.isSafeInteger(checkpoint.cursor) || checkpoint.cursor < 0) throw new Error("Invalid saved cursor");
  session.file = filePath;
  const buckets = new Map((session.buckets || []).map(b => [JSON.stringify([b.model, b.date]), b]));
  const hours = new Map((session.hours || []).map(b => [JSON.stringify([b.model, b.date, b.hour]), b]));
  const usageEvents = session._events || [];
  const turnSpans = session._turnSpans || [];
  const delegations = session._delegations || [];
  const delegationByCall = new Map(delegations.map(entry => [entry.callId, entry]));
  const result = await readJsonl(filePath, {
    start: checkpoint.cursor, compressed: filePath.endsWith(".jsonl.zst"), maxLineBytes,
    onRecord(evt) {
      if (!isObj(evt)) return;
      const stamp = iso(evt.timestamp);
      if (stamp) {
        checkpoint.firstTimestamp ||= stamp;
        checkpoint.lastTimestamp = stamp;
      }
      const p = evt.payload;
      if (!isObj(p)) return;
      if (evt.type === "session_meta") {
        // First session header defines this rollout. Forks may include a copied
        // parent header later in the same JSONL file; never let it overwrite
        // the fork's own ID, working directory, start time or source.
        if (!checkpoint.identityLocked) {
          checkpoint.identityLocked = true;
          if (typeof p.id === "string" && p.id.length <= 128) session.id = p.id;
          if (typeof p.cwd === "string") session.projectPath = p.cwd;
          session.started = iso(p.timestamp) || session.started;
          session.source = typeof p.source === "string" ? p.source : (p.source?.subagent || p.source?.subAgent ? "subagent" : session.source);
          session.agent = agentFromSource(p.source, { showTitles });
        } else if (typeof p.id === "string" && p.id !== session.id &&
                   !checkpoint.copiedParentIds.includes(p.id) &&
                   checkpoint.copiedParentIds.length < 8) {
          checkpoint.copiedParentIds.push(p.id);
        }
        return;
      }
      if (evt.type === "turn_context") {
        if (typeof p.model === "string" && p.model) checkpoint.activeModel = p.model;
        if (typeof p.cwd === "string" && p.cwd) session.projectPath = p.cwd;
        return;
      }
      if (evt.type === "response_item" && (p.type === "function_call" || p.type === "custom_tool_call")) {
        const task = delegationFromCall(p, stamp, showTitles);
        if (task && !delegationByCall.has(task.callId)) {
          delegations.push(task);
          delegationByCall.set(task.callId, task);
        }
      }
      if (evt.type === "response_item" && (p.type === "function_call_output" || p.type === "custom_tool_call_output") && stamp) {
        const task = delegationByCall.get(p.call_id);
        if (task) task.acknowledgedAt = stamp;
      }
      if (evt.type === "response_item" && p.type === "message" && p.role === "user") {
        checkpoint.responseUsers++;
        if (showTitles && !checkpoint.titleFromUser) {
          const title = responseUserTitle(p);
          if (title) { session.title = title; checkpoint.titleFromUser = true; }
        }
        return;
      }
      if (evt.type !== "event_msg") return;
      if (p.type === "task_started") { beginTurn(checkpoint, stamp); return; }
      if (p.type === "task_complete" || p.type === "turn_aborted") {
        finishTurn(checkpoint, turnSpans, stamp);
        return;
      }
      if (p.type === "user_message") {
        checkpoint.eventUsers++;
        if (showTitles && !checkpoint.titleFromUser) {
          const title = cleanTitle(p.message);
          if (title) { session.title = title; checkpoint.titleFromUser = true; }
        }
      }
      if (p.type !== "token_count" || !isObj(p.info)) return;
      const current = normalizeUsage(p.info.total_token_usage);
      const last = normalizeUsage(p.info.last_token_usage);
      let delta = null;
      if (current) {
        const unchanged = checkpoint.previous && METRICS.every(k => checkpoint.previous[k] === current[k]);
        delta = unchanged ? ZERO() : (last || deltaFrom(checkpoint.previous, current));
        checkpoint.previous = current;
      } else if (last) {
        delta = last;
        checkpoint.previous = null;
      }
      if (!delta || totalTokens(delta) === 0) return;
      const model = [p.info.model, p.model, p.info.model_name, p.info.modelName, checkpoint.activeModel]
        .find(value => typeof value === "string" && value.length) || "未知模型";
      const date = dayOf(stamp || session.started);
      if (!date) { session.warnings++; return; }
      const key = JSON.stringify([model, date]);
      const bucket = buckets.get(key) || { model, date, usage: ZERO() };
      bucket.usage = addUsage(bucket.usage, delta);
      buckets.set(key, bucket);
      // Keep a small derived 24-hour index for accurate per-hour charts.
      // The original event body is never persisted to the usage index.
      const hour = new Date(stamp || session.started).getHours();
      // Store only usage metadata: event stamp + counters + model. A 128-bit
      // content fingerprint allows duplicate events across rollout copies to
      // be merged without keeping private prompts, tool output, or source.
      const signature = createHash("sha256").update(JSON.stringify([
        stamp || session.started, current, last,
      ])).digest("hex").slice(0, 32);
      usageEvents.push({
        signature, stamp: stamp || session.started, model, date, hour,
        usage: delta,
      });
      const hourKey = JSON.stringify([model, date, hour]);
      const hourly = hours.get(hourKey) || { model, date, hour, usage: ZERO() };
      hourly.usage = addUsage(hourly.usage, delta);
      hours.set(hourKey, hourly);
    },
  });
  checkpoint.cursor = result.cursor;
  session.warnings += result.malformedLines + result.skippedLongLines;
  session.started ||= checkpoint.firstTimestamp || checkpoint.lastTimestamp;
  session.lastSeen = checkpoint.lastTimestamp || session.started;
  session.project = projectLabel(session.projectPath);
  session.turns = Math.max(checkpoint.eventUsers, checkpoint.responseUsers);
  session.title ||= "会话 " + session.id.slice(0, 8);
  session.buckets = [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date));
  session.hours = [...hours.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || a.hour - b.hour || a.model.localeCompare(b.model));
  session._events = usageEvents;
  session._turnSpans = turnSpans;
  session._delegations = delegations;
  session.usage = session.buckets.reduce((sum, b) => addUsage(sum, b.usage), ZERO());
  session._lineWarnings = result.skippedLongLines;
  return session;
}

async function* sessionFiles(path, maxDepth = 5, onError = () => {}) {
  if (maxDepth < 0) return;
  let dir;
  try { dir = await opendir(path); }
  catch (error) {
    if (error.code !== "ENOENT") onError("无法打开目录：" + path + "（" + error.message + "）");
    return;
  }
  for await (const entry of dir) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) yield* sessionFiles(full, maxDepth - 1, onError);
    else if (entry.isFile() && (entry.name.endsWith(".jsonl") || entry.name.endsWith(".jsonl.zst"))) {
      yield full;
    }
    // Symlinks are never followed.
  }
}
function sourceRange(entry) {
  const events = entry._events || [];
  if (!events.length) return null;
  let first = Infinity, last = -Infinity;
  for (const event of events) {
    const timestamp = Date.parse(event.stamp || "");
    if (!Number.isFinite(timestamp)) return null;
    first = Math.min(first, timestamp);
    last = Math.max(last, timestamp);
  }
  return { first, last };
}
function overlapping(a, b) {
  return a && b && a.first <= b.last && b.first <= a.last;
}

/**
 * Reconcile rollout copies by *usage event identity*, not by file mtime,
 * largest aggregate, or a single session ID alone.
 *
 * Exact copied/prefix events have the same timestamp+counter fingerprint.
 * Disjoint temporal segments contribute their unique calls. Ambiguous
 * overlapping sequences without shared fingerprints are not blindly added:
 * retain the most complete source and report a conflict for investigation.
 */
function mergeSessionSources(id, entries, warnings, { diagnose = true, onAcceptedEvent = null } = {}) {
  if (!entries.length) return null;
  const sources = [...entries].sort((a, b) =>
    totalTokens(b.usage) - totalTokens(a.usage) ||
    (a._historical ? 1 : 0) - (b._historical ? 1 : 0) ||
    (b.mtime || 0) - (a.mtime || 0));
  const winner = sources[0];
  const accepted = [];
  const metadataSources = [];
  const signatureSet = new Set();
  const selectedEvents = [];
  let duplicateEvents = 0, conflictingSources = 0;
  for (const candidate of sources) {
    const events = candidate._events || [];
    if (!events.length) {
      if (totalTokens(candidate.usage) && diagnose) {
        warnings.push("会话缺少事件级索引，无法安全合并：" + id.slice(0, 8));
      }
      // A single old summary without fingerprints may still be displayed,
      // but cannot be added to another summary without overcounting.
      if (!accepted.length) { accepted.push(candidate); metadataSources.push(candidate); }
      continue;
    }
    const range = sourceRange(candidate);
    const conflict = accepted.some(existing => {
      const oldEvents = existing._events || [];
      if (!oldEvents.length) return false;
      const oldRange = sourceRange(existing);
      if (!overlapping(range, oldRange)) return false;
      const oldSignatures = new Set(oldEvents.map(event => event.signature));
      // Shared usage events prove that we have overlapping *copies* and can
      // safely union their distinct suffixes. Without shared calls, an
      // overlapping time span is ambiguous: don't silently double count it.
      if (!events.some(event => oldSignatures.has(event.signature))) return true;
      const oldByTimestamp = new Map();
      for (const previous of oldEvents) {
        const fingerprints = oldByTimestamp.get(previous.stamp) || new Set();
        fingerprints.add(previous.signature);
        oldByTimestamp.set(previous.stamp, fingerprints);
      }
      return events.some(event => {
        const atTime = oldByTimestamp.get(event.stamp);
        return atTime && !atTime.has(event.signature);
      });
    });
    if (conflict) {
      conflictingSources++;
      if (diagnose) warnings.push("同 ID 会话存在有冲突的重叠日志，未盲目相加：" +
        id.slice(0, 8) + "（请检查日志分段与累计计数）");
      continue;
    }
    // A duplicate rollout may still contain useful thread/turn/spawn metadata.
    // Only data sources without usage-event conflicts are eligible.
    metadataSources.push(candidate);
    let newEvents = 0;
    for (const event of events) {
      if (signatureSet.has(event.signature)) { duplicateEvents++; continue; }
      signatureSet.add(event.signature);
      selectedEvents.push(event);
      if (onAcceptedEvent) onAcceptedEvent(event);
      newEvents++;
    }
    if (newEvents) accepted.push(candidate);
  }
  const result = structuredClone(winner);
  const buckets = new Map(), hours = new Map();
  for (const event of selectedEvents) {
    const dailyKey = JSON.stringify([event.model, event.date]);
    const bucket = buckets.get(dailyKey) || { model: event.model, date: event.date, usage: ZERO() };
    bucket.usage = addUsage(bucket.usage, event.usage);
    buckets.set(dailyKey, bucket);
    const hourlyKey = JSON.stringify([event.model, event.date, event.hour]);
    const hourly = hours.get(hourlyKey) || {
      model: event.model, date: event.date, hour: event.hour, usage: ZERO(),
    };
    hourly.usage = addUsage(hourly.usage, event.usage);
    hours.set(hourlyKey, hourly);
  }
  if (selectedEvents.length) {
    result.buckets = [...buckets.values()].sort((a, b) =>
      a.date.localeCompare(b.date) || a.model.localeCompare(b.model));
    result.hours = [...hours.values()].sort((a, b) =>
      a.date.localeCompare(b.date) || a.hour - b.hour || a.model.localeCompare(b.model));
    result.usage = result.buckets.reduce((acc, bucket) => addUsage(acc, bucket.usage), ZERO());
  }
  // Metadata is approximate across several disjoint fragments. Usage is
  // reconciled exactly at the event level.
  result.started = accepted.map(s => s.started).filter(Boolean).sort()[0] || result.started;
  result.lastSeen = accepted.map(s => s.lastSeen).filter(Boolean).sort().at(-1) || result.lastSeen;
  result.turns = accepted.reduce((n, item) => n + (item.turns || 0), 0);
  result._historical = accepted.some(item => !!item._historical);
  result.sourceFiles = sources.length;
  result.segmentsMerged = Math.max(0, accepted.length - 1);
  result.duplicateEventsRemoved = duplicateEvents;
  result.conflictingSources = conflictingSources;
  const attributedParents = new Set(metadataSources.map(entry => entry.agent?.parentId).filter(Boolean));
  if (attributedParents.size > 1) {
    if (diagnose) warnings.push("同一会话的 Agent 父 ID 冲突，未归属成本：" + id.slice(0, 8));
    result.agent = null;
  } else {
    result.agent = metadataSources.find(entry => entry.agent?.parentId)?.agent || result.agent || null;
  }
  const activity = deriveActivity(metadataSources.length ? metadataSources : [winner], selectedEvents);
  result.activity = activity.activity;
  result.activityPartial = activity.activityPartial;
  result.activitySource = activity.activitySource;
  const delegation = mergeDelegations(metadataSources.length ? metadataSources : [winner]);
  result.delegations = delegation.delegations;
  result.delegationPartial = delegation.delegationPartial;
  delete result._delegations;
  delete result._turnSpans;
  delete result._events; // Never send or retain event fingerprints in the UI summary.
  // Successful reconciliation is normal behavior, not a warning.
  // Its result remains available through segmentsMerged / mergedSegments.
  // Keep genuine conflicts and parsing failures in warnings.
  return result;
}

/**
 * Exact identity of a priced usage event. The old v3 event fingerprint
 * intentionally excluded the model; a matching hash alone is therefore
 * insufficient to prove the same model / cost / daily-hourly attribution.
 */
function usageEventKey(event) {
  const u = event?.usage;
  if (!event || typeof event.signature !== "string" || !event.signature ||
      typeof event.stamp !== "string" || !event.stamp ||
      typeof event.model !== "string" || !event.model ||
      typeof event.date !== "string" || !event.date ||
      !Number.isInteger(event.hour) || event.hour < 0 || event.hour > 23 ||
      !u || !METRICS.every(field => Number.isSafeInteger(u[field]) && u[field] >= 0)) {
    return null;
  }
  return JSON.stringify([event.signature, event.stamp, event.model, event.date,
    event.hour, u.input, u.cached, u.output, u.reasoning]);
}

/**
 * A fork may persist an ancestor's exact usage events inside a rollout with
 * another session ID. Subtract only when BOTH a copied session_meta header
 * identifies that ancestor AND full model/timestamp/usage event identity agrees.
 * Distinct concurrent agents are never deduplicated merely for overlapping.
 */
function reconcileInheritedCopies(sessions, eventsBySession) {
  let removedTotal = 0;
  const byId = new Map(sessions.map(session => [session.id, session]));
  for (const session of sessions) {
    const copied = session._checkpoint?.copiedParentIds || [];
    if (!copied.length) continue;
    const parentKeys = new Set();
    for (const id of copied) {
      if (id === session.id || !byId.has(id)) continue;
      for (const event of eventsBySession.get(id) || []) {
        const key = usageEventKey(event);
        if (key) parentKeys.add(key);
      }
    }
    if (!parentKeys.size) continue;
    const originals = eventsBySession.get(session.id) || [];
    const retained = originals.filter(event => !parentKeys.has(usageEventKey(event)));
    const removed = originals.length - retained.length;
    if (!removed) continue;
    const daily = new Map(), hourly = new Map();
    for (const event of retained) {
      const dkey = JSON.stringify([event.model, event.date]);
      const hkey = JSON.stringify([event.model, event.date, event.hour]);
      const day = daily.get(dkey) || { model: event.model, date: event.date, usage: ZERO() };
      day.usage = addUsage(day.usage, event.usage);
      daily.set(dkey, day);
      const hour = hourly.get(hkey) || { model: event.model, date: event.date, hour: event.hour, usage: ZERO() };
      hour.usage = addUsage(hour.usage, event.usage);
      hourly.set(hkey, hour);
    }
    session.buckets = [...daily.values()].sort((a, b) =>
      a.date.localeCompare(b.date) || a.model.localeCompare(b.model));
    session.hours = [...hourly.values()].sort((a, b) =>
      a.date.localeCompare(b.date) || a.hour - b.hour || a.model.localeCompare(b.model));
    session.usage = session.buckets.reduce((sum, item) => addUsage(sum, item.usage), ZERO());
    session.inheritedEventsRemoved = removed;
    removedTotal += removed;
  }
  return removedTotal;
}

/** Require complete, multiplicity-aware, event-level evidence of replacement. */
function fullyCoveredByLive(candidate, liveEvents) {
  if (!candidate || !liveEvents) return false;
  const events = candidate._events;
  if (!Array.isArray(events)) return false; // legacy aggregated-only history
  const totals = events.reduce((acc, evt) => {
    if (evt?.usage) for (const field of METRICS) acc[field] += evt.usage[field] || 0;
    return acc;
  }, ZERO());
  if (!METRICS.every(field => Number.isSafeInteger(candidate.usage?.[field]) &&
       totals[field] === candidate.usage[field])) return false;
  if (!events.length) return !!liveEvents.hasSession;
  const counts = new Map();
  for (const event of events) {
    const key = usageEventKey(event);
    if (!key) return false;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  for (const [key, n] of counts) {
    if ((liveEvents.counts.get(key) || 0) < n) return false;
  }
  return true;
}
function acceptedLiveEvidence(id, sources) {
  if (!sources?.length) return null;
  // Never retire historical evidence based on an unstable source or a
  // high-water snapshot substituting for the actual current file.
  const stable = sources.filter(source => !source._historical && !source._unstable);
  if (!stable.length) return null;
  const counts = new Map();
  mergeSessionSources(id, stable, [], {
    diagnose: false,
    onAcceptedEvent(event) {
      const key = usageEventKey(event);
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    },
  });
  return { hasSession: true, counts };
}

/**
 * Scans available Codex JSONL and compressed JSONL archives.
 *
 * A historical session is not silently deleted when a source file becomes
 * unavailable. Derived usage is retained locally, *flagged as historical*,
 * and exposed in the report for audit. Pass keepMissing=false to intentionally
 * drop unavailable-source summaries from the local index.
 */
export async function scanCodex(root, {
  showTitles = false, maxFiles = 60000, maxLineBytes = 32 * 1024 * 1024,
  indexFile = undefined, keepMissing = true,
} = {}) {
  root = resolve(root);
  if (indexFile === undefined) indexFile = defaultIndexFile(root);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let oldIndex = {};
  const warnings = [];
  try { if (indexFile) oldIndex = await loadIndex(indexFile, { root, showTitles, timeZone }); }
  catch (error) {
    warnings.push("无法读取本地统计索引，将重新扫描：" + String(error.message || error));
  }
  const nextIndex = {};
  const folders = [join(root, "sessions"), join(root, "archived_sessions")];
  const sessionSources = new Map();
  const addSource = entry => {
    const sources = sessionSources.get(entry.id) || [];
    sources.push(entry);
    sessionSources.set(entry.id, sources);
  };
  let filesSeen = 0, filesParsed = 0, malformedLines = 0;
  let cacheHits = 0, resumedFiles = 0, fullScans = 0, indexedBytes = 0, compressedFiles = 0;
  let forkHeadersDetected = 0;
  let reachedLimit = false;
  for (const folder of folders) {
    if (reachedLimit) break;
    for await (const file of sessionFiles(folder, 5, msg => warnings.push(msg))) {
      filesSeen++;
      if (filesSeen > maxFiles) {
        warnings.push("文件数量超过扫描上限，使用上次保留的历史摘要补全未扫描文件");
        reachedLimit = true;
        break;
      }
      let meta;
      try { meta = await stat(file); }
      catch (error) {
        warnings.push("无法获取日志信息：" + basename(file) + "（" + error.message + "）");
        continue;
      }
      const compressed = file.endsWith(".jsonl.zst");
      const previous = oldIndex[file];
      let entry, mode = "full";
      try {
        if (previous && previous.size === meta.size &&
          previous.mtimeMs === meta.mtimeMs && previous.ctimeMs === meta.ctimeMs &&
          previous.fingerprint === await fingerprint(file, meta.size) &&
          previous.session?._checkpoint && Number.isSafeInteger(previous.session._checkpoint.cursor)) {
          entry = structuredClone(previous.session);
          mode = "cache";
        } else if (!compressed && previous && previous.size < meta.size && previous.size >= 0 &&
          previous.session?._checkpoint &&
          previous.session._checkpoint.cursor <= previous.size &&
          previous.fingerprint === await fingerprint(file, previous.size)) {
          entry = await parseSession(file, { showTitles, maxLineBytes, resume: previous.session });
          mode = "resume";
          indexedBytes += meta.size - previous.session._checkpoint.cursor;
        } else {
          entry = await parseSession(file, { showTitles, maxLineBytes });
          indexedBytes += meta.size;
        }
        const now = await stat(file);
        // A file can still change during scanning. Do not persist a cursor for
        // an unstable file; the next scan will perform a complete reparse.
        if (now.size !== meta.size || now.mtimeMs !== meta.mtimeMs ||
            now.ctimeMs !== meta.ctimeMs) {
          warnings.push("日志扫描过程中发生变化，下次将重新校验：" + basename(file));
          // Preserve the previous stable entry if one exists.
          if (previous?.session) {
            entry = structuredClone(previous.session);
            mode = "cache";
          }
          // Force a complete reparse on the next scan, even when an older
          // stable snapshot was used for this response.
          entry._unstable = true;
        }
        entry.file = file;
        entry.mtime = now.mtimeMs;
        delete entry._historical;
        const signature = mode === "cache" && previous && now.size === previous.size &&
          now.mtimeMs === previous.mtimeMs && now.ctimeMs === previous.ctimeMs
          ? previous.fingerprint : await fingerprint(file, now.size);
        // Unstable new files are counted in this view, but must be reparsed
        // next time. The cache stores an invalid mtime to force that.
        let displayEntry = entry;
        const historicalCeiling = keepMissing
          ? (previous?.highWaterSession || previous?.session) : null;
        const oldVolume = historicalCeiling ? totalTokens(historicalCeiling.usage) : 0;
        if (historicalCeiling && totalTokens(entry.usage) < oldVolume) {
          displayEntry = structuredClone(historicalCeiling);
          displayEntry._historical = true;
          warnings.push("会话源日志相较上次用量减少，暂保留旧摘要：" + basename(file) +
            "。请检查是否发生日志截断、覆盖或解析差异。");
        }
        nextIndex[file] = {
          size: now.size, mtimeMs: entry._unstable ? -1 : now.mtimeMs,
          ctimeMs: now.ctimeMs, fingerprint: signature, session: entry,
          ...(displayEntry !== entry ? { highWaterSession: displayEntry } : {}),
        };
        filesParsed++;
        if (displayEntry._checkpoint?.copiedParentIds?.length) forkHeadersDetected++;
        if (compressed) compressedFiles++;
        if (mode === "cache") cacheHits++;
        else if (mode === "resume") resumedFiles++;
        else fullScans++;
        malformedLines += entry.warnings;
        if (entry._lineWarnings) warnings.push(
          "跳过 " + entry._lineWarnings + " 行超过 " + Math.round(maxLineBytes / (1024 * 1024)) +
          " MiB 的超长记录：" + basename(file));
        addSource(displayEntry);
      } catch (error) {
        warnings.push("无法读取 " + basename(file) + "：" + String(error.message || error));
      }
    }
  }

  let missingFiles = 0, retiredMissingFiles = 0;
  const unresolvedIds = new Set();
  const evidenceById = new Map();
  const retiredPaths = [];
  if (keepMissing) {
    // Live sessions have already been parsed and cached. Reconcile their
    // accepted token events before deciding whether a stale path contains
    // any unique history. Never use a missing source to prove itself.
    for (const [file, cached] of Object.entries(oldIndex)) {
      if (nextIndex[file] || !cached?.session) continue;
      const original = cached.highWaterSession || cached.session;
      let evidence = evidenceById.get(original.id);
      if (evidence === undefined) {
        evidence = acceptedLiveEvidence(original.id, sessionSources.get(original.id));
        evidenceById.set(original.id, evidence || null);
      }
      if (fullyCoveredByLive(original, evidence)) {
        retiredMissingFiles++;
        retiredPaths.push(file);
        // Redundant paths are retired only from the *derived local index*.
        // Source Codex JSONL and compressed archives remain untouched.
        continue;
      }
      missingFiles++;
      unresolvedIds.add(original.id);
      const historical = structuredClone(original);
      historical._historical = true;
      historical.file = file;
      nextIndex[file] = { ...cached, session: historical, missing: true };
      addSource(historical);
    }
  }
  const missingSessionIds = unresolvedIds.size;
  if (missingFiles) warnings.push(
    "有 " + missingFiles + " 条旧索引路径暂未获得完整的现场用量覆盖（涉及 " +
    missingSessionIds + " 个会话 ID），为防漏算保留本机历史摘要。" +
    "可能是日志迁移、部分独立分段或暂时读取失败；请先核对，不建议直接使用 --drop-missing。");

  // Retiring an index key is a local data migration. Copy the original index
  // first so users can roll back. If that backup fails, return this scan's
  // accurate result but do not overwrite the original index.
  let canSaveIndex = true, indexBackupFile = null;
  if (indexFile && !reachedLimit && keepMissing && retiredPaths.length) {
    try {
      indexBackupFile = indexFile + ".before-prune-" +
        new Date().toISOString().replace(/[:.]/g, "-") + ".bak";
      await copyFile(indexFile, indexBackupFile, fsConstants.COPYFILE_EXCL);
    } catch (error) {
      canSaveIndex = false;
      indexBackupFile = null;
      warnings.push("已识别 " + retiredMissingFiles +
        " 条完全被现存日志覆盖的旧索引路径，但无法备份旧索引，暂不写入清理结果：" +
        String(error.message || error));
    }
  }
  if (indexFile && !reachedLimit && canSaveIndex) {
    try { await saveIndex(indexFile, { root, showTitles, timeZone, entries: nextIndex }); }
    catch (error) { warnings.push("无法保存本地统计索引：" + String(error.message || error)); }
  }
  const currentEvents = new Map();
  const sorted = [...sessionSources.entries()].map(([id, entries]) => {
    const events = [];
    const summary = mergeSessionSources(id, entries, warnings, { onAcceptedEvent: event => events.push(event) });
    currentEvents.set(id, events);
    return summary;
  }).sort((a, b) => (b.lastSeen || "").localeCompare(a.lastSeen || ""));
  const inheritedEventsRemoved = reconcileInheritedCopies(sorted, currentEvents);
  const previousBySession = new Map();
  for (const cached of Object.values(oldIndex)) {
    const entry = cached?.highWaterSession || cached?.session;
    if (entry?.id) {
      const sources = previousBySession.get(entry.id) || [];
      sources.push(entry);
      previousBySession.set(entry.id, sources);
    }
  }
  const oldEvents = new Map();
  const oldSessions = [...previousBySession.entries()].map(([id, entries]) => {
    const events = [];
    const result = mergeSessionSources(id, entries, [], {
      diagnose: false, onAcceptedEvent: event => events.push(event),
    });
    oldEvents.set(id, events);
    return result;
  });
  reconcileInheritedCopies(oldSessions, oldEvents);
  const previousTotalTokens = oldSessions.reduce((sum, entry) => sum + totalTokens(entry.usage), 0);
  const currentTotalTokens = sorted.reduce(
    (sum, session) => sum + totalTokens(session.usage), 0);
  if (previousTotalTokens && currentTotalTokens < previousTotalTokens) {
    warnings.push("完整时间范围总 Token 比上次本机索引减少 " +
      (previousTotalTokens - currentTotalTokens).toLocaleString("zh-CN") +
      "，请检查是否主动清理历史缓存、切换数据目录或出现解析错误。");
  }
  if (!filesSeen && !sorted.length) warnings.push(
    "未找到可统计的 Codex 会话日志。请检查 CODEX_HOME、sessions/ 和 archived_sessions/ 路径。");
  return {
    root, scannedAt: new Date().toISOString(), filesSeen, filesParsed,
    previousTotalTokens, currentTotalTokens,
    malformedLines, warnings: warnings.slice(0, 40),
    cacheHits, resumedFiles, fullScans, indexedBytes, compressedFiles,
    forkHeadersDetected, inheritedEventsRemoved,
    mergedSegments: sorted.reduce((n, entry) => n + (entry.segmentsMerged || 0), 0),
    conflictingSources: sorted.reduce((n, entry) => n + (entry.conflictingSources || 0), 0),
    duplicateEventsRemoved: sorted.reduce((n, entry) => n + (entry.duplicateEventsRemoved || 0), 0),
    missingFiles, missingSessionIds, retiredMissingFiles, indexBackupFile,
    historicalSessions: sorted.filter(s => s._historical).length,
    sessions: sorted,
  };
}

export function priceForModel(model, prices) {
  if (!isObj(prices)) return null;
  const key = String(model || "").trim().toLowerCase();
  const clean = key.replace(/^openai[/.]/, "");
  const candidates = [key, clean, "openai/" + clean];
  for (const name of candidates) {
    const p = prices[name];
    if (p && [p.inputPerMillion, p.cachedPerMillion, p.outputPerMillion].every(v => typeof v === "number" && Number.isFinite(v) && v >= 0)) return p;
  }
  return null;
}

export function calculateCost(usage, model, prices) {
  const price = priceForModel(model, prices);
  if (!price) return { known: false, usd: null, savedUSD: null };
  const uncached = Math.max(0, usage.input - usage.cached);
  const usd = (uncached * price.inputPerMillion + usage.cached * price.cachedPerMillion + usage.output * price.outputPerMillion) / 1e6;
  const noCache = (usage.input * price.inputPerMillion + usage.output * price.outputPerMillion) / 1e6;
  return { known: true, usd, savedUSD: noCache - usd };
}

export function priceReport(snapshot, prices) {
  const available = new Set(Object.keys(prices || {}));
  const sessions = snapshot.sessions.map(entry => ({
    id: entry.id, title: entry.title, projectPath: entry.projectPath, project: entry.project,
    started: entry.started, lastSeen: entry.lastSeen, turns: entry.turns,
    source: entry.source, agent: entry.agent || null,
    activity: entry.activity || [], activityPartial: !!entry.activityPartial,
    activitySource: entry.activitySource || "token",
    delegations: entry.delegations || [], delegationPartial: !!entry.delegationPartial,
    usage: entry.usage, warnings: entry.warnings,
    historical: !!entry._historical,
    sourceFiles: entry.sourceFiles || 1,
    segmentsMerged: entry.segmentsMerged || 0,
    conflictingSources: entry.conflictingSources || 0,
    inheritedEventsRemoved: entry.inheritedEventsRemoved || 0,
    buckets: entry.buckets.map(bucket => ({
      ...bucket, pricing: calculateCost(bucket.usage, bucket.model, prices),
    })),
    hours: (entry.hours || []).map(bucket => ({
      ...bucket, pricing: calculateCost(bucket.usage, bucket.model, prices),
    })),
  }));
  return {
    meta: {
      scannedAt: snapshot.scannedAt, root: snapshot.root, filesSeen: snapshot.filesSeen,
      filesParsed: snapshot.filesParsed, malformedLines: snapshot.malformedLines,
      warnings: snapshot.warnings, priceModels: available.size,
      cacheHits: snapshot.cacheHits ?? 0, resumedFiles: snapshot.resumedFiles ?? 0,
      fullScans: snapshot.fullScans ?? 0, indexedBytes: snapshot.indexedBytes ?? 0,
      compressedFiles: snapshot.compressedFiles ?? 0,
      historicalSessions: snapshot.historicalSessions ?? 0,
      missingFiles: snapshot.missingFiles ?? 0,
      missingSessionIds: snapshot.missingSessionIds ?? 0,
      retiredMissingFiles: snapshot.retiredMissingFiles ?? 0,
      forkHeadersDetected: snapshot.forkHeadersDetected ?? 0,
      inheritedEventsRemoved: snapshot.inheritedEventsRemoved ?? 0,
      mergedSegments: snapshot.mergedSegments ?? 0,
      conflictingSources: snapshot.conflictingSources ?? 0,
      duplicateEventsRemoved: snapshot.duplicateEventsRemoved ?? 0,
      previousTotalTokens: snapshot.previousTotalTokens ?? null,
      currentTotalTokens: snapshot.currentTotalTokens ?? null,
    }, sessions,
  };
}
