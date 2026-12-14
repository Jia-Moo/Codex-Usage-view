import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = await readFile(join(root, "src", "web", "appearance.js"), "utf8");
const markup = await readFile(join(root, "src", "web", "index.html"), "utf8");
const themeCSS = await readFile(join(root, "src", "web", "appearance.css"), "utf8");
const STORAGE_KEY = "codex-usage-view.appearance.v1";
const presetIds = ["quiet", "business", "forest", "scifi", "oriental", "minimal"];
const accentIds = ["auto", "green", "teal", "bluegray", "cyan", "amber", "redbrown", "purplegray", "graphite"];

function fakeElement(id, dataset = {}) {
  const classes = new Set();
  const events = new Map();
  const attrs = new Map();
  return {
    id, dataset, checked: false, value: "", textContent: "", disabled: false, open: false,
    classList: {
      toggle(name, on) {
        if (on === undefined ? !classes.has(name) : on) classes.add(name);
        else classes.delete(name);
      },
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    removeAttribute(name) { attrs.delete(name); },
    addEventListener(type, callback) { events.set(type, callback); },
    dispatch(type, fields = {}) {
      const callback = events.get(type);
      assert.ok(callback, "expected handler: " + id + "." + type);
      callback({target: this, ...fields});
    },
    showModal() { this.open = true; },
    close() { this.open = false; },
    getBoundingClientRect() { return {left: 100, right: 700, top: 100, bottom: 700}; },
  };
}

function setup({saved = null, serverSettings = null, enableServer = false,
  systemReducedMotion = false, invalidStorage = false} = {}) {
  const storage = new Map();
  if (invalidStorage) storage.set(STORAGE_KEY, "not json");
  else if (saved != null) storage.set(STORAGE_KEY, JSON.stringify(saved));
  const els = new Map();
  const get = id => {
    if (!els.has(id)) els.set(id, fakeElement(id));
    return els.get(id);
  };
  const presets = presetIds.map(id => fakeElement("preset-" + id, {appearancePreset: id}));
  const accents = accentIds.map(id => fakeElement("accent-" + id, {appearanceAccent: id}));
  const listeners = new Map();
  const requests = [];
  let currentServerSettings = serverSettings;
  let motionListener = null;
  let reduce = systemReducedMotion;
  const rootElement = {dataset: {}};
  const document = {
    documentElement: rootElement,
    readyState: "loading",
    getElementById: get,
    querySelector(selector) {
      return selector === 'meta[name="local-token"]' && enableServer
        ? { content: "test-local-header" } : null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-appearance-preset]") return presets;
      if (selector === "[data-appearance-accent]") return accents;
      return [];
    },
    addEventListener(type, callback) { listeners.set(type, callback); },
  };
  const window = {
    fetch: enableServer ? async (uri, options = {}) => {
      requests.push({ uri, options });
      assert.equal(uri, "/api/appearance");
      assert.equal(options.headers["X-Local-Token"], "test-local-header");
      if (options.method === "POST") {
        currentServerSettings = JSON.parse(options.body);
        return { ok: true, json: async () => ({ settings: currentServerSettings }) };
      }
      return { ok: true, json: async () => ({ settings: currentServerSettings }) };
    } : undefined,
    localStorage: {
      getItem(key) { return storage.get(key) ?? null; },
      setItem(key, value) { storage.set(key, String(value)); },
    },
    matchMedia(query) {
      assert.equal(query, "(prefers-reduced-motion: reduce)");
      return {
        matches: reduce,
        addEventListener(type, cb) { if (type === "change") motionListener = cb; },
      };
    },
  };
  const context = createContext({document, window});
  runInContext(source, context);
  const fire = () => listeners.get("DOMContentLoaded")?.();
  return {
    root: rootElement, get, presets, accents, storage, fire, context, requests,
    getServerSettings() { return currentServerSettings; },
    setReduce(next) {
      reduce = next;
      if (motionListener) motionListener({matches: next});
    },
    selectPreset(id) { presets.find(x => x.dataset.appearancePreset === id).dispatch("click"); },
    selectAccent(id) { accents.find(x => x.dataset.appearanceAccent === id).dispatch("click"); },
    setControl(id, value) { const el = get(id); el.value = value; el.dispatch("change"); },
  };
}

