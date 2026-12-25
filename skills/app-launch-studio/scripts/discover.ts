#!/usr/bin/env bun
/**
 * discover: a cheap, deterministic inventory of an app repo for the onboard workflow.
 *
 *   bun scripts/discover.ts <app-root>
 *
 * Prints JSON with facts read from files (each with its source) and short lists of the
 * files worth reading next. It respects .gitignore (git ls-files when the root is a git
 * repo), skips build output, binaries and dependencies, never executes project code (git runs
 * with repo-configurable hooks such as core.fsmonitor turned off; symlinks are not followed)
 * and never prints file contents beyond small identifiers. Exit 0, or 2 on bad arguments.
 */
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, normalize, relative, resolve } from "node:path";
import { bundleIdsFromPbxproj, detectFramework, type Framework } from "./doctor.ts";
import { finish } from "./lib/output.ts";
import { run } from "./lib/run.ts";

/** Max entries per list in the output, to keep it small. */
const LIST_CAP = 25;
const FLOW_CAP = 100;
const SKIP_DIRS = new Set(["node_modules", "build", "dist", ".dart_tool", "Pods", ".git", ".gradle", ".expo", "DerivedData", ".next", "coverage", ".turbo"]);

export interface Fact {
  value: string;
  source: string;
}

export interface Discovery {
  schemaVersion: 1;
  root: string;
  framework: Framework;
  fileCount: number;
  facts: {
    name?: Fact;
    displayName?: Fact;
    description?: Fact;
    version?: Fact;
    /** The store icon (a PNG in the repo). */
    icon?: Fact;
    iosBundleIds: Fact[];
    androidApplicationIds: Fact[];
    languages: Fact[];
    /** Ad SDKs the app depends on: ads on camera need a plan (an ad-free mode for the demo). */
    adSdks: Fact[];
  };
  files: {
    docs: string[];
    designDocs: string[];
    agentInstructions: string[];
    theme: string[];
    fonts: string[];
    brandAssets: string[];
    e2eFlows: { path: string; appId?: string; name?: string; tags?: string[] }[];
    /** e2e.com tests: `project` holds their e2e.config; `films` says the test records itself. */
    e2eTests: { path: string; project: string; name?: string; films?: boolean }[];
    integrationTests: string[];
    demoData: string[];
    marketing: string[];
    screenshots: string[];
    landing: string[];
  };
  truncated: Record<string, number>;
}

// ---------------------------------------------------------------- file listing

/** Repo-relative file paths: git's view when available (respects .gitignore), else a filtered walk. */
export async function listFiles(root: string): Promise<string[]> {
  // A repo's own .git/config can name programs git runs (core.fsmonitor, hooks): turn them off.
  const git = await run(
    ["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.untrackedCache=false", "-C", root, "ls-files", "-co", "--exclude-standard", "-z"],
    { timeoutMs: 10_000, env: { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } },
  );
  const files = git.code === 0 ? git.stdout.split("\0").filter(Boolean) : walk(root, root);
  // Skip dependency and build folders (directory components only, so a file named "build" stays).
  return files.filter((f) => !f.split("/").slice(0, -1).some((part) => SKIP_DIRS.has(part)));
}

/** Files under `dir`, relative to `root`, without dependency and build folders or symlinks. */
export function walk(root: string, dir: string, skip: Set<string> = SKIP_DIRS, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full); // do not follow symlinks out of the repo
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!skip.has(name)) walk(root, full, skip, out);
    }
    else if (st.isFile()) out.push(relative(root, full));
    if (out.length > 50_000) break;
  }
  return out;
}

// ---------------------------------------------------------------- classifiers (pure, tested)

const TEXT_DOC = /\.(md|mdx|txt)$/i;
const SOURCE_EXT = /\.(dart|ts|tsx|js|jsx|swift|kt|css|scss|json|ya?ml)$/i;

