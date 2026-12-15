const token = document.querySelector('meta[name="local-token"]').content;
const $ = id => document.getElementById(id);
const state = { report: null, prices: null, page: "overview", days: "30", customStart: "", customEnd: "", singleDate: "", project: "all", model: "all", search: "", projectDetail: null, agentRootId: null, advancedFiltersOpen: false, modelColors: new Map(), trendData: null, trendActiveModel: null, activeTrendTarget: null, pinnedTrendElement: null, trendScrollKey: null, loading: false };
const heading = { overview: "使用概览", projects: "项目分析", models: "模型分析", sessions: "会话明细", agents: "Agent 分析", pricing: "API 价格" };
const fields = ["input", "cached", "output", "reasoning"];

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function emptyUsage() { return { input: 0, cached: 0, output: 0, reasoning: 0 }; }
function addUsage(a, b) { fields.forEach(k => { a[k] += b?.[k] || 0; }); return a; }
function count(u) { return u.input + u.output; }
function fmt(n) { return Intl.NumberFormat("zh-CN").format(Math.round(n || 0)); }
function short(n) {
  n = Number(n || 0);
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return fmt(n);
}
function money(n) {
  const value = Number(n || 0);
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "$0.00";
  if (value < 0.00000001) return "<$0.00000001";
  const digits = value >= 1 ? 3 : value >= 0.01 ? 4 : value >= 0.0001 ? 6 : 8;
  return "$" + value.toFixed(digits);
}
function percent(n) { return (100 * Number(n || 0)).toFixed(1) + "%"; }
function localDate(date) {
  const d = new Date(date), pad = n => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
function shiftLocalDays(offset) {
  // Use local calendar arithmetic at noon to avoid DST midnight transitions.
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  return localDate(date);
}
function validLocalDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const check = new Date(year, month - 1, day, 12);
  return check.getFullYear() === year && check.getMonth() + 1 === month && check.getDate() === day;
}
function dateBounds() {
  if (state.days === "all") return { start: "", end: "" };
  if (state.days === "today") {
    const today = localDate(new Date());
    return { start: today, end: today };
  }
  if (state.days === "single") {
    if (!validLocalDate(state.singleDate)) {
      return { invalid: true, message: "请选择一个有效的日期。" };
    }
    return { start: state.singleDate, end: state.singleDate };
  }
  if (state.days === "custom") {
    if (!validLocalDate(state.customStart) || !validLocalDate(state.customEnd)) {
      return { invalid: true, message: "请选择有效的开始日期和结束日期。" };
    }
    if (state.customStart > state.customEnd) {
      return { invalid: true, message: "开始日期不能晚于结束日期。" };
    }
    return { start: state.customStart, end: state.customEnd };
  }
  const days = Number(state.days);
  if (!Number.isInteger(days) || days < 1) return { invalid: true, message: "时间范围无效。" };
  return { start: shiftLocalDays(1 - days), end: localDate(new Date()) };
}
function syncDateControls() {
  const custom = state.days === "custom";
  const single = state.days === "single";
  $("custom-range").classList.toggle("hidden", !custom);
  $("single-range").classList.toggle("hidden", !single);
  $("date-start").value = state.customStart;
  $("date-end").value = state.customEnd;
  $("single-date").value = state.singleDate;
  const bounds = dateBounds();
  const hint = $("range-hint");
  hint.textContent = custom && bounds.invalid
    ? bounds.message : "包含起止两天，按计算机本地日期统计。";
  hint.classList.toggle("invalid", custom && !!bounds.invalid);
  const singleHint = $("single-hint");
  singleHint.textContent = single && bounds.invalid
    ? bounds.message : "只统计选定当天（本地日期），趋势图自动按 24 小时展示。";
  singleHint.classList.toggle("invalid", single && !!bounds.invalid);
  $("export").disabled = !!bounds.invalid;
}
function syncAdvancedFilters() {
  const active = [];
  if (state.project !== "all") {
    const session = state.report?.sessions.find(s => s.projectPath === state.project);
    active.push("项目：" + (session?.project || "指定项目"));
  }
  if (state.model !== "all") active.push("模型：" + state.model);
  if (state.search) active.push("搜索：" + state.search);
  const chips = $("active-filter-chips");
  chips.textContent = active.length ? active.join("  ·  ") : "所有项目与模型";
  chips.classList.toggle("has-filters", !!active.length);
  const advanced = $("advanced-filters");
  advanced.classList.toggle("hidden", !state.advancedFiltersOpen);
  const toggle = $("toggle-filters");
  toggle.setAttribute("aria-expanded", String(state.advancedFiltersOpen));
  toggle.classList.toggle("has-filters", !!active.length);
  const count = $("filter-count");
  count.textContent = String(active.length);
  count.classList.toggle("hidden", !active.length);
  $("reset-filters").disabled = !active.length;
}
function notify(message, error = false) {
  const el = $("notice");
  if (!message) { el.classList.add("hidden"); return; }
  el.textContent = message;
  el.className = "notice" + (error ? " error" : "");
}
async function request(url, init = {}) {
  const headers = { "X-Local-Token": token, ...(init.body ? { "Content-Type": "application/json" } : {}) };
  const res = await fetch(url, { ...init, headers, cache: "no-store" });
  const json = await res.json();
  if (!res.ok) throw Error(json.error || res.statusText);
  return json;
}
function setRefreshLoading(loading) {
  const button = $("refresh");
  button.disabled = loading;
  button.classList.toggle("is-loading", loading);
  button.setAttribute("aria-label", loading ? "正在扫描日志" : "刷新日志");
  button.setAttribute("title", loading ? "正在扫描日志…" : "刷新日志");
  button.setAttribute("aria-busy", String(loading));
  // Keep the icon markup intact: never replace a fixed-width icon button
  // with the full "刷新日志" label, which used to overlap Export CSV.
}
async function loadReport(force = false) {
  if (state.loading) return;
  state.loading = true;
  setRefreshLoading(true);
  try {
    const [report, prices] = await Promise.all([request("/api/report" + (force ? "?refresh=1" : "")), request("/api/prices")]);
    state.report = report; state.prices = prices;
    const colorModels = [...new Set(report.sessions.flatMap(s => s.buckets.map(b => b.model)))].sort();
    state.modelColors = new Map(colorModels.map((model, index) =>
      [model, index < MODEL_PALETTE.length ? MODEL_PALETTE[index] : null]));
    $("refresh-stamp").textContent = "更新于 " + new Date(report.meta.scannedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    fillFilters();
    render();
    // Successful session merges must never appear as warning banners,
    // including in reports from an older local server process.
    const warnings = (report.meta.warnings || []).filter(message =>
      !/^同 ID 会话已归并 \d+ 个有独立用量的分段：/.test(message));
    if (warnings.length) notify("扫描提醒：" + warnings.join("；"));
    else if (report.meta.malformedLines) notify("已忽略 " + fmt(report.meta.malformedLines) + " 行格式无效的日志。其他数据仍可查看。");
    else notify("");
  } catch (e) { notify("读取失败：" + e.message, true); }
  finally {
    state.loading = false;
    setRefreshLoading(false);
  }
}
function fillFilters() {
  const sessions = state.report?.sessions || [];
  const projects = [...new Map(sessions.filter(s => s.projectPath).map(s => [s.projectPath, s.project])).entries()].sort((a, b) => a[1].localeCompare(b[1], "zh-CN"));
  const models = [...new Set(sessions.flatMap(s => s.buckets.map(b => b.model)))].sort();
  const project = $("project"), model = $("model");
  project.innerHTML = '<option value="all">所有项目</option>' + projects.map(([key, name]) => '<option value="' + escapeHTML(key) + '">' + escapeHTML(name) + "</option>").join("");
  model.innerHTML = '<option value="all">所有模型</option>' + models.map(m => '<option value="' + escapeHTML(m) + '">' + escapeHTML(m) + "</option>").join("");
  if ([...project.options].some(o => o.value === state.project)) project.value = state.project;
  else state.project = project.value = "all";
  if ([...model.options].some(o => o.value === state.model)) model.value = state.model;
  else state.model = model.value = "all";
}

function filtered() {
  const rows = [], bounds = dateBounds(), search = state.search.toLowerCase();
  if (bounds.invalid) return rows;
  for (const session of state.report?.sessions || []) {
    if (state.project !== "all" && session.projectPath !== state.project) continue;
    if (search && ![session.title, session.project, session.projectPath, session.id, ...session.buckets.map(b => b.model)].some(s => String(s || "").toLowerCase().includes(search))) continue;
    if (state.page === "projects" && state.projectDetail && (session.projectPath || "未知项目") !== state.projectDetail) continue;
    for (const bucket of session.buckets) {
      if ((bounds.start && bucket.date < bounds.start) ||
          (bounds.end && bucket.date > bounds.end)) continue;
      if (state.model !== "all" && state.model !== bucket.model) continue;
      rows.push({ ...bucket, session });
    }
  }
  return rows;
}
function aggregate(rows) {
  const usage = emptyUsage();
  let usd = 0, savedUSD = 0, missing = 0, priced = 0;
  rows.forEach(row => {
    addUsage(usage, row.usage);
    if (row.pricing?.known) { usd += row.pricing.usd; savedUSD += row.pricing.savedUSD; priced++; }
    else if (count(row.usage)) missing++;
  });
  return { usage, usd, savedUSD, missing, priced, sessions: new Set(rows.map(r => r.session.id)).size };
}
function metric(label, value, hint, tone) {
  return '<div class="metric"><div class="label">' + escapeHTML(label) + '</div><div class="value ' + (tone || "") + '">' + escapeHTML(value) + '</div><div class="hint">' + escapeHTML(hint) + "</div></div>";
}
function priceText(agg) {
  if (!agg.priced && agg.missing) return "未定价";
  return (agg.missing ? "≥ " : "") + money(agg.usd);
}
function renderMetrics(rows) {
  const a = aggregate(rows), u = a.usage;
  const tokens = count(u);
  const uncached = Math.max(0, u.input - u.cached);
  const hit = u.input ? u.cached / u.input : 0;
  const cachePart = tokens ? 100 * u.cached / tokens : 0;
  const rawPart = tokens ? 100 * uncached / tokens : 0;
  const outputPart = tokens ? 100 * u.output / tokens : 0;
  const saving = a.priced ? (a.missing ? "≥ " : "") + money(a.savedUSD)
    : (a.missing ? "未定价" : "$0.00");
  $("metrics").innerHTML =
    '<article class="metric metric-featured">' +
      '<div class="metric-label">总 Token 用量 <span title="输入 Token 已包含缓存，推理 Token 已包含在输出中" class="metric-help" aria-label="Token 计算说明">ⓘ</span></div>' +
      '<div class="metric-number metric-number-exact" title="完整 Token 用量：' + escapeHTML(fmt(tokens)) + '" aria-label="总 Token 用量：' + escapeHTML(fmt(tokens)) + '">' +
        escapeHTML(fmt(tokens)) + '</div>' +
      '<div class="metric-subline"><span title="' + escapeHTML(fmt(u.input)) + '">输入 <strong>' +
        escapeHTML(short(u.input)) + '</strong></span><i></i><span title="' + escapeHTML(fmt(u.output)) +
        '">输出 <strong>' + escapeHTML(short(u.output)) + '</strong></span></div>' +
      '<div class="token-composition" role="img" aria-label="缓存输入、非缓存输入和输出 Token 的比例">' +
        '<span style="width:' + cachePart.toFixed(4) + '%;background:#4d786a"></span>' +
        '<span style="width:' + rawPart.toFixed(4) + '%;background:#a3b2aa"></span>' +
        '<span style="width:' + outputPart.toFixed(4) + '%;background:#d9dfda"></span></div>' +
    '</article>' +
    '<article class="metric metric-compact">' +
      '<div class="metric-label">缓存命中率 <span title="缓存输入 ÷ 全部输入 Token" class="metric-help" aria-label="缓存命中率说明">ⓘ</span></div>' +
      '<div class="metric-number">' + escapeHTML(percent(hit)) + '</div>' +
      '<p class="metric-note" title="' + escapeHTML(fmt(u.cached)) + ' 个缓存输入 Token">输入 Token 中的缓存占比</p>' +
    '</article>' +
    '<article class="metric metric-compact">' +
      '<div class="metric-label">API 等效成本 <span title="按照公开模型 API 单价估算，不是实际会员账单" class="metric-help" aria-label="API 成本说明">ⓘ</span></div>' +
      '<div class="metric-number">' + escapeHTML(priceText(a)) + '</div>' +
      '<p class="metric-note">' + (a.missing ? escapeHTML("存在 " + a.missing + " 组未定价，金额仅为下限") : "仅为估算，非实际账单") + '</p>' +
      '<p class="metric-secondary">缓存节省 ' + escapeHTML(saving) + '</p>' +
    '</article>';
}
function table(headers, body) {
  return '<div class="table-wrap"><table class="table"><thead><tr>' + headers.map(h => "<th" + (h.right ? ' class="num"' : "") + ">" + escapeHTML(h.text || h) + "</th>").join("") + "</tr></thead><tbody>" + body + "</tbody></table></div>";
}
function section(title, caption, html) {
  return '<section class="panel"><h2>' + escapeHTML(title) + '</h2><p class="caption">' + escapeHTML(caption || "") + "</p>" + html + "</section>";
}
function grouped(rows, group) {
  const map = new Map();
  for (const row of rows) {
    const key = group(row), value = map.get(key) || { key, rows: [] };
    value.rows.push(row);
    map.set(key, value);
  }
  return [...map.values()].map(v => ({ ...v, ...aggregate(v.rows) })).sort((a, b) => count(b.usage) - count(a.usage));
}
function numTd(value) { return '<td class="num">' + escapeHTML(value) + "</td>"; }
function defaultColumns() {
  return [{ text: "名称" }, { text: "输入", right: true }, { text: "缓存输入", right: true }, { text: "非缓存输入", right: true }, { text: "输出", right: true }, { text: "缓存命中率", right: true }, { text: "等效成本", right: true }];
}
function metricCells(g) {
  return numTd(short(g.usage.input)) + numTd(short(g.usage.cached)) +
    numTd(short(g.usage.input - g.usage.cached)) + numTd(short(g.usage.output)) +
    numTd(percent(g.usage.input ? g.usage.cached / g.usage.input : 0)) + numTd(g.missing ? '<缺失价格>' : money(g.usd));
}
function metricCellsRich(g) {
  return numTd(short(g.usage.input)) + numTd(short(g.usage.cached)) +
    numTd(short(g.usage.input - g.usage.cached)) + numTd(short(g.usage.output)) +
    numTd(percent(g.usage.input ? g.usage.cached / g.usage.input : 0)) +
    '<td class="num ' + (g.missing ? "price-unknown" : "") + '">' + escapeHTML(priceText(g)) + "</td>";
}
const MODEL_PALETTE = [
  "#477b70", "#c28e55", "#5b83a9", "#ad7478", "#718d50", "#8c75a7",
  "#b87656", "#5795a0", "#a17e49", "#98769a", "#657e91", "#9b8e58",
];
function colorForModel(model) {
  const mapped = state.modelColors?.get(model);
  if (mapped) return mapped;
  // Deterministic fallback, shared by both charts and stable across filters.
  let hash = 0;
  for (const char of String(model)) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
  return "hsl(" + (((hash >>> 0) * 0.618033988749895 * 360) % 360).toFixed(0) + " 36% 44%)";
}
function utcDay(date) { return new Date(date + "T12:00:00Z"); }
function utcString(date) { return date.toISOString().slice(0, 10); }
function mondayOf(date) {
  const day = utcDay(date);
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return utcString(day);
}
function spanDays(start, end) {
  return Math.round((utcDay(end).getTime() - utcDay(start).getTime()) / 86400000) + 1;
}
function trendKey(day, granularity) {
  if (granularity === "week") return mondayOf(day);
  if (granularity === "month") return day.slice(0, 7);
  return day;
}
function timeline(rows) {
  const bounds = dateBounds();
  if (bounds.invalid) return { buckets: [], models: [], granularity: "day", singleDay: false };
  const allDates = rows.map(r => r.date).sort();
  const start = bounds.start || allDates[0], end = bounds.end || allDates.at(-1);
  if (!start || !end || start > end) return { buckets: [], models: [], granularity: "day", singleDay: false };
  const singleDay = start === end;
  const length = spanDays(start, end);
  const granularity = singleDay ? "hour" : length <= 31 ? "day" : length <= 180 ? "week" : "month";
  const keys = [];
  if (singleDay) {
    for (let hour = 0; hour < 24; hour++) keys.push(String(hour).padStart(2, "0"));
  } else if (granularity === "month") {
    const [year, month] = start.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, 1, 12));
    while (utcString(date).slice(0, 7) <= end.slice(0, 7)) {
      keys.push(utcString(date).slice(0, 7));
      date.setUTCMonth(date.getUTCMonth() + 1);
    }
  } else {
    const day = utcDay(granularity === "week" ? mondayOf(start) : start);
    const step = granularity === "week" ? 7 : 1;
    while (utcString(day) <= end) {
      keys.push(utcString(day));
      day.setUTCDate(day.getUTCDate() + step);
    }
  }
  const buckets = keys.map(key => ({ key, models: new Map(), usage: emptyUsage(), tokens: 0, usd: 0, unpriced: 0, priced: 0 }));
  const lookup = new Map(buckets.map(b => [b.key, b]));
  const allowed = new Set(rows.map(r => JSON.stringify([r.session.id, r.model, r.date])));
  const source = singleDay
    ? [...new Map(rows.map(r => [r.session.id, r.session])).values()]
        .flatMap(s => (s.hours || []).filter(h => allowed.has(JSON.stringify([s.id, h.model, h.date]))))
    : rows;
  for (const item of source) {
    const key = singleDay ? String(item.hour).padStart(2, "0") : trendKey(item.date, granularity);
    const bucket = lookup.get(key);
    if (!bucket) continue;
    const values = bucket.models.get(item.model) || { model: item.model, usage: emptyUsage(), tokens: 0, usd: 0, savedUSD: 0, known: 0, missing: 0 };
    const tokens = count(item.usage);
    values.tokens += tokens;
    bucket.tokens += tokens;
    addUsage(values.usage, item.usage);
    addUsage(bucket.usage, item.usage);
    if (item.pricing?.known) {
      values.usd += item.pricing.usd;
      values.savedUSD += item.pricing.savedUSD || 0;
      bucket.usd += item.pricing.usd;
      values.known++;
      bucket.priced++;
    } else if (tokens > 0) {
      values.missing++;
      bucket.unpriced++;
    }
    bucket.models.set(item.model, values);
  }
  const models = [...new Set(rows.map(r => r.model))].sort();
  return { buckets, models, granularity, singleDay, start, end };
}
function periodLabel(key, granularity) {
  if (granularity === "hour") return key + ":00";
  if (granularity === "month") return key;
  return key.slice(5);
}
function stackedTrend(data, metric) {
  const isCost = metric === "usd";
  const buckets = data.buckets;
  if (!buckets.length) return '<div class="empty">此时间范围没有用量数据</div>';
  const max = Math.max(0, ...buckets.map(b => b[metric === "usd" ? "usd" : "tokens"]));
  const missing = buckets.reduce((total, b) => total + b.unpriced, 0);
  if (isCost && max === 0 && missing) {
    return '<div class="empty"><strong>无法计算等效费用</strong>所选范围的模型缺少价格。可在「API 价格」中设置或同步费率。</div>';
  }
  // Compact columns fit both charts side by side on desktop; narrower screens can scroll.
  const width = Math.max(360, buckets.length * (data.granularity === "hour" ? 19 : 22));
  const columns = buckets.map((bucket, index) => {
    const value = isCost ? bucket.usd : bucket.tokens;
    const height = max > 0 ? value / max * 100 : 0;
    const segments = [...bucket.models.values()].filter(part => (isCost ? part.usd : part.tokens) > 0)
      .sort((a, b) => a.model.localeCompare(b.model)).map(part => {
        const amount = isCost ? part.usd : part.tokens;
        const share = value ? 100 * amount / value : 0;
        const detail = part.model + " · " + (isCost ? money(amount) : fmt(amount) + " Token") +
          " · 占本时段 " + share.toFixed(1) + "%";
        return '<div class="trend-segment" data-model="' + escapeHTML(part.model) +
          '" data-period="' + escapeHTML(bucket.key) + '" data-metric="' + metric +
          '" tabindex="0" role="img" aria-describedby="trend-tooltip" style="height:' +
          share.toFixed(6) + '%;background-color:' + colorForModel(part.model) +
          '" aria-label="' + escapeHTML(detail) + '"></div>';
      }).join("");
    const totalLabel = periodLabel(bucket.key, data.granularity) + " · " +
      (isCost ? money(bucket.usd) : fmt(bucket.tokens) + " Token");
    // Dense hourly and daily data: label meaningful intervals, retaining full titles on hover.
    const stride = data.granularity === "hour" ? 4
      : buckets.length > 24 ? 5 : buckets.length > 14 ? 3 : 1;
    const xLabel = index % stride === 0 || index === buckets.length - 1
      ? periodLabel(bucket.key, data.granularity) : "";
    return '<div class="trend-col" role="group" aria-label="' + escapeHTML(totalLabel) +
      '"><div class="trend-plot"><div class="trend-stack" style="height:' + height.toFixed(4) + '%">' +
      segments + '</div></div><div class="trend-label">' + escapeHTML(xLabel) + "</div></div>";
  }).join("");
  const note = isCost && missing
    ? '<p class="trend-warning">部分模型未定价：图中费用只包含有明确价格的模型，不能视为总费用。</p>' : "";
  const scale = max ? (isCost ? money(max) : short(max) + " Token") : (isCost ? "$0.00" : "0 Token");
  return '<div class="trend-chart"><div class="trend-scale">最高单个时间段：' + escapeHTML(scale) + '</div>' +
    '<div class="trend-scroll" data-metric="' + metric + '" tabindex="0" aria-label="' + (isCost ? "API 等效成本" : "Token") +
    ' 按模型堆叠趋势图，可横向滚动"><div class="trend-bars" style="min-width:' + width + 'px">' +
    columns + "</div></div>" + note + "</div>";
}
function modelLegend(data, rows, metric) {
  const isCost = metric === "usd";
  const groups = grouped(rows, r => r.model)
    .sort((a, b) => (isCost ? b.usd - a.usd : count(b.usage) - count(a.usage)));
  if (!groups.length) return '<span class="trend-legend-empty">暂无模型</span>';
  const grandTotal = Math.max(0, groups.reduce((sum, group) =>
    sum + (isCost ? group.usd : count(group.usage)), 0));
  function item(group) {
    const value = isCost ? group.usd : count(group.usage);
    const share = grandTotal > 0 && (value > 0 || !isCost)
      ? (100 * value / grandTotal).toFixed(1) + "%" : "—";
    const status = isCost && group.missing && !group.priced ? "未定价" : share;
    const tooltip = group.key + " · " + (isCost
      ? (group.priced ? money(group.usd) + (group.missing ? " · 部分未定价" : "") : "未定价")
      : fmt(value) + " Token") + " · " + status;
    return '<span class="trend-legend-item" tabindex="0" data-model="' + escapeHTML(group.key) +
      '" aria-label="' + escapeHTML(tooltip) + '">' +
      '<i class="model-swatch" style="background:' + colorForModel(group.key) + '"></i>' +
      '<span class="trend-legend-name">' + escapeHTML(group.key) + '</span>' +
      '<span class="trend-legend-share' + (status === "未定价" ? " unpriced" : "") +
      '">' + escapeHTML(status) + '</span></span>';
  }
  const shown = 3;
  const visible = groups.slice(0, shown).map(item).join("");
  const extra = groups.length > shown
    ? '<details class="trend-legend-more"><summary title="展开其余模型颜色说明">+' + (groups.length - shown) +
      ' 个模型</summary><div class="trend-legend-popover">' +
      groups.slice(shown).map(item).join("") + '</div></details>' : "";
  return '<div class="trend-legend" aria-label="' +
    (isCost ? "费用" : "Token") + ' 模型颜色说明">' +
    '<span class="trend-legend-heading">模型颜色说明 · ' +
    (isCost ? "费用占比" : "Token 占比") + '</span>' +
    '<div class="trend-legend-grid">' + visible + extra + '</div></div>';
}
function trendPanel(title, caption, data, rows, metric) {
  return '<section class="panel trend-panel">' +
    '<div class="trend-panel-header"><div class="trend-panel-heading">' +
    '<h2>' + escapeHTML(title) + '</h2><p class="caption">' +
    escapeHTML(caption) + '</p></div>' + modelLegend(data, rows, metric) +
    '</div>' + stackedTrend(data, metric) + '</section>';
}
function trendPeriodText(period, data) {
  if (data.granularity === "hour") return data.start + "  " + period + ":00–" + period + ":59（本地时间）";
  if (data.granularity === "day") return period + "（本地日期）";
  if (data.granularity === "week") return period + " 所在周";
  return period + " 月";
}
function trendTooltipHTML(data, metric, periodKey, model) {
  const bucket = data?.buckets.find(item => item.key === periodKey);
  const part = bucket?.models.get(model);
  if (!bucket || !part) return "";
  const isCost = metric === "usd";
  const base = isCost ? bucket.usd : bucket.tokens;
  const value = isCost ? part.usd : part.tokens;
  const share = base > 0 ? value / base : 0;
  const usage = part.usage;
  const unCached = Math.max(0, usage.input - usage.cached);
  const costText = part.known
    ? (part.missing ? "≥ " : "") + money(part.usd)
    : "未定价";
  const savedText = part.known
    ? (part.missing ? "≥ " : "") + money(part.savedUSD)
    : "未定价";
  const missingNote = part.missing
    ? '<div class="trend-tip-warning">该模型在本时段有未定价用量，费用仅包含已知部分。</div>'
    : "";
  const row = (label, value) => '<div class="trend-tip-stat"><span>' + escapeHTML(label) +
    '</span><strong>' + escapeHTML(value) + '</strong></div>';
  const headValue = isCost ? costText : fmt(part.tokens) + " Token";
  return '<div class="trend-tip-head"><span class="trend-tip-swatch" style="background:' +
    colorForModel(model) + '"></span><span class="trend-tip-name">' + escapeHTML(model) +
    '</span><span class="trend-tip-mode">' + (isCost ? "API 费用" : "Token 用量") + '</span></div>' +
    '<div class="trend-tip-period">' + escapeHTML(trendPeriodText(periodKey, data)) + '</div>' +
    '<div class="trend-tip-hero"><div><small>当前模型 / 当前时间段</small><strong>' +
    escapeHTML(headValue) + '</strong></div><div class="trend-tip-share"><small>时段占比</small><strong>' +
    percent(share) + '</strong></div></div>' +
    '<div class="trend-tip-sharebar" aria-hidden="true"><span style="width:' +
    (share * 100).toFixed(3) + '%;background:' + colorForModel(model) + '"></span></div>' +
    '<div class="trend-tip-grid">' +
      row("输入 Token", fmt(usage.input)) +
      row("缓存输入", fmt(usage.cached)) +
      row("非缓存输入", fmt(unCached)) +
      row("输出 Token", fmt(usage.output)) +
      row("其中推理输出", fmt(usage.reasoning)) +
      row("缓存命中率", percent(usage.input ? usage.cached / usage.input : 0)) +
      row("API 等效费用", costText) +
      row("缓存节省估算", savedText) +
    '</div>' +
    missingNote +
    '<div class="trend-tip-foot">输入已包含缓存 Token，推理 Token 已包含在输出中。费用是 API 等效估算，并非订阅账单。</div>';
}
function resetTrendInteraction() {
  state.trendData = null;
  state.trendActiveModel = null;
  state.activeTrendTarget = null;
  state.pinnedTrendElement = null;
  const tooltip = $("trend-tooltip");
  if (tooltip) {
    tooltip.classList.remove("is-visible");
    tooltip.setAttribute("aria-hidden", "true");
  }
}
function highlightTrendModel(model) {
  if (state.trendActiveModel === model) return;
  state.trendActiveModel = model;
  document.querySelectorAll(".trend-segment, .trend-legend-item").forEach(element => {
    const selected = !!model && element.dataset.model === model;
    element.classList.toggle("is-model-active", selected);
    element.classList.toggle("is-model-muted", !!model && !selected);
  });
}
function placeTrendTooltip(clientX, clientY) {
  const tooltip = $("trend-tooltip");
  if (!tooltip) return;
  const width = tooltip.offsetWidth || 336;
  const height = tooltip.offsetHeight || 326;
  const viewportWidth = window.innerWidth || 1280;
  const viewportHeight = window.innerHeight || 800;
  const margin = 12;
  let x = clientX + 20;
  let y = clientY + 16;
  if (x + width + margin > viewportWidth) x = clientX - width - 20;
  if (y + height + margin > viewportHeight) y = clientY - height - 16;
  tooltip.style.left = Math.round(Math.max(margin, Math.min(x, viewportWidth - width - margin))) + "px";
  tooltip.style.top = Math.round(Math.max(margin, Math.min(y, viewportHeight - height - margin))) + "px";
}
function hideTrendTooltip({ force = false } = {}) {
  if (state.pinnedTrendElement && !force) return;
  const tooltip = $("trend-tooltip");
  if (tooltip) {
    tooltip.classList.remove("is-visible");
    tooltip.setAttribute("aria-hidden", "true");
  }
  highlightTrendModel(null);
  state.activeTrendTarget = null;
  if (force) state.pinnedTrendElement = null;
}
function activateTrendTarget(target, event, pinned = false) {
  if (!target || !state.trendData) return;
  const model = target.dataset.model;
  if (!model) return;
  highlightTrendModel(model);
  state.activeTrendTarget = target;
  if (target.classList.contains("trend-legend-item")) {
    if (!state.pinnedTrendElement) hideFloatingTrendTooltip();
    return;
  }
  const html = trendTooltipHTML(state.trendData, target.dataset.metric, target.dataset.period, model);
  if (!html) return;
  const tooltip = $("trend-tooltip");
  if (!tooltip) return;
  if (pinned) state.pinnedTrendElement = target;
  tooltip.innerHTML = html;
  tooltip.classList.add("is-visible");
  tooltip.setAttribute("aria-hidden", "false");
  const rect = event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
    ? { x: event.clientX, y: event.clientY }
    : (() => {
      const bounds = target.getBoundingClientRect();
      return { x: bounds.left + bounds.width / 2, y: bounds.top };
    })();
  placeTrendTooltip(rect.x, rect.y);
}
function hideFloatingTrendTooltip() {
  const tooltip = $("trend-tooltip");
  if (tooltip) {
    tooltip.classList.remove("is-visible");
    tooltip.setAttribute("aria-hidden", "true");
  }
}

