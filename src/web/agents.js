/* Local, dependency-free Agent tree + task cost attribution + turn timeline.
 * No network access; operates only on the sanitized /api/report payload.
 */
(function (global) {
  "use strict";
  const blank = () => ({ input: 0, cached: 0, output: 0, reasoning: 0 });
  const total = u => (u?.input || 0) + (u?.output || 0);
  const zero = () => ({ usage: blank(), usd: 0, savedUSD: 0, priced: 0, missing: 0, records: 0 });
  const add = (a, b) => {
    for (const key of ["input", "cached", "output", "reasoning"]) a.usage[key] += b.usage[key] || 0;
    for (const key of ["usd", "savedUSD", "priced", "missing", "records"]) a[key] += b[key] || 0;
    return a;
  };
  const safeNumber = value => Number.isFinite(value) ? value : 0;
  const esc = value => String(value ?? "").replace(/[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = value => Math.round(value || 0).toLocaleString("zh-CN");
  const money = value => {
    if (value === 0) return "$0.00";
    const n = Number(value);
    if (n > 0 && n < 0.00000001) return "<$0.00000001";
    return "$" + safeNumber(n).toFixed(n >= 1 ? 3 : n >= 0.01 ? 4 : 7);
  };
  const cost = summary => !summary.priced && summary.missing ? "未定价"
    : (summary.missing ? "≥ " : "") + money(summary.usd);
  const label = session => {
    const agent = session.agent;
    if (!agent) return session.title || "会话 " + session.id.slice(0, 8);
    return agent.taskName || agent.nickname || agent.role || "Agent " + session.id.slice(0, 8);
  };
  function activityInBounds(session, bounds) {
    if (bounds?.invalid) return [];
    const start = bounds?.start ? Date.parse(bounds.start + "T00:00:00") : -Infinity;
    const end = bounds?.end ? (() => {
      const date = new Date(bounds.end + "T00:00:00");
      date.setDate(date.getDate() + 1);
      return date.getTime();
    })() : Infinity;
    const results = [];
    for (const span of session.activity || []) {
      const a = Date.parse(span.start), b = Date.parse(span.end);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b < a || b < start || a >= end) continue;
      const left = Math.max(start, a), right = Math.min(end, b);
      if (right < left) continue;
      results.push({ start: left, end: right, kind: span.kind || "sample" });
    }
    return results;
  }
  function mergeIntervals(intervals) {
    const list = intervals.filter(i => i.end > i.start).sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const span of list) {
      const last = merged.at(-1);
      if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
      else merged.push({ start: span.start, end: span.end });
    }
    return merged;
  }
  function peakParallel(nodes, bounds) {
    const events = [];
    let closed = 0;
    for (const node of nodes) {
      const spans = activityInBounds(node.session, bounds).filter(s => s.kind === "turn" && s.end > s.start);
      if (spans.length) closed++;
      for (const span of mergeIntervals(spans)) {
        events.push([span.start, 1]);
        events.push([span.end, -1]);
      }
    }
    // End before start for equal timestamps; simultaneous boundary is not overlap.
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let active = 0, peak = 0;
    for (const [, delta] of events) {
      active += delta;
      peak = Math.max(peak, active);
    }
    return { peak, closed };
  }
  function analyze(sessions, rows, bounds = {}) {
    const nodes = new Map();
    for (const session of sessions || []) {
      if (!session?.id || nodes.has(session.id)) continue;
      nodes.set(session.id, {
        id: session.id, session, parent: null, children: [], missingParent: false,
        cycleRejected: false, direct: zero(), inclusive: zero(),
        descendants: 0, depth: 0, visible: false, root: null,
      });
    }
    // Only explicit session-meta lineage is accepted. No fallback based on
    // workspace, timestamps, title, agent path, or copied ancestor headers.
    for (const node of nodes.values()) {
      const parentId = node.session.agent?.parentId;
      if (!parentId) continue;
      const parent = nodes.get(parentId);
      if (!parent) { node.missingParent = true; continue; }
      let cursor = parent;
      const seen = new Set();
      while (cursor && cursor !== node && !seen.has(cursor)) {
        seen.add(cursor); cursor = cursor.parent;
      }
      if (cursor === node || parent === node) { node.cycleRejected = true; continue; }
      node.parent = parent;
      parent.children.push(node);
    }
    const active = new Set();
    for (const row of rows || []) {
      const node = nodes.get(row.session?.id);
      if (!node) continue;
      active.add(node.id);
      const p = row.pricing || {}, part = zero();
      for (const key of ["input", "cached", "output", "reasoning"]) part.usage[key] = row.usage?.[key] || 0;
      part.records = 1;
      if (p.known) {
        part.usd = p.usd || 0; part.savedUSD = p.savedUSD || 0; part.priced = 1;
      } else if (total(part.usage)) part.missing = 1;
      add(node.direct, part);
    }
    for (const id of active) {
      let node = nodes.get(id);
      while (node && !node.visible) { node.visible = true; node = node.parent; }
    }
    const roots = [...nodes.values()].filter(n => n.visible && (!n.parent || !n.parent.visible));
    function summarize(node, depth, root) {
      node.depth = depth; node.root = root || node;
      node.inclusive = add(zero(), node.direct);
      let descendants = 0;
      node.children.sort((a, b) => (a.session.started || "").localeCompare(b.session.started || "") || a.id.localeCompare(b.id));
      for (const child of node.children.filter(n => n.visible)) {
        summarize(child, depth + 1, node.root);
        add(node.inclusive, child.inclusive);
        descendants += 1 + child.descendants;
      }
      node.descendants = descendants;
    }
    for (const root of roots) summarize(root, 0, root);
    const visible = [...nodes.values()].filter(n => n.visible);
    const aggregate = roots.reduce((sum, root) => add(sum, root.inclusive), zero());
    roots.sort((a, b) => b.inclusive.usd - a.inclusive.usd ||
      total(b.inclusive.usage) - total(a.inclusive.usage) || a.id.localeCompare(b.id));
    return {
      roots, visible, nodes, activeSessions: active.size,
      linked: visible.filter(n => n.parent && n.parent.visible).length,
      orphaned: visible.filter(n => n.missingParent).length,
      cycles: visible.filter(n => n.cycleRejected).length,
      aggregate, bounds,
    };
  }
  function subtree(root) {
    const result = [];
    function walk(node) {
      if (!node?.visible) return;
      result.push(node);
      for (const child of node.children) walk(child);
    }
    walk(root);
    return result;
  }
  function timeline(nodes, bounds) {
    const rows = nodes.map(node => ({ node, spans: activityInBounds(node.session, bounds) }));
    const all = rows.flatMap(row => row.spans);
    if (!all.length) return '<div class="agent-empty">当前日期区间没有可展示的任务/Token 时间戳。时间线不会臆测空白时间段的执行状态。</div>';
    const first = Math.min(...all.map(x => x.start)), last = Math.max(...all.map(x => x.end));
    const padding = Math.max(1000, (last - first) * .025);
    const left = first - padding, right = last + padding, duration = Math.max(1, right - left);
    const formatTime = ms => new Date(ms).toLocaleString("zh-CN", {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
    });
    const ticks = Array.from({ length: 5 }, (_, i) => {
      const pct = i * 25, when = left + duration * pct / 100;
      return '<span class="agent-time-tick" style="left:' + pct + '%">' + esc(formatTime(when)) + '</span>';
    }).join("");
    const lanes = rows.map(({ node, spans }) => {
      const bars = spans.map(span => {
        const x = (span.start - left) / duration * 100;
        const width = Math.max(.14, (span.end - span.start) / duration * 100);
        const description = span.kind === "turn" ? "完整任务轮次"
          : span.kind === "open" ? "未闭合轮次（仅到最后观测事件）" : "Token 事件时间戳（非持续运行）";
        return '<span class="agent-time-bar agent-time-bar--' + esc(span.kind) +
          '" style="left:' + x.toFixed(4) + '%;width:' + Math.min(width, 100 - x).toFixed(4) +
          '%" title="' + esc(description + " · " + formatTime(span.start) + " → " + formatTime(span.end)) +
          '" aria-label="' + esc(description) + '"></span>';
      }).join("");
      return '<div class="agent-gantt-lane">' +
        '<div class="agent-gantt-label" style="--agent-depth:' + Math.min(node.depth, 8) + '" title="' +
          esc(label(node.session)) + '"><span class="agent-indent">' + (node.depth ? "↳ " : "● ") + '</span>' +
          esc(label(node.session)) + '</div>' +
        '<div class="agent-gantt-track">' + bars + '</div></div>';
    }).join("");
    const concurrency = peakParallel(nodes, bounds);
    return '<div class="agent-timeline-info">最高同时进行 <strong>' +
      (concurrency.closed ? concurrency.peak + ' 个已闭合轮次' : '未知（缺少完整轮次标记）') +
      '</strong> · 完整轮次：实心；未闭合轮次：空心；仅 Token 时间戳：短线。' +
      (nodes.some(n => n.session.activityPartial) ? '<span class="agent-caution">部分超长会话的时间点为抽样展示。</span>' : '') +
      '</div><div class="agent-gantt-scroll" tabindex="0" aria-label="可横向滚动的多 Agent 时间线">' +
      '<div class="agent-gantt">' +
      '<div class="agent-gantt-lane agent-gantt-axis"><div class="agent-gantt-label">Agent / 任务</div>' +
      '<div class="agent-gantt-track">' + ticks + '</div></div>' +
      lanes + '</div></div>';
  }
  function render(graph, { rootId = "", maxRoots = 100 } = {}) {
    if (!graph.roots.length) return '<section class="panel"><h2>父子 Agent 分析</h2><p class="helper">所选范围没有可归属的 Token 记录。请调整时间或项目筛选。</p></section>';
    const selected = graph.roots.find(n => n.id === rootId) || graph.roots.find(n => n.descendants) || graph.roots[0];
    const own = n => cost(n.direct), inclusive = n => cost(n.inclusive);
    const roots = graph.roots.slice(0, maxRoots);
    const summary = '<div class="agent-summary">' +
      '<div><small>当前任务根</small><strong>' + fmt(graph.roots.length) + '</strong></div>' +
      '<div><small>关联的父子 Agent</small><strong>' + fmt(graph.linked) + '</strong></div>' +
      '<div><small>选定范围总 Token</small><strong>' + fmt(total(graph.aggregate.usage)) + '</strong></div>' +
      '<div><small>任务总 API 等效成本</small><strong>' + esc(cost(graph.aggregate)) + '</strong></div>' +
      '</div>';
    const rootRows = roots.map(root =>
      '<tr class="' + (root.id === selected.id ? "agent-selected" : "") + '">' +
      '<td><button type="button" class="agent-task-link" data-agent-root="' + esc(root.id) + '">' +
      esc(label(root.session)) + '</button><div class="secondary-cell">' +
      esc(root.session.project || "未知项目") + ' · ' + esc(root.id.slice(0, 8)) +
      (root.missingParent ? ' · <span class="agent-caution">父会话缺失</span>' : '') +
      '</div></td><td class="num">' + fmt(root.descendants) + '</td>' +
      '<td class="num">' + fmt(total(root.inclusive.usage)) + '</td>' +
      '<td class="num">' + esc(inclusive(root)) + '</td></tr>'
    ).join("");
    const rootTable = '<section class="panel agent-section"><div class="agent-section-head"><div>' +
      '<h2>任务成本归属</h2><p>根任务成本 = 自身 + 所有子孙 Agent。每个会话只在树上计入一次，避免父子汇总重复计费。</p></div>' +
      '<button type="button" class="button ghost" data-agent-export="1">↓ 导出任务成本 CSV</button></div>' +
      '<div class="agent-table-scroll"><table class="data-table"><thead><tr><th>根任务 / 主会话</th><th class="num">子孙 Agent</th><th class="num">Token 总量</th><th class="num">含子孙成本</th></tr></thead>' +
      '<tbody>' + rootRows + '</tbody></table></div>' +
      (graph.roots.length > maxRoots ? '<p class="helper">当前显示前 ' + maxRoots + ' 个根任务（共 ' +
        fmt(graph.roots.length) + ' 个）；CSV 包含全部任务，可用时间、项目等筛选收窄。</p>' : '') +
      '</section>';
    const children = subtree(selected);
    const options = graph.roots.map(root =>
      '<option value="' + esc(root.id) + '"' + (root.id === selected.id ? " selected" : "") + '>' +
      esc(label(root.session).slice(0, 70)) + ' · ' + esc(root.id.slice(0, 8)) + '</option>').join("");
    const treeRows = children.map(node => '<div class="agent-tree-node" style="--agent-depth:' +
      Math.min(node.depth, 8) + '"><div class="agent-node-title"><span class="agent-branch">' +
      (node.depth ? "↳" : "●") + '</span><strong>' + esc(label(node.session)) +
      '</strong><small>' + esc(node.session.agent?.role || (node.depth ? "子 Agent" : "主会话")) +
      (node.cycleRejected ? ' · 循环关联已断开' : '') + '</small></div><div class="agent-node-cost">' +
      '<span>自身 ' + esc(own(node)) + '</span><strong>含子孙 ' + esc(inclusive(node)) + '</strong>' +
      '<small>' + fmt(total(node.direct.usage)) + ' / ' + fmt(total(node.inclusive.usage)) + ' Token</small></div></div>').join("");
    const detail = '<section class="panel agent-section"><div class="agent-section-head"><div>' +
      '<h2>父子 Agent 树</h2><p>树中的“自身成本”仅统计该会话；“含子孙成本”是任务归属，不得将所有层级的汇总值相加。</p></div>' +
      '<label class="agent-root-picker">选择根任务<select id="agent-root-select">' + options + '</select></label></div>' +
      '<div class="agent-tree">' + treeRows + '</div></section>';
    // spawn_agent replies can carry task_name but not the child thread ID.
    // Show these as observed delegation calls, NEVER as proven child nodes.
    const delegations = children.flatMap(node => (node.session.delegations || []).map(item => ({ node, item })))
      .sort((a, b) => b.item.at.localeCompare(a.item.at));
    const delegationRows = delegations.slice(0, 100).map(({ node, item }) =>
      '<tr><td>' + esc(new Date(item.at).toLocaleString("zh-CN")) +
      '</td><td>' + esc(label(node.session)) +
      '</td><td>' + esc(item.taskName || "未命名委派") +
      '</td><td>' + (item.acknowledgedAt ? "已收到工具回复" : "未观察到工具回复") +
      '</td></tr>').join("");
    const delegationPanel = delegations.length
      ? '<section class="panel agent-section"><h2>已记录的 spawn_agent 委派</h2>' +
        '<p class="helper">这些是父会话中实际出现的委派调用，不等同于子 Agent 会话。' +
        '工具回复也不代表子任务执行完成；仅当子日志携带明确 parent_thread_id 时才将其成本关联到树中。</p>' +
        '<div class="agent-table-scroll"><table><thead><tr><th>发起时间</th><th>发起 Agent</th><th>任务名称</th><th>工具响应</th></tr></thead><tbody>' +
        delegationRows + '</tbody></table></div>' +
        (delegations.length > 100 ? '<p class="helper">目前显示最近 100 条（总计 ' + fmt(delegations.length) + ' 条）。</p>' : '') +
        '</section>' : '';
    const gantt = '<section class="panel agent-section"><h2>并行执行时间线</h2>' +
      '<p class="helper">从 Codex 日志的 task_started / task_complete 推导实际轮次区间；无轮次标记时仅画 Token 事件时间点。' +
      '时间线是观察到的会话活动，不代表 API 请求持续时间或全部进程实际运行时间；与模型筛选的费用口径不同。</p>' +
      timeline(children, graph.bounds) + '</section>';
    const diagnostics = graph.orphaned || graph.cycles
      ? '<p class="agent-diagnostics">关联诊断：' + fmt(graph.orphaned) + ' 个子 Agent 的父会话未找到；' +
        fmt(graph.cycles) + ' 处循环父关系已拒绝。未根据时间/项目相似性补造父关系。</p>' : '';
    return summary + diagnostics + rootTable + detail + delegationPanel + gantt;
  }
  function taskCSVRows(graph) {
    const header = ["根任务 ID", "会话 ID", "父 Agent ID", "层级", "任务 / Agent", "角色",
      "项目", "自身输入 Token", "自身缓存 Token", "自身输出 Token", "自身推理 Token",
      "自身总 Token", "自身成本 USD", "自身未定价记录数",
      "含子孙 Token", "含子孙成本 USD", "含子孙未定价记录数", "父会话缺失"];
    const data = [];
    for (const root of graph.roots) {
      for (const node of subtree(root)) {
        const s = node.session, a = node.direct, b = node.inclusive;
        data.push([root.id, s.id, node.parent?.id || s.agent?.parentId || "", node.depth,
          label(s), s.agent?.role || "", s.project || "", a.usage.input, a.usage.cached,
          a.usage.output, a.usage.reasoning, total(a.usage),
          a.missing && !a.priced ? "" : a.usd.toFixed(8), a.missing,
          total(b.usage), b.missing && !b.priced ? "" : b.usd.toFixed(8), b.missing,
          node.missingParent ? "是" : "否"]);
      }
    }
    return [header, ...data];
  }
  global.CodexAgents = { analyze, render, taskCSVRows, activityInBounds, peakParallel, subtree };
})(typeof window !== "undefined" ? window : globalThis);