export function classify(files: string[]): Discovery["files"] & { truncated: Record<string, number> } {
  const lists: Record<string, string[]> = {
    docs: [],
    designDocs: [],
    agentInstructions: [],
    theme: [],
    fonts: [],
    brandAssets: [],
    integrationTests: [],
    demoData: [],
    marketing: [],
    screenshots: [],
    landing: [],
  };
  const flows: string[] = [];
  const e2eTests: { path: string; project: string }[] = [];
  const e2eProjects = files.filter((f) => /^e2e\.config\.[cm]?[jt]s$/.test(basename(f))).map((f) => dirname(f)).sort((a, b) => b.length - a.length);
  const push = (key: string, f: string) => lists[key]?.push(f);

  for (const f of files) {
    const lower = f.toLowerCase();
    const name = basename(lower);
    const top = lower.split("/")[0] ?? "";
    const isHidden = top.startsWith(".") && top !== ".maestro";

    if (["agents.md", "claude.md", ".cursorrules", "copilot-instructions.md"].includes(name)) push("agentInstructions", f);
    else if (!isHidden && TEXT_DOC.test(name) && (/^(design|brand)\//.test(lower) || /^(design|direction|brand|style[-_ ]?guide|frame)\.mdx?$/.test(name))) push("designDocs", f);
    else if (!isHidden && TEXT_DOC.test(name) && /^(readme|changelog|product|about|features|privacy)/.test(name) && !lower.includes("/test")) push("docs", f);
    else if (!isHidden && TEXT_DOC.test(name) && /^(docs|doc)\//.test(lower)) push("docs", f);

    if (/^\.maestro\/.*\.ya?ml$/.test(lower) && !lower.includes("/subflows/") && !name.startsWith("config")) flows.push(f);
    const project = /\.e2e\.[cm]?[jt]sx?$/.test(name) && (!isHidden || top === ".app-launch") ? e2eProjects.find((dir) => dir === "." || f.startsWith(`${dir}/`)) : undefined;
    // The rest of an e2e.com project (config, helpers, packages) is not a test of its own.
    const supports = e2eProjects.some((dir) => dir !== "." && f.startsWith(`${dir}/`));
    if (project !== undefined) e2eTests.push({ path: f, project });
    else if (!supports && (/^(integration_test|e2e|detox|uitests?)\//.test(lower) || /uitests?\//.test(lower))) push("integrationTests", f);

    if (/\.(ttf|otf|woff2?)$/.test(name) && !isHidden) push("fonts", f);
    if (!isHidden && ((SOURCE_EXT.test(name) && isThemeFile(name) && !lower.startsWith("test/")) || lower.endsWith(".colorset/contents.json"))) push("theme", f);
    if (!isHidden && /\.(svg|png|pdf)$/.test(name) && /(logo|brand|mascot|wordmark|app[-_]?icon|icon_app|(^|\/)icon\.png$|feature[-_ ]?graphic)/.test(lower) && !lower.includes("appiconset") && !lower.includes("mipmap")) push("brandAssets", f);
    if (!isHidden && /(seed|fixture|demo|mock[-_]?data|sample[-_]?data|emulator)/.test(lower) && !/\.(png|jpe?g|webp)$/.test(name) && !lower.startsWith("test/")) push("demoData", f);
    if (!isHidden && /^(launch|marketing|aso|press|store)\//.test(lower) && TEXT_DOC.test(name)) push("marketing", f);
    if (/(^|\/)screenshots?\//.test(lower) && /\.(png|jpe?g)$/.test(name)) push("screenshots", f);
    if (/^(site|web(site)?|landing|www)\//.test(lower) && /\.(astro|html|md|mdx|tsx|jsx)$/.test(name) && /(index|home|landing|hero|readme)/.test(name)) push("landing", f);
  }

  const truncated: Record<string, number> = {};
  const cap = (key: string): string[] => {
    const sorted = (lists[key] ?? []).sort(byDepthThenName);
    if (sorted.length > LIST_CAP) truncated[key] = sorted.length;
    return sorted.slice(0, LIST_CAP);
  };
  if (flows.length > FLOW_CAP) truncated.e2eFlows = flows.length;
  if (e2eTests.length > FLOW_CAP) truncated.e2eTests = e2eTests.length;
  return {
    docs: cap("docs"),
    designDocs: cap("designDocs"),
    agentInstructions: cap("agentInstructions"),
    theme: cap("theme"),
    fonts: cap("fonts"),
    brandAssets: cap("brandAssets"),
    e2eFlows: flows.sort().slice(0, FLOW_CAP).map((path) => ({ path })),
    e2eTests: e2eTests.sort((a, b) => a.path.localeCompare(b.path)).slice(0, FLOW_CAP),
    integrationTests: cap("integrationTests"),
    demoData: cap("demoData"),
    marketing: cap("marketing"),
    screenshots: cap("screenshots"),
    landing: cap("landing"),
    truncated,
  };
}

const THEME_WORDS = new Set(["theme", "themes", "tokens", "colors", "colours", "color", "colour", "palette", "typography", "fonts", "spacing", "radius", "radii", "styles", "design"]);

/** True for a theme or design-token source file, matched on whole name segments. */
export function isThemeFile(name: string): boolean {
  if (/(\.g\.|\.gen\.|\.test\.|\.spec\.|_test\.|mock)/.test(name)) return false;
  const stem = name.replace(/\.[^.]+$/, "");
  return stem.split(/[_.\-]|(?=[A-Z])/).some((part) => THEME_WORDS.has(part.toLowerCase()));
}

function byDepthThenName(a: string, b: string): number {
  const d = a.split("/").length - b.split("/").length;
  return d !== 0 ? d : a.localeCompare(b);
}

/** appId, name and tags from a Maestro flow header (the part before `---`). */
export function maestroHeader(text: string): { appId?: string; name?: string; tags?: string[] } {
  const head = text.split(/^---\s*$/m)[0] ?? "";
  try {
    const data = Bun.YAML.parse(head) as { appId?: unknown; name?: unknown; tags?: unknown } | null;
    if (!data || typeof data !== "object") return {};
    return {
      ...(typeof data.appId === "string" ? { appId: data.appId } : {}),
      ...(typeof data.name === "string" ? { name: data.name } : {}),
      ...(Array.isArray(data.tags) ? { tags: data.tags.filter((t): t is string => typeof t === "string") } : {}),
    };
  } catch {
    return {};
  }
}

/** The first test's title, and whether it films itself (assets/e2e/film.ts), without running it. */
export function e2eTestHeader(text: string): { name?: string; films: boolean } {
  const name = /\btest\(\s*(['"`])(.+?)\1/.exec(text)?.[2];
  return { ...(name ? { name } : {}), films: /\bfilming\(/.test(text) };
}

/** Known ad SDK package names, by ecosystem. Matching is on whole package names. */
const AD_SDKS = [
  "google_mobile_ads",
  "react-native-google-mobile-ads",
  "expo-ads-admob",
  "Google-Mobile-Ads-SDK",
  "play-services-ads",
  "applovin_max",
  "AppLovinSDK",
  "applovin-sdk",
  "unity_ads_plugin",
  "UnityAds",
  "facebook_audience_network",
  "FBAudienceNetwork",
  "ironsource_mediation",
  "IronSourceSDK",
  "react-native-applovin-max",
  "admob_flutter",
  "play-services-ads-lite",
  "react-native-fbads",
  "react-native-admob",
  "appodeal",
  "Appodeal",
  // Swift Package Manager identities (Package.resolved).
  "googleads-mobile-ios",
  "swift-package-manager-google-mobile-ads",
  "unity-ads-ios",
];

export function adSdksIn(text: string): string[] {
  // Commented-out dependencies do not count.
  const live = text
    .split("\n")
    .filter((l) => !/^\s*(#|\/\/)/.test(l))
    .join("\n");
  return AD_SDKS.filter((name) => new RegExp(`(^|[^A-Za-z0-9_-])${name}([^A-Za-z0-9_-]|$)`).test(live));
}

/** applicationId values from Gradle build files (Groovy or Kotlin DSL). */
export function androidApplicationIds(text: string): string[] {
  return [...new Set([...text.matchAll(/applicationId\s*=?\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "").filter(Boolean))];
}

/** Locale codes from localization file names (app_es.arb, es.json, values-es/strings.xml, es.lproj). */
export function languagesFromFiles(files: string[]): Fact[] {
  const found = new Map<string, string>();
  for (const f of files) {
    const name = basename(f);
    const m =
      /^[a-z_]*_([a-z]{2,3}(?:[_-][A-Za-z]{2,4})?)\.arb$/.exec(name) ??
      /^([a-z]{2,3}(?:-[A-Za-z]{2,4})?)\.lproj$/.exec(f.split("/").find((p) => p.endsWith(".lproj")) ?? "") ??
      (/(^|\/)(locales?|i18n|translations)\/[^/]+$/.test(f) ? /^([a-z]{2,3}(?:-[A-Za-z]{2,4})?)\.json$/.exec(name) : null);
    const code = m?.[1]?.replace("_", "-");
    if (code && !found.has(code)) found.set(code, f);
  }
  return [...found].map(([value, source]) => ({ value, source }));
}

// ---------------------------------------------------------------- facts from known files

function readSmall(path: string, max = 200_000): string | null {
  try {
    const st = lstatSync(path); // a symlink could point outside the repo
    if (!st.isFile() || st.size > max) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

async function plistString(path: string, key: string): Promise<string | null> {
  try {
    if (!lstatSync(path).isFile()) return null; // missing, or a symlink
  } catch {
    return null;
  }
  const r = await run(["plutil", "-extract", key, "raw", path], { timeoutMs: 5000 });
  const v = r.code === 0 ? r.stdout.trim() : "";
  return v && !v.includes("$(") ? v : null;
}

async function facts(root: string, framework: Framework, files: string[]): Promise<Discovery["facts"]> {
  const out: Discovery["facts"] = { iosBundleIds: [], androidApplicationIds: [], languages: languagesFromFiles(files), adSdks: [] };
  const resolved = files.filter((p) => p.endsWith("Package.resolved"));
  for (const f of ["pubspec.yaml", "package.json", "ios/Podfile", "ios/Podfile.lock", "Podfile", "Podfile.lock", "android/app/build.gradle", "android/app/build.gradle.kts", "app/build.gradle", "app/build.gradle.kts", "gradle/libs.versions.toml", "Package.resolved", ...resolved]) {
    const text = readSmall(join(root, f), 2_000_000);
    for (const sdk of text ? adSdksIn(text) : []) if (!out.adSdks.some((x) => x.value === sdk)) out.adSdks.push({ value: sdk, source: f });
  }

  if (framework === "flutter") {
    const pubspec = readSmall(join(root, "pubspec.yaml"));
    if (pubspec) {
      try {
        const data = Bun.YAML.parse(pubspec) as { name?: string; description?: string; version?: string };
        if (data.name) out.name = { value: data.name, source: "pubspec.yaml" };
        if (data.description) out.description = { value: String(data.description).slice(0, 300), source: "pubspec.yaml" };
        if (data.version) out.version = { value: String(data.version), source: "pubspec.yaml" };
      } catch {
        // Unparseable pubspec: leave the facts empty.
      }
    }
  } else {
    const pkg = readSmall(join(root, "package.json"));
    if (pkg) {
      try {
        const data = JSON.parse(pkg) as { name?: string; description?: string; version?: string };
        if (data.name) out.name = { value: data.name, source: "package.json" };
        if (data.description) out.description = { value: data.description.slice(0, 300), source: "package.json" };
        if (data.version) out.version = { value: data.version, source: "package.json" };
      } catch {
        // Ignore.
      }
    }
    const appJson = readSmall(join(root, "app.json"));
    if (appJson) {
      try {
        const expo = (JSON.parse(appJson) as { expo?: { name?: string; icon?: string; version?: string; ios?: { bundleIdentifier?: string; icon?: unknown }; android?: { package?: string } } }).expo;
        if (expo?.name) out.displayName = { value: expo.name, source: "app.json" };
        if (expo?.version) out.version = { value: expo.version, source: "app.json" };
        const icon = [expo?.ios?.icon, expo?.icon].find((i): i is string => typeof i === "string" && /\.png$/i.test(i));
        if (icon && files.includes(normalize(icon))) out.icon = { value: normalize(icon), source: "app.json" };
        if (expo?.ios?.bundleIdentifier) out.iosBundleIds.push({ value: expo.ios.bundleIdentifier, source: "app.json" });
        if (expo?.android?.package) out.androidApplicationIds.push({ value: expo.android.package, source: "app.json" });
      } catch {
        // Ignore.
      }
    }
  }

  // Widgets, share sheets and notification services have a plist of their own, with another name.
  const infoPlists = files.filter((p) => /^ios\/[^/]+\/Info\.plist$/.test(p) && !/<key>NSExtension<\/key>|<key>EXAppExtensionAttributes<\/key>/.test(readSmall(join(root, p)) ?? ""));
  for (const f of infoPlists) {
    const name = await plistString(join(root, f), "CFBundleDisplayName");
    if (name && !out.displayName) out.displayName = { value: name, source: `${f} (CFBundleDisplayName)` };
  }
  for (const f of files.filter((p) => p.endsWith(".xcodeproj/project.pbxproj"))) {
    const text = readSmall(join(root, f), 5_000_000);
    for (const id of text ? bundleIdsFromPbxproj(text) : []) {
      if (!out.iosBundleIds.some((x) => x.value === id)) out.iosBundleIds.push({ value: id, source: f });
    }
    const setting = (key: string) => {
      const v = new RegExp(`\\b${key} = "?([^";]+)"?;`).exec(text ?? "")?.[1]?.trim();
      return v && !v.includes("$") ? v : undefined;
    };
    // Every target has its settings: the app's id is the shortest, its widgets add a suffix to it.
    const names = (text ?? "").split("buildSettings = {").map((block) => ({
      name: /\bINFOPLIST_KEY_CFBundleDisplayName = "?([^";]+)"?;/.exec(block)?.[1]?.trim(),
      id: /\bPRODUCT_BUNDLE_IDENTIFIER = "?([^";]+)"?;/.exec(block)?.[1] ?? "",
    }));
    const shown = names.filter((n) => n.name && !n.name.includes("$")).sort((a, b) => (a.id.length || 999) - (b.id.length || 999))[0]?.name;
    const version = setting("MARKETING_VERSION");
    if (shown && !out.displayName) out.displayName = { value: shown, source: f };
    if (version && !out.version) out.version = { value: version, source: f };
    if (framework === "ios-native" && !out.name) out.name = { value: basename(dirname(f), ".xcodeproj"), source: f };
  }
  for (const f of files.filter((p) => /(^|\/)app\/build\.gradle(\.kts)?$/.test(p))) {
    const text = readSmall(join(root, f));
    for (const id of text ? androidApplicationIds(text) : []) out.androidApplicationIds.push({ value: id, source: f });
  }

  for (const f of infoPlists) {
    const name = await plistString(join(root, f), "CFBundleName");
    if (name && !out.displayName) out.displayName = { value: name, source: `${f} (CFBundleName)` };
  }
  // What only the README says. init.ts asks the owner to confirm it.
  const readme = files.find((p) => /^readme(\.md)?$/i.test(p));
  const about = readme ? readSmall(join(root, readme)) : undefined;
  if (readme && about) {
    const title = /^#\s+(.+)$/m.exec(about)?.[1]?.replace(/[*_`]|!?\[[^\]]*\]\([^)]*\)/g, "").trim();
    if (title && !out.name) out.name = { value: title, source: `${readme} (its title)` };
    const id = /bundle[ -]?id(?:entifier)?\W{1,6}([a-z][\w-]*(?:\.[A-Za-z][\w-]*){2,})/i.exec(about)?.[1];
    if (id && out.iosBundleIds.length === 0) out.iosBundleIds.push({ value: id, source: readme });
  }
  // The largest picture of the iOS icon set is the one the store shows.
  const icons = files.filter((p) => /\.appiconset\/[^/]+\.png$/i.test(p) && !/(^|\/)(macos|tvos)\/|watch[^/]*\//i.test(p));
  // AppIcon-Dev and the like are other builds of the app.
  const isMain = (p: string) => p.includes("/AppIcon.appiconset/");
  const size = (p: string) => pngWidth(join(root, p));
  const largest = icons.map((p) => ({ p, w: size(p) })).sort((a, b) => b.w - a.w || Number(isMain(b.p)) - Number(isMain(a.p)))[0];
  if (!out.icon && largest && largest.w > 0) out.icon = { value: largest.p, source: largest.p };
  // No icon set: a picture named as the icon, as large as a store asks.
  const loose = files.filter((p) => /(^|[/_-])(app[-_]?icon|icon[-_]?app|icon)\.png$/i.test(p)).map((p) => ({ p, w: size(p) })).filter((i) => i.w >= 512).sort((a, b) => b.w - a.w)[0];
  if (!out.icon && loose) out.icon = { value: loose.p, source: loose.p };
  return out;
}

/** Width of a PNG from its header; 0 when it is not one. */
function pngWidth(path: string): number {
  try {
    if (!lstatSync(path).isFile()) return 0;
    const head = readFileSync(path).subarray(0, 24);
    return head.toString("latin1", 1, 4) === "PNG" ? head.readUInt32BE(16) : 0;
  } catch {
    return 0;
  }
}

/**
 * In a monorepo the e2e.com tests often live next to the app's folder, not in it (`../e2e/...`).
 * Only those of the repository the app is tracked in, and only from folders that are not another app.
 */
async function besideTheApp(root: string): Promise<{ tests: { path: string; project: string }[]; total: number }> {
  const none = { tests: [], total: 0 };
  let repo = root;
  while (!existsSync(join(repo, ".git"))) {
    if (dirname(repo) === repo) return none;
    repo = dirname(repo);
  }
  if (repo === root) return none;
  // A folder that only happens to be under someone's repository is not part of it.
  const tracked = await run(["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", root, "ls-files", "-z", "--", "."], { timeoutMs: 10_000, env: { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } });
  if (tracked.code !== 0 || !tracked.stdout) return none;
  const inApp = `${relative(repo, root)}/`;
  const files = (await listFiles(repo)).filter((f) => !f.startsWith(inApp) && /\.e2e\.[cm]?[jt]sx?$|(^|\/)e2e\.config\.[cm]?[jt]s$/.test(f));
  const known = new Map<string, boolean>();
  const isApp = (dir: string, project: boolean) => {
    const key = `${dir}:${project}`;
    const found = known.get(key) ?? looksLikeAnApp(join(repo, dir), project);
    known.set(key, found);
    return found;
  };
  const projects = new Set(files.filter((f) => /^e2e\.config\./.test(basename(f))).map((f) => dirname(f)));
  const shared = files.filter((f) => {
    for (let dir = dirname(f); dir !== "."; dir = dirname(dir)) if (isApp(dir, projects.has(dir))) return false;
    return true;
  });
  const found = classify(shared);
  const here = (path: string) => relative(root, join(repo, path)) || ".";
  return {
    tests: found.e2eTests.map((t) => ({ path: here(t.path), project: here(t.project) })),
    total: found.truncated.e2eTests ?? found.e2eTests.length,
  };
}

/** An app or a package of its own. A test project has a package.json too, with development dependencies only. */
function looksLikeAnApp(dir: string, testProject: boolean): boolean {
  if (detectFramework(dir) !== "unknown") return true;
  if (["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].some((f) => existsSync(join(dir, f)))) return true;
  const manifest = readSmall(join(dir, "package.json"));
  if (manifest === null) return false;
  if (!testProject) return true;
  try {
    return Object.keys((JSON.parse(manifest) as { dependencies?: object }).dependencies ?? {}).some((name) => name !== "e2e" && !name.startsWith("@e2e-dev/"));
  } catch {
    return true;
  }
}

export async function discover(rootArg: string): Promise<Discovery> {
  const root = resolve(rootArg);
  const files = await listFiles(root);
  const framework = detectFramework(root);
  const { truncated, ...lists } = classify(files);
  lists.e2eFlows = lists.e2eFlows.map((flow) => {
    const text = readSmall(join(root, flow.path), 100_000);
    return { path: flow.path, ...(text ? maestroHeader(text) : {}) };
  });
  const beside = await besideTheApp(root);
  const inside = truncated.e2eTests ?? lists.e2eTests.length;
  lists.e2eTests = [...lists.e2eTests, ...beside.tests].slice(0, FLOW_CAP);
  if (inside + beside.total > FLOW_CAP) truncated.e2eTests = inside + beside.total;
  lists.e2eTests = lists.e2eTests.map((test) => ({ ...test, ...e2eTestHeader(readSmall(join(root, test.path), 200_000) ?? "") }));
  return {
    schemaVersion: 1,
    root,
    framework,
    fileCount: files.length,
    facts: await facts(root, framework, files),
    files: lists,
    truncated,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const root = args[0];
  if (args.length !== 1 || !root || !existsSync(root) || !statSync(root).isDirectory()) {
    console.error(JSON.stringify({ error: "usage: discover.ts <app-root> (an existing directory)" }));
    process.exit(2);
  }
  await finish(await discover(root), 0);
}