function hourlyDetail(data) {
  if (!data.singleDay) return "";
  const body = data.buckets.map(bucket => {
    const usage = bucket.usage;
    const price = bucket.priced ? (bucket.unpriced ? "≥ " : "") + money(bucket.usd)
      : bucket.unpriced ? "未定价" : "$0.00";
    const models = [...bucket.models.values()].sort((a, b) => b.tokens - a.tokens)
      .map(model => '<span class="hour-model"><i class="model-swatch" style="background:' +
        colorForModel(model.model) + '"></i>' + escapeHTML(model.model) + '</span>').join("");
    return '<tr><td class="primary-cell">' + escapeHTML(bucket.key + ":00–" + bucket.key + ":59") +
      '</td>' + numTd(fmt(usage.input)) + numTd(fmt(usage.cached)) +
      numTd(fmt(usage.output)) + numTd(fmt(bucket.tokens)) +
      numTd(percent(usage.input ? usage.cached / usage.input : 0)) +
      '<td class="num ' + (bucket.unpriced ? "price-unknown" : "") + '">' + escapeHTML(price) + '</td>' +
      '<td><div class="hour-models">' + models + '</div></td></tr>';
  }).join("");
  return section("逐小时明细", "按本地时间 00:00–23:59 汇总；包含零用量小时，费用仅统计已定价模型",
    table([{ text: "小时" }, { text: "输入", right: true }, { text: "缓存输入", right: true },
      { text: "输出", right: true }, { text: "总 Token", right: true },
      { text: "缓存命中率", right: true }, { text: "等效费用", right: true }, { text: "使用模型" }], body));
}
function cachePanel(rows) {
  const a = aggregate(rows), u = a.usage;
  const rate = u.input ? u.cached / u.input : 0;
  return '<div class="stat-row"><span>缓存输入 Token</span><span class="num">' + fmt(u.cached) + '</span></div>' +
    '<div class="progress"><div class="progress-fill" style="width:' + (rate * 100).toFixed(2) + '%"></div></div>' +
    '<div class="stat-row"><span>非缓存输入 Token</span><span class="num">' + fmt(Math.max(0, u.input - u.cached)) + '</span></div>' +
    '<div class="stat-row"><span>输出 Token（含推理）</span><span class="num">' + fmt(u.output) + '</span></div>' +
    '<div class="stat-row"><span>其中 Reasoning Token</span><span class="num">' + fmt(u.reasoning) + '</span></div>' +
    '<div class="stat-row"><span>缓存节省（API 等效）</span><span class="num highlight">' + (a.priced ? (a.missing ? "≥ " : "") + money(a.savedUSD) : "未定价") + '</span></div>';
}
function overviewModels(rows) {
  const groups = grouped(rows, row => row.model).slice(0, 4);
  const total = Math.max(1, rows.reduce((sum, row) => sum + count(row.usage), 0));
  const body = groups.length ? groups.map(group => {
    const ratio = Math.min(100, 100 * count(group.usage) / total);
    return '<div class="overview-model-row">' +
      '<span class="overview-model-name" title="' + escapeHTML(group.key) +
        '"><i class="model-swatch" style="background:' + colorForModel(group.key) +
        '"></i>' + escapeHTML(group.key) + '</span>' +
      '<span class="overview-model-track"><i style="width:' + ratio.toFixed(3) + '%"></i></span>' +
      '<span class="overview-model-ratio">' + ratio.toFixed(1) + '%</span></div>';
  }).join("") : '<p class="overview-nodata">当前范围没有模型用量</p>';
  return '<section class="overview-card">' +
    '<header class="overview-card-head"><h2>主要模型</h2><button type="button" class="overview-link" data-page-open="models">查看全部 <span aria-hidden="true">→</span></button></header>' +
    '<div class="overview-model-list">' + body + '</div></section>';
}
function overviewRecent(rows) {
  const groups = grouped(rows, row => row.session.id)
    .sort((a, b) => (b.rows[0].session.lastSeen || "").localeCompare(a.rows[0].session.lastSeen || ""))
    .slice(0, 4);
  const body = groups.length ? groups.map(group => {
    const session = group.rows[0].session;
    const time = session.lastSeen ? new Date(session.lastSeen).toLocaleString("zh-CN", {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }) : "未知";
    return '<button type="button" class="overview-session" data-session="' +
      escapeHTML(session.id) + '" title="查看单独会话详情">' +
      '<span class="overview-session-main"><strong>' + escapeHTML(session.title) +
      '</strong><small>' + escapeHTML(session.project || "未知项目") + '</small></span>' +
      '<span class="overview-session-meta"><span>' + escapeHTML(short(count(group.usage))) +
      ' Token</span><small>' + escapeHTML(time) + '</small></span></button>';
  }).join("") : '<p class="overview-nodata">当前范围没有会话用量</p>';
  return '<section class="overview-card">' +
    '<header class="overview-card-head"><h2>最近会话</h2><button type="button" class="overview-link" data-page-open="sessions">查看全部 <span aria-hidden="true">→</span></button></header>' +
    '<div class="overview-recent-list">' + body + '</div></section>';
}
function renderOverview(rows) {
  const data = timeline(rows);
  state.trendData = data;
  const label = data.granularity === "hour" ? "逐小时 · 00:00–23:00"
    : data.granularity === "day" ? "逐日" : data.granularity === "week" ? "按周" : "按月";
  const byHour = data.singleDay
    ? '<details class="overview-disclosure"><summary><strong>逐小时明细</strong>' +
        '<span>查看 00:00–23:59 的完整输入、缓存与成本</span>' +
        '<i aria-hidden="true">⌄</i></summary><div class="overview-disclosure-body">' +
          hourlyDetail(data) + '</div></details>' : "";
  return '<div class="trend-dual">' +
      trendPanel("Token 使用趋势", label + " · 模型用量堆叠", data, rows, "tokens") +
      trendPanel("API 等效费用趋势", label + " · 模型费用堆叠 · USD", data, rows, "usd") +
    '</div>' +
    '<div class="overview-bottom">' + overviewModels(rows) + overviewRecent(rows) + '</div>' +
    byHour +
    '<details class="overview-disclosure"><summary><strong>缓存与输入构成</strong>' +
      '<span>查看详细缓存数据与节省估算</span><i aria-hidden="true">⌄</i></summary>' +
      '<div class="overview-disclosure-body"><section class="panel"><h2>缓存效率明细</h2>' +
      cachePanel(rows) + '</section></div></details>';
}

