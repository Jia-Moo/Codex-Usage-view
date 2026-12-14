/**
 * Local appearance preferences, independent from Codex logs and usage indexes.
 * Saved in the user's profile so a random loopback port or browser restart
 * cannot accidentally discard the chosen theme.
 */
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";

const CHOICES = {
  preset: new Set(["quiet", "business", "forest", "scifi", "oriental", "minimal"]),
  accent: new Set(["auto", "green", "teal", "bluegray", "cyan", "amber", "redbrown", "purplegray", "graphite"]),
  background: new Set(["solid", "gradient", "ambient", "texture", "glass", "paper", "stars", "none"]),
  intensity: new Set(["off", "subtle", "normal"]),
  glass: new Set(["off", "light", "medium", "strong"]),
  density: new Set(["comfortable", "compact"]),
};
export const defaultAppearanceFile = () => join(homedir(), ".codex-usage-view", "appearance.json");

export function validateAppearance(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("外观配置格式无效");
  const clean = {};
  for (const [field, accepted] of Object.entries(CHOICES)) {
    if (typeof raw[field] !== "string" || !accepted.has(raw[field]))
      throw new Error("无效外观配置：" + field);
    clean[field] = raw[field];
  }
  if (typeof raw.motion !== "boolean")
    throw new Error("无效外观配置：motion");
  clean.motion = raw.motion;
  return clean;
}

export async function loadAppearance(file = defaultAppearanceFile()) {
  try {
    const content = await readFile(file, "utf8");
    return validateAppearance(JSON.parse(content));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError ||
        /^无效外观配置|^外观配置格式无效/.test(error.message || "")) return null;
    throw error;
  }
}
export async function saveAppearance(value, file = defaultAppearanceFile()) {
  const safe = validateAppearance(value);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + ".tmp-" + randomBytes(8).toString("hex");
  try {
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(JSON.stringify(safe, null, 2) + "\n", "utf8"); }
    finally { await handle.close(); }
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return safe;
}
