/**
 * Codex Usage View appearance system.
 * Deliberately standalone: it never imports analytics data or touches Codex
 * log/index APIs. Loaded in <head> so saved colors apply before first paint.
 */
(() => {
  "use strict";
  const STORAGE_KEY = "codex-usage-view.appearance.v1";
  const PRESETS = Object.freeze({
    quiet:    { background: "ambient",  motion: true,  intensity: "subtle", glass: "light",  density: "comfortable" },
    business: { background: "solid",    motion: false, intensity: "off",    glass: "off",    density: "compact" },
    forest:   { background: "ambient",  motion: true,  intensity: "subtle", glass: "medium", density: "comfortable" },
    scifi:    { background: "stars",    motion: true,  intensity: "subtle", glass: "medium", density: "comfortable" },
    oriental: { background: "paper",    motion: false, intensity: "off",    glass: "light",  density: "comfortable" },
    minimal:  { background: "solid",    motion: false, intensity: "off",    glass: "off",    density: "compact" },
  });
  const ACCENTS = new Set(["auto", "green", "teal", "bluegray", "cyan", "amber", "redbrown", "purplegray", "graphite"]);
  const BACKGROUNDS = new Set(["solid", "gradient", "ambient", "texture", "glass", "paper", "stars", "none"]);
  const INTENSITIES = new Set(["off", "subtle", "normal"]);
  const GLASS_LEVELS = new Set(["off", "light", "medium", "strong"]);
  const DENSITIES = new Set(["comfortable", "compact"]);
  const BASE_PRESET = "quiet";
  const defaults = preset => ({ preset, accent: "auto", ...PRESETS[preset] });

  function sanitize(value) {
    const raw = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const preset = Object.hasOwn(PRESETS, raw.preset) ? raw.preset : BASE_PRESET;
    const base = defaults(preset);
    return {
      preset,
      accent: ACCENTS.has(raw.accent) ? raw.accent : base.accent,
      background: BACKGROUNDS.has(raw.background) ? raw.background : base.background,
      motion: typeof raw.motion === "boolean" ? raw.motion : base.motion,
      intensity: INTENSITIES.has(raw.intensity) ? raw.intensity : base.intensity,
      glass: GLASS_LEVELS.has(raw.glass) ? raw.glass : base.glass,
      density: DENSITIES.has(raw.density) ? raw.density : base.density,
    };
  }

  let hadLocalPreferences = false;
  function load() {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      hadLocalPreferences = saved !== null;
      return sanitize(saved ? JSON.parse(saved) : null);
    } catch { return defaults(BASE_PRESET); }
  }
  let settings = load();
  let userChanged = false;
  let saveQueue = Promise.resolve();
  let reduceMotion = false;
  let motionQuery = null;
  try {
    motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)") || null;
    reduceMotion = !!motionQuery?.matches;
  } catch { /* Privacy-restricted webviews can disable matchMedia. */ }

  const root = document.documentElement;
  const $ = id => document.getElementById(id);
  function effectiveMotion() {
    return reduceMotion || !settings.motion ? "off" : settings.intensity;
  }
  function apply() {
    root.dataset.theme = settings.preset;
    root.dataset.accent = settings.accent;
    root.dataset.background = settings.background;
    root.dataset.glass = settings.glass;
    root.dataset.motion = effectiveMotion();
    root.dataset.density = settings.density;
  }
  function persist() {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); }
    catch { /* Appearance still works without storage access. */ }
  }
  function renderSettings() {
    if (!$("appearance-dialog")) return;
    for (const button of document.querySelectorAll("[data-appearance-preset]")) {
      const active = button.dataset.appearancePreset === settings.preset;
      button.classList.toggle("is-selected", active);
      button.setAttribute("aria-pressed", String(active));
    }
    for (const button of document.querySelectorAll("[data-appearance-accent]")) {
      const active = button.dataset.appearanceAccent === settings.accent;
      button.classList.toggle("is-selected", active);
      button.setAttribute("aria-pressed", String(active));
    }
    $("appearance-background").value = settings.background;
    $("appearance-motion").checked = settings.motion;
    $("appearance-intensity").value = settings.intensity;
    $("appearance-intensity").disabled = !settings.motion || reduceMotion;
    $("appearance-glass").value = settings.glass;
    $("appearance-density").value = settings.density;
    const message = reduceMotion
      ? "系统已启用「减少动态效果」：背景动画实际关闭，其他选择仍会保存。"
      : settings.motion && settings.intensity !== "off"
        ? "动态背景已启用；所有效果仅在装饰层运行，不覆盖数据。"
        : "动态背景已关闭，保留当前静态配色与材质。";
    $("appearance-status").textContent = message;
    $("appearance-effective").textContent =
      "当前：" + (settings.preset === "scifi" ? "深色" : "浅色") + " · " +
      (effectiveMotion() === "off" ? "静态" : "微动画") + " · 毛玻璃 " +
      ({ off: "关闭", light: "轻", medium: "中", strong: "强" })[settings.glass];
  }
  function localHeaders() {
    const token = document.querySelector?.('meta[name="local-token"]')?.content;
    return token ? { "X-Local-Token": token } : null;
  }
  function syncToServer() {
    const headers = localHeaders();
    if (!headers || typeof window.fetch !== "function") return;
    const snapshot = { ...settings };
    // Queue snapshots to ensure rapid theme changes cannot save out of order.
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const response = await window.fetch("/api/appearance", {
        method: "POST", cache: "no-store",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(snapshot),
      });
      if (!response.ok) throw new Error("Unable to save appearance preferences");
    }).catch(() => {}); // localStorage remains the offline fallback
  }
  function restoreFromServer() {
    const headers = localHeaders();
    if (!headers || typeof window.fetch !== "function") return;
    window.fetch("/api/appearance", { headers, cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(payload => {
        if (userChanged) return; // Never overwrite an in-progress user change.
        if (payload?.settings) {
          settings = sanitize(payload.settings);
          apply();
          persist();
          renderSettings();
        } else if (hadLocalPreferences) {
          syncToServer(); // Import an existing browser preference once.
        }
      })
      .catch(() => {}); // Page works without the optional preference API.
  }
  function update(changes) {
    userChanged = true;
    settings = sanitize({ ...settings, ...changes });
    apply();
    persist();
    renderSettings();
    syncToServer();
  }
  function selectPreset(id) {
    if (!Object.hasOwn(PRESETS, id)) return;
    userChanged = true;
    settings = defaults(id);
    apply();
    persist();
    renderSettings();
    syncToServer();
  }

  apply(); // Before the first rendered frame; do not wait for the analytics app.
  function initialize() {
    const dialog = $("appearance-dialog");
    if (!dialog) return;
    $("open-appearance")?.addEventListener("click", () => {
      renderSettings();
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    });
    $("close-appearance")?.addEventListener("click", () => {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    });
    dialog.addEventListener("click", event => {
      // Clicking the dialog backdrop closes it, but clicking a setting does not.
      if (event.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) {
          if (typeof dialog.close === "function") dialog.close();
        }
      }
    });
    for (const button of document.querySelectorAll("[data-appearance-preset]")) {
      button.addEventListener("click", () => selectPreset(button.dataset.appearancePreset));
    }
    for (const button of document.querySelectorAll("[data-appearance-accent]")) {
      button.addEventListener("click", () => update({ accent: button.dataset.appearanceAccent }));
    }
    $("appearance-background").addEventListener("change", event => update({ background: event.target.value }));
    $("appearance-motion").addEventListener("change", event => update({ motion: event.target.checked }));
    $("appearance-intensity").addEventListener("change", event => update({ intensity: event.target.value }));
    $("appearance-glass").addEventListener("change", event => update({ glass: event.target.value }));
    $("appearance-density").addEventListener("change", event => update({ density: event.target.value }));
    $("reset-appearance").addEventListener("click", () => selectPreset(BASE_PRESET));
    renderSettings();
    restoreFromServer();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  } else {
    initialize();
  }
  if (motionQuery) {
    const onMotionChange = event => {
      reduceMotion = !!event.matches;
      apply();
      renderSettings();
    };
    if (typeof motionQuery.addEventListener === "function")
      motionQuery.addEventListener("change", onMotionChange);
    else if (typeof motionQuery.addListener === "function")
      motionQuery.addListener(onMotionChange);
  }
})();
