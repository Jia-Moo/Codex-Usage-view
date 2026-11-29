import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const load = file => readFile(join(root, "src", "web", file), "utf8");

test("redesigned homepage keeps all controls and adds progressive disclosure", async () => {
  const html = await load("index.html");
  const requiredIds = [
    "page-title", "subtitle", "days", "project", "model", "search",
    "toggle-filters", "filter-count", "active-filter-chips", "advanced-filters",
    "reset-filters", "scan-details-body", "single-range", "single-date",
    "custom-range", "date-start", "date-end", "range-hint", "single-hint",
    "refresh", "refresh-stamp", "export", "notice", "metrics", "content",
    "details", "details-body", "details-title", "close-details", "trend-tooltip",
  ];
  for (const id of requiredIds) {
    const matches = html.match(new RegExp('id="' + id + '"', "g")) || [];
    assert.equal(matches.length, 1, "control " + id + " must exist once");
  }
  assert.match(html, /aria-controls="advanced-filters"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /<details class="scan-popover">/);
  assert.match(html, /<option value="single">指定某一天<\/option>/);
  assert.match(html, /<option value="custom">自定义时间范围<\/option>/);
  assert.match(html, /<button id="export"/);
  assert.match(html, /data-page="pricing"/);
  assert.match(html, /data-page="sessions"/);
  assert.match(html, /id="trend-tooltip"/);
  assert.ok(html.indexOf('href="/styles.css"') < html.indexOf('href="/design.css"'));
  assert.doesNotMatch(html, /https:\/\/(?:fonts|cdn)\./);
});

test("new stylesheet preserves responsive dual charts, visible active filters, and reduced motion", async () => {
  const css = await load("design.css");
  for (const cssSelector of [
    ".metrics", ".metric-featured", ".filter-advanced", ".active-filter-chips",
    ".scan-popover-panel", ".trend-dual", ".trend-legend-grid",
    ".overview-bottom", ".overview-disclosure", ".overview-session",
  ]) assert.ok(css.includes(cssSelector), "missing " + cssSelector);
  assert.match(css, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /@media\(max-width:1020px\)/);
  assert.match(css, /@media\(max-width:790px\)/);
  assert.match(css, /@media\(max-width:480px\)/);
  assert.match(css, /\.active-filter-chips\.has-filters\{display:block/);
  assert.match(css, /\.active-filter-chips\.has-filters\{flex:1 0 100%/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.ok(!css.includes("@import"), "theme must not fetch external CSS");
});