test("all six presets, nine accent choices and appearance controls exist and contain no network dependencies", () => {
  for (const preset of presetIds)
    assert.match(markup, new RegExp('data-appearance-preset="' + preset + '"'));
  for (const accent of accentIds)
    assert.match(markup, new RegExp('data-appearance-accent="' + accent + '"'));
  for (const id of ["open-appearance", "appearance-dialog", "close-appearance",
    "appearance-background", "appearance-motion", "appearance-intensity",
    "appearance-glass", "appearance-density", "appearance-status",
    "appearance-effective", "reset-appearance"])
    assert.match(markup, new RegExp('id="' + id + '"'));
  assert.match(markup, /\/appearance\.js/);
  assert.match(markup, /\/appearance\.css/);
  assert.match(markup, /class="ambient-scene"/);
  for (const name of ["solid", "gradient", "ambient", "texture", "glass", "paper", "stars", "none"])
    assert.match(markup, new RegExp('value="' + name + '"'));
  assert.match(source, /\/api\/appearance/);
  assert.doesNotMatch(source, /XMLHttpRequest|https:\/\/|<script/i);
  assert.doesNotMatch(themeCSS, /@import|url\(\s*https?:/i);
});

test("initial appearance is applied before DOM is ready and settings dialog opens", () => {
  const app = setup();
  assert.equal(app.root.dataset.theme, "quiet");
  assert.equal(app.root.dataset.accent, "auto");
  assert.equal(app.root.dataset.motion, "subtle");
  assert.equal(app.root.dataset.background, "ambient");
  app.fire();
  assert.equal(app.get("appearance-dialog").open, false);
  app.get("open-appearance").dispatch("click");
  assert.equal(app.get("appearance-dialog").open, true);
  assert.equal(app.presets[0].getAttribute("aria-pressed"), "true");
  assert.equal(app.get("appearance-motion").checked, true);
  app.get("close-appearance").dispatch("click");
  assert.equal(app.get("appearance-dialog").open, false);
});

test("presets update independent accent, background, glass, density and persist across a simulated reload", () => {
  const app = setup();
  app.fire();
  app.selectPreset("scifi");
  assert.equal(app.root.dataset.theme, "scifi");
  assert.equal(app.root.dataset.background, "stars");
  assert.equal(app.root.dataset.glass, "medium");
  app.selectAccent("cyan");
  app.setControl("appearance-background", "solid");
  app.setControl("appearance-glass", "strong");
  app.setControl("appearance-density", "compact");
  app.setControl("appearance-intensity", "normal");
  assert.equal(app.root.dataset.accent, "cyan");
  assert.equal(app.root.dataset.background, "solid");
  assert.equal(app.root.dataset.glass, "strong");
  assert.equal(app.root.dataset.density, "compact");
  assert.equal(app.root.dataset.motion, "normal");
  app.get("appearance-motion").checked = false;
  app.get("appearance-motion").dispatch("change");
  assert.equal(app.root.dataset.motion, "off");
  assert.equal(app.get("appearance-intensity").disabled, true);
  const persisted = JSON.parse(app.storage.get(STORAGE_KEY));
  assert.equal(persisted.preset, "scifi");
  assert.equal(persisted.background, "solid");
  assert.equal(persisted.glass, "strong");
  assert.equal(persisted.accent, "cyan");
  assert.equal(persisted.motion, false);
  const restored = setup({saved: persisted});
  assert.equal(restored.root.dataset.theme, "scifi");
  assert.equal(restored.root.dataset.accent, "cyan");
  assert.equal(restored.root.dataset.motion, "off");
  restored.fire();
  assert.equal(restored.get("appearance-glass").value, "strong");
  assert.equal(restored.get("appearance-background").value, "solid");
});

test("system reduced motion overrides visual animation but preserves saved preferences", () => {
  const app = setup({saved: {
    preset: "forest", accent: "auto", background: "ambient",
    motion: true, intensity: "normal", glass: "medium", density: "comfortable",
  }, systemReducedMotion: true});
  assert.equal(app.root.dataset.motion, "off");
  app.fire();
  assert.equal(app.get("appearance-intensity").disabled, true);
  assert.match(app.get("appearance-status").textContent, /减少动态效果/);
  app.setReduce(false);
  assert.equal(app.root.dataset.motion, "normal");
  assert.equal(app.get("appearance-intensity").disabled, false);
  app.setReduce(true);
  assert.equal(app.root.dataset.motion, "off");
});

test("invalid settings cannot inject arbitrary theme values or cause a crash", () => {
  const invalid = setup({invalidStorage: true});
  assert.equal(invalid.root.dataset.theme, "quiet");
  const unknown = setup({saved: {
    preset: "evil</style>", accent: "not-a-color", background: "unsupported",
    intensity: "fast", glass: "opaque", density: "giant",
  }});
  assert.equal(unknown.root.dataset.theme, "quiet");
  assert.equal(unknown.root.dataset.accent, "auto");
  assert.equal(unknown.root.dataset.background, "ambient");
  assert.equal(unknown.root.dataset.motion, "subtle");
});

test("reset defaults and switching between all preset themes keeps controls coherent", () => {
  const app = setup();
  app.fire();
  for (const preset of presetIds) {
    app.selectPreset(preset);
    assert.equal(app.root.dataset.theme, preset);
    assert.equal(app.presets.filter(p => p.getAttribute("aria-pressed") === "true").length, 1);
    assert.equal(app.accents.filter(p => p.getAttribute("aria-pressed") === "true").length, 1);
  }
  app.selectAccent("purplegray");
  app.setControl("appearance-background", "paper");
  app.get("reset-appearance").dispatch("click");
  assert.equal(app.root.dataset.theme, "quiet");
  assert.equal(app.root.dataset.background, "ambient");
  assert.equal(app.root.dataset.accent, "auto");
  assert.equal(app.get("appearance-motion").checked, true);
  assert.equal(JSON.parse(app.storage.get(STORAGE_KEY)).preset, "quiet");
});

test("theme tokens and motion-off CSS controls cover dark mode and reduced motion", () => {
  for (const id of presetIds)
    assert.match(themeCSS, new RegExp('data-theme="' + id + '"'));
  assert.match(themeCSS, /color-scheme:\s*dark/);
  assert.match(themeCSS, /data-motion="off"/);
  assert.match(themeCSS, /prefers-reduced-motion:reduce/);
  assert.match(themeCSS, /data-background="paper"/);
  assert.match(themeCSS, /data-background="stars"/);
  assert.match(themeCSS, /data-glass="strong"/);
  assert.match(themeCSS, /data-density="compact"/);
  assert.match(themeCSS, /backdrop-filter:blur/);
});


test("preferences survive random localhost ports via the protected local appearance API", async () => {
  const initial = {
    preset:"oriental", accent:"auto", background:"paper", motion:false,
    intensity:"off", glass:"light", density:"comfortable",
  };
  const first = setup({serverSettings: initial, enableServer: true});
  first.fire();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(first.root.dataset.theme, "oriental");
  assert.equal(first.root.dataset.background, "paper");
  first.selectPreset("scifi");
  first.selectAccent("amber");
  first.setControl("appearance-background", "stars");
  first.setControl("appearance-glass", "strong");
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const saved = first.getServerSettings();
  assert.equal(saved.preset, "scifi");
  assert.equal(saved.accent, "amber");
  assert.equal(saved.glass, "strong");
  assert.equal(first.requests[0].options.method, undefined);
  assert.ok(first.requests.some(r => r.options.method === "POST"));

  // New port / new localStorage: the server file remains authoritative.
  const reopened = setup({serverSettings:saved, enableServer:true});
  assert.equal(reopened.root.dataset.theme, "quiet");
  reopened.fire();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reopened.root.dataset.theme, "scifi");
  assert.equal(reopened.root.dataset.accent, "amber");
  assert.equal(reopened.root.dataset.glass, "strong");
});

test("changing a theme while initial server preference request is pending never overwrites that choice", async () => {
  const app = setup({serverSettings: {
    preset:"business", accent:"auto", background:"solid", motion:false,
    intensity:"off", glass:"off", density:"compact",
  }, enableServer:true});
  app.fire();
  app.selectPreset("forest");
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.root.dataset.theme, "forest");
  assert.equal(app.getServerSettings().preset, "forest");
});