function renderProjectTable(rows) {
  const groups = grouped(rows, r => r.session.projectPath || "未知项目");
  const body = groups.map(g => {
    const s = g.rows[0].session;
    return '<tr><td class="primary-cell"><button type="button" class="project-link" data-project-open="' + escapeHTML(g.key) + '">' +
      '<span>' + escapeHTML(s.project) + '</span><span aria-hidden="true" class="project-arrow">↗</span></button>' +
      '<div class="secondary-cell" title="' + escapeHTML(g.key) + '">' + escapeHTML(g.key) +
      '</div><div class="secondary-cell">' + fmt(g.sessions) + " 个会话 · " + fmt(g.rows.length) + " 个用量记录</div></td>" + metricCellsRich(g) + "</tr>";
  }).join("");
  return section("项目清单", "点击项目名称，查看该项目各个模型的 Token、缓存命中率及 API 等效成本", table(defaultColumns(), body));
}
function renderProjectDetail(rows) {
  const first = rows[0]?.session;
  const name = first?.project || state.projectDetail?.split(/[\\/]/).pop() || "未知项目";
  const total = aggregate(rows);
  const groups = grouped(rows, r => r.model);
  const tokenTotal = Math.max(1, count(total.usage));
  const breakdown = groups.map(g => {
    const share = 100 * count(g.usage) / tokenTotal;
    return '<tr><td class="primary-cell"><span class="chip">' + escapeHTML(g.key) +
      '</span><div class="secondary-cell">' + fmt(g.sessions) + ' 个会话</div></td>' +
      metricCellsRich(g) +
      '<td class="num"><div class="ratio"><span>' + share.toFixed(1) + '%</span><div class="progress tiny"><div class="progress-fill" style="width:' + share.toFixed(2) + '%"></div></div></div></td></tr>';
  }).join("");
  const heading = '<div class="breadcrumb"><button type="button" class="back-link" data-project-back="1">← 返回项目列表</button>' +
    '<span>/</span><strong>' + escapeHTML(name) + '</strong></div>' +
    '<div class="project-heading"><div><h2>' + escapeHTML(name) + '</h2>' +
    '<div class="codeish">' + escapeHTML(state.projectDetail) + '</div></div>' +
    '<div class="project-summary"><span>' + fmt(groups.length) + ' 个模型</span><span>' + fmt(total.sessions) + ' 个会话</span><strong>' +
    escapeHTML(priceText(total)) + '</strong></div></div>';
  return heading +
    section("模型消耗明细", "本项目按模型分组的真实 Token 数据；点击下方会话可继续查看单个对话", table(
      [...defaultColumns(), { text: "Token 占比", right: true }], breakdown)) +
    renderDateTable(rows) +
    renderSessionTable(rows);
}

function renderModelTable(rows) {
  const groups = grouped(rows, r => r.model);
  return section("模型使用情况", "输入缓存、非缓存输入和输出分开计价", table(defaultColumns(),
    groups.map(g => '<tr><td class="primary-cell"><span class="chip">' + escapeHTML(g.key) + "</span></td>" + metricCellsRich(g) + "</tr>").join("")));
}
function renderDateTable(rows) {
  const groups = grouped(rows, r => r.date).sort((a, b) => b.key.localeCompare(a.key));
  return section("日期明细", "按本地日期统计，而不是按会话开始时间粗略归类", table(defaultColumns(),
    groups.map(g => '<tr><td class="primary-cell">' + escapeHTML(g.key) + "</td>" + metricCellsRich(g) + "</tr>").join("")));
}
function renderSessionTable(rows, limit = Infinity) {
  const groups = grouped(rows, r => r.session.id).sort((a, b) => (b.rows[0].session.lastSeen || "").localeCompare(a.rows[0].session.lastSeen || ""));
  const selected = groups.slice(0, limit);
  const body = selected.map(g => {
    const s = g.rows[0].session;
    return '<tr class="clickable" data-session="' + escapeHTML(s.id) + '" title="点击查看单独会话">' +
      '<td class="primary-cell">' + escapeHTML(s.title) +
      '<div class="secondary-cell">' + escapeHTML(s.project + " · " + new Date(s.lastSeen).toLocaleString("zh-CN")) +
      '</div></td><td class="num">' + fmt(s.turns) + "</td>" + metricCellsRich(g) + "</tr>";
  }).join("");
  return section(limit === Infinity ? "单独会话" : "最近会话", "点击任何一行查看按模型、日期拆分的用量及成本", table([{ text: "会话" }, { text: "消息轮次", right: true }, ...defaultColumns().slice(1)], body));
}
function renderAgents(rows) {
  if (!window.CodexAgents) return '<section class="panel"><h2>Agent 分析不可用</h2><p>请重新加载本地页面以载入 Agent 分析模块。</p></section>';
  const graph = window.CodexAgents.analyze(state.report?.sessions || [], rows, dateBounds());
  state.agentGraph = graph;
  return window.CodexAgents.render(graph, { rootId: state.agentRootId });
}
function renderPricing(rows) {
  const models = [...new Set((state.report?.sessions || []).flatMap(s => s.buckets.map(b => b.model)))].sort();
  const rates = state.prices?.models || {};
  const options = models.map(m => '<option value="' + escapeHTML(m) + '">' + escapeHTML(m) + "</option>").join("");
  const current = models.map(model => {
    const key = model.toLowerCase().trim().replace(/^openai[/.]/, "");
    const rate = rates[model] || rates[key] || rates["openai/" + key];
    const cells = rate
      ? numTd(money(rate.inputPerMillion)) + numTd(money(rate.cachedPerMillion)) + numTd(money(rate.outputPerMillion))
      : '<td colspan="3" class="price-unknown">未定价（不计入成本估算）</td>';
    return '<tr><td class="primary-cell"><span class="chip">' + escapeHTML(model) + "</span></td>" + cells + "</tr>";
  }).join("");
  const missing = models.filter(model => {
    const key = model.toLowerCase().trim().replace(/^openai[/.]/, "");
    return !rates[model] && !rates[key] && !rates["openai/" + key];
  });
  const source = "费用基于 OpenAI 官方 Standard API 单价 · 内置价格核对于 " + (state.prices?.officialCheckedAt || "2026-11-22") +
    " · " + (state.prices?.source || "官方内置") + (state.prices?.updatedAt ? " · 外部同步于 " + new Date(state.prices.updatedAt).toLocaleString("zh-CN") : "");
  const warning = missing.length
    ? '<div class="notice inline-notice"><strong>' + missing.length + ' 个模型没有对应价格</strong><p>无法给这些模型计算等效成本：' +
      missing.map(escapeHTML).join('、') + '。可尝试同步或在下方手动指定其 API 费率。</p></div>'
    : '<p class="helper">当前日志中的模型均有可用价格；若使用了非 Standard 计费档位，请手动调整。</p>';
  return section("同步公开 API 单价", source,
      warning + '<p class="helper">内置模型价格无需联网即可估算。点击同步会从 LiteLLM 获取缺失模型的价格，不发送 Codex 日志、项目路径或认证数据。官方内置价格优先于第三方目录；手动设置优先于两者。<a href="https://developers.openai.com/api/docs/pricing" target="_blank" rel="noopener noreferrer">查看官方 API 价格</a></p>' +
      '<button id="sync-prices" class="button primary" type="button">同步其他模型价格</button>') +
    section("手动覆盖模型价格", "单位 USD / 100 万 Token。手动保存只写入用户目录中的 prices.json。",
      '<form id="price-form" class="form-grid"><label>模型<input class="form-input" list="model-prices" name="model" placeholder="例如 gpt-5.1-codex" required><datalist id="model-prices">' + options +
      '</datalist></label><label>普通输入<input class="form-input" type="number" name="input" min="0" step="any" required></label>' +
      '<label>缓存输入<input class="form-input" type="number" name="cached" min="0" step="any" required></label>' +
      '<label>输出<input class="form-input" type="number" name="output" min="0" step="any" required></label>' +
      '<button type="submit" class="button">保存费率</button></form>') +
    section("已检测模型的单价表", "该表仅包含从本地会话日志中检测到的模型", table(
      [{ text: "模型" }, { text: "普通输入 / M", right: true }, { text: "缓存输入 / M", right: true }, { text: "输出 / M", right: true }], current));
}
// Trend charts show the latest (rightmost) period when first displayed.
// If a refresh happens while the user is exploring older data, retain each
// chart's manual position; keep following the latest only when already at end.
function trendViewKey() {
  return JSON.stringify([
    state.days, state.customStart, state.customEnd, state.singleDate,
    state.project, state.model, state.search,
  ]);
}
function trendScrollElements() {
  return [...($("content").querySelectorAll?.(".trend-scroll") || [])];
}
function snapshotTrendScroll(key) {
  if (state.trendScrollKey !== key) return null;
  const positions = new Map();
  for (const element of trendScrollElements()) {
    const end = Math.max(0, element.scrollWidth - element.clientWidth);
    positions.set(element.dataset.metric, {
      left: element.scrollLeft,
      atEnd: end - element.scrollLeft <= 12,
    });
  }
  return positions;
}
function restoreTrendScroll(key, positions) {
  if (state.page !== "overview") {
    state.trendScrollKey = null;
    return;
  }
  state.trendScrollKey = key;
  for (const element of trendScrollElements()) {
    const max = Math.max(0, element.scrollWidth - element.clientWidth);
    const previous = positions?.get(element.dataset.metric);
    element.scrollLeft = previous && !previous.atEnd
      ? Math.max(0, Math.min(previous.left, max))
      : max;
  }
}

function render() {
  const scrollKey = trendViewKey();
  const previousScroll = state.page === "overview" ? snapshotTrendScroll(scrollKey) : null;
  $("page-title").textContent = state.page === "projects" && state.projectDetail ? "项目明细" : heading[state.page];
  document.querySelectorAll(".nav-item").forEach(b => b.classList.toggle("active", b.dataset.page === state.page));
  syncDateControls();
  syncAdvancedFilters();
  resetTrendInteraction();
  if (!state.report) return;
  const rows = filtered();
  const active = aggregate(rows);
  const meta = state.report.meta || {};
  $("subtitle").textContent = fmt(active.sessions) + " 个会话 · 统计来自本地 Codex 日志" +
    (meta.conflictingSources ? " · " + fmt(meta.conflictingSources) + " 份数据需核对" : "");
  $("scan-details-body").textContent =
    "日志：" + fmt(meta.filesParsed || 0) + " 个文件" +
    "\n完整读取：" + fmt(meta.fullScans || 0) +
    " · 增量续读：" + fmt(meta.resumedFiles || 0) +
    " · 索引命中：" + fmt(meta.cacheHits || 0) +
    "\n压缩归档：" + fmt(meta.compressedFiles || 0) +
    " · 归并分段：" + fmt(meta.mergedSegments || 0) +
    " · 祖先复制事件去重：" + fmt(meta.inheritedEventsRemoved || 0) +
    "\n历史缓存：" + fmt(meta.historicalSessions || 0) +
    " · 待核对旧路径：" + fmt(meta.missingFiles || 0) +
    (meta.retiredMissingFiles ? " · 已核验旧路径：" + fmt(meta.retiredMissingFiles) : "") +
    " · 重叠冲突：" + fmt(meta.conflictingSources || 0) +
    "\n扫描时间：" + (meta.scannedAt ? new Date(meta.scannedAt).toLocaleString("zh-CN") : "未知");
  renderMetrics(rows);
  let html;
  if (state.page === "overview") html = renderOverview(rows);
  else if (state.page === "projects") html = state.projectDetail ? renderProjectDetail(rows) : renderProjectTable(rows) + renderDateTable(rows);
  else if (state.page === "models") html = renderModelTable(rows) + renderDateTable(rows);
  else if (state.page === "sessions") html = renderSessionTable(rows);
  else if (state.page === "agents") html = renderAgents(rows);
  else html = renderPricing(rows);
  const bounds = dateBounds();
  const showEmptySingleDay = state.page === "overview" && !bounds.invalid &&
    bounds.start && bounds.start === bounds.end;
  if (!rows.length && state.page !== "pricing" && !showEmptySingleDay) {
    html = (state.page === "projects" && state.projectDetail ? '<div class="breadcrumb"><button type="button" class="back-link" data-project-back="1">← 返回项目列表</button></div>' : "") +
      '<div class="panel empty"><strong>' + (dateBounds().invalid ? "日期范围无效" : "当前筛选范围没有日志用量") +
      '</strong>' + (dateBounds().invalid ? escapeHTML(dateBounds().message) : "请检查 Codex 会话目录、日期和模型筛选。") + '</div>';
  }
  $("content").innerHTML = html;
  restoreTrendScroll(scrollKey, previousScroll);
  if (state.page === "pricing") wirePricing();
}
function showSession(id) {
  const s = state.report?.sessions.find(x => x.id === id);
  if (!s) return;
  $("details-title").textContent = s.title;
  const rows = s.buckets.map(b => ({ ...b, session: s }));
  const a = aggregate(rows);
  $("details-body").innerHTML =
    '<div class="helper">项目：' + escapeHTML(s.projectPath || s.project) + '</div>' +
    '<div class="helper">会话 ID：<span class="codeish">' + escapeHTML(s.id) + '</span></div>' +
    '<div class="helper">开始于：' + escapeHTML(s.started ? new Date(s.started).toLocaleString("zh-CN") : "未知") +
    ' · 最后活跃：' + escapeHTML(s.lastSeen ? new Date(s.lastSeen).toLocaleString("zh-CN") : "未知") + '</div>' +
    '<div class="details-grid">' +
    [
      ["输入 Token", fmt(a.usage.input)], ["缓存输入", fmt(a.usage.cached)],
      ["非缓存输入", fmt(a.usage.input - a.usage.cached)], ["输出 Token", fmt(a.usage.output)],
      ["推理 Token（含在输出中）", fmt(a.usage.reasoning)], ["API 等效成本", priceText(a)],
    ].map(([label, value]) => '<div class="details-cell"><small>' + escapeHTML(label) + '</small><strong>' + escapeHTML(value) + '</strong></div>').join("") +
    "</div>" +
    section("本会话按日期与模型拆分", "读取的是模型调用的增量 Token 快照", table(
      [{ text: "日期" }, { text: "模型" }, { text: "输入", right: true }, { text: "缓存", right: true }, { text: "输出", right: true }, { text: "成本", right: true }],
      rows.map(r => '<tr><td>' + escapeHTML(r.date) + '</td><td><span class="chip">' + escapeHTML(r.model) + "</span></td>" +
        numTd(fmt(r.usage.input)) + numTd(fmt(r.usage.cached)) + numTd(fmt(r.usage.output)) +
        numTd(r.pricing?.known ? money(r.pricing.usd) : "未定价") + "</tr>").join("")
    ));
  $("details").showModal();
}
function wirePricing() {
  $("sync-prices")?.addEventListener("click", async e => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = "正在同步…";
    try { state.prices = await request("/api/prices/sync", { method: "POST" }); notify("已同步 " + Object.keys(state.prices.models || {}).length + " 个模型价格；这不是实际会员账单。"); await loadReport(); }
    catch (error) { notify("价格同步失败：" + error.message, true); btn.disabled = false; btn.textContent = "↻ 同步最新公开价格"; }
  });
  $("price-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const payload = { model: String(form.get("model")).trim(), rates: { inputPerMillion: Number(form.get("input")), cachedPerMillion: Number(form.get("cached")), outputPerMillion: Number(form.get("output")) } };
    try { state.prices = await request("/api/prices/manual", { method: "POST", body: JSON.stringify(payload) }); notify("模型费率已保存"); await loadReport(); }
    catch (error) { notify("保存失败：" + error.message, true); }
  });
}
function excelSafe(s) {
  const value = String(s ?? "");
  return /^[\s]*[=+\-@\t\r]/.test(value) ? "'" + value : value;
}
function csvValue(s) { return '"' + excelSafe(s).replaceAll('"', '""') + '"'; }
function downloadAgentCSV() {
  if (!window.CodexAgents) return;
  const graph = window.CodexAgents.analyze(state.report?.sessions || [], filtered(), dateBounds());
  if (dateBounds().invalid) return;
  const lines = window.CodexAgents.taskCSVRows(graph);
  const csv = "\ufeff" + lines.map(line => line.map(csvValue).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const element = document.createElement("a");
  element.href = url;
  element.download = "codex-agent-tasks-" + localDate(new Date()) + ".csv";
  element.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
function downloadCSV() {
  const rows = filtered();
  const header = ["会话 ID", "会话标题", "项目", "项目路径", "模型", "日期", "输入 Token", "缓存输入", "非缓存输入", "输出 Token", "其中推理输出", "缓存命中率", "API 等效成本 USD", "缓存节省 USD", "价格已知"];
  const data = rows.map(r => {
    const u = r.usage, p = r.pricing || {};
    return [r.session.id, r.session.title, r.session.project, r.session.projectPath, r.model, r.date, u.input, u.cached, u.input - u.cached, u.output, u.reasoning,
      percent(u.input ? u.cached / u.input : 0), p.known ? p.usd.toFixed(8) : "", p.known ? p.savedUSD.toFixed(8) : "", p.known ? "是" : "否"];
  });
  const text = "\ufeff" + [header, ...data].map(line => line.map(csvValue).join(",")).join("\r\n");
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "codex-usage-" + localDate(new Date()) + ".csv"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
document.querySelectorAll("[data-page]").forEach(button => button.addEventListener("click", () => {
  state.page = button.dataset.page;
  state.projectDetail = null;
  render();
}));
$("toggle-filters").addEventListener("click", () => {
  state.advancedFiltersOpen = !state.advancedFiltersOpen;
  syncAdvancedFilters();
});
$("reset-filters").addEventListener("click", () => {
  state.project = "all";
  state.model = "all";
  state.search = "";
  state.projectDetail = null;
  $("project").value = "all";
  $("model").value = "all";
  $("search").value = "";
  render();
});
$("days").addEventListener("change", e => {
  state.days = e.target.value;
  if (state.days === "custom" && !state.customStart && !state.customEnd) {
    state.customStart = shiftLocalDays(-29);
    state.customEnd = localDate(new Date());
  }
  if (state.days === "single" && !state.singleDate) {
    state.singleDate = localDate(new Date());
  }
  render();
});
for (const [id, key] of [["date-start", "customStart"], ["date-end", "customEnd"], ["single-date", "singleDate"]]) {
  $("" + id).addEventListener("change", e => { state[key] = e.target.value; render(); });
}
$("project").addEventListener("change", e => { state.project = e.target.value; render(); });
$("model").addEventListener("change", e => { state.model = e.target.value; render(); });
$("search").addEventListener("input", e => { state.search = e.target.value.trim(); render(); });
$("refresh").addEventListener("click", () => loadReport(true));
$("export").addEventListener("click", downloadCSV);
$("close-details").addEventListener("click", () => $("details").close());
// Delegated handlers survive rerenders of the locally generated chart HTML.
// A click pins the tooltip (useful for touch), Escape and outside clicks dismiss.
$("content").addEventListener("pointerover", event => {
  if (state.pinnedTrendElement) return;
  const target = event.target.closest(".trend-segment, .trend-legend-item");
  if (target) activateTrendTarget(target, event);
});
$("content").addEventListener("pointermove", event => {
  if (state.pinnedTrendElement) return;
  const target = event.target.closest(".trend-segment");
  if (target && state.trendData) {
    if (state.activeTrendTarget !== target || !$("trend-tooltip").classList.contains("is-visible")) {
      activateTrendTarget(target, event);
    } else {
      placeTrendTooltip(event.clientX, event.clientY);
    }
  }
});
$("content").addEventListener("pointerout", event => {
  if (state.pinnedTrendElement) return;
  const current = event.target.closest(".trend-segment, .trend-legend-item");
  if (!current) return;
  const next = event.relatedTarget?.closest?.(".trend-segment, .trend-legend-item");
  if (current === next) return;
  if (next) activateTrendTarget(next);
  else hideTrendTooltip();
});
$("content").addEventListener("focusin", event => {
  const target = event.target.closest(".trend-segment, .trend-legend-item");
  if (target && !state.pinnedTrendElement) activateTrendTarget(target);
});
$("content").addEventListener("focusout", event => {
  if (state.pinnedTrendElement) return;
  const next = event.relatedTarget?.closest?.(".trend-segment, .trend-legend-item");
  if (!next) hideTrendTooltip();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") hideTrendTooltip({ force: true });
});
$("content").addEventListener("change", e => {
  if (e.target.id === "agent-root-select") {
    state.agentRootId = e.target.value;
    render();
  }
});
$("content").addEventListener("click", e => {
  const agentRoot = e.target.closest("[data-agent-root]");
  if (agentRoot) {
    state.agentRootId = agentRoot.dataset.agentRoot;
    render();
    return;
  }
  if (e.target.closest("[data-agent-export]")) { downloadAgentCSV(); return; }
  const pageLink = e.target.closest("[data-page-open]");
  if (pageLink) {
    state.page = pageLink.dataset.pageOpen;
    state.projectDetail = null;
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
    return;
  }
  const trend = e.target.closest(".trend-segment");
  if (trend) {
    if (state.pinnedTrendElement === trend) hideTrendTooltip({ force: true });
    else { state.pinnedTrendElement = null; activateTrendTarget(trend, e, true); }
    return;
  }
  if (state.pinnedTrendElement) hideTrendTooltip({ force: true });
  const project = e.target.closest("[data-project-open]");
  if (project) {
    state.page = "projects";
    state.projectDetail = project.dataset.projectOpen;
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
    return;
  }
  if (e.target.closest("[data-project-back]")) {
    state.projectDetail = null;
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
    return;
  }
  const row = e.target.closest("[data-session]");
  if (row) showSession(row.dataset.session);
});
loadReport(true);
setInterval(() => { if (!document.hidden && $("details").open === false) loadReport(false); }, 60_000);
