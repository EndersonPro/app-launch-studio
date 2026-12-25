import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { androidApplicationIds, classify, discover, isThemeFile, languagesFromFiles, listFiles, maestroHeader } from "../skills/app-launch-studio/scripts/discover.ts";

describe("classify", () => {
  const files = [
    "README.md",
    "AGENTS.md",
    "docs/guide.md",
    "lib/core/theme/cf_tokens.dart",
    "lib/core/theme/theme_test.dart",
    "assets/fonts/Inter.ttf",
    "assets/logo.svg",
    "android/app/src/main/res/mipmap-hdpi/ic_launcher.png",
    ".maestro/flows/01_login.yaml",
    ".maestro/subflows/login.yaml",
    ".maestro/config.yaml",
    "integration_test/app_test.dart",
    "tool/e2e/seed.mjs",
    "launch/aso/metadata.md",
    "screenshots/home.png",
    "site/src/pages/index.astro",
    ".claude/skills/x/README.md",
  ];
  const out = classify(files);

  test("sorts files into the lists onboard reads", () => {
    expect(out.docs).toEqual(["README.md", "docs/guide.md"]);
    expect(out.designDocs).toEqual([]);
    expect(out.agentInstructions).toEqual(["AGENTS.md"]);
    expect(out.theme).toEqual(["lib/core/theme/cf_tokens.dart"]);
    expect(out.fonts).toEqual(["assets/fonts/Inter.ttf"]);
    expect(out.brandAssets).toEqual(["assets/logo.svg"]);
    expect(out.integrationTests).toEqual(["integration_test/app_test.dart"]);
    expect(out.demoData).toEqual(["tool/e2e/seed.mjs"]);
    expect(out.marketing).toEqual(["launch/aso/metadata.md"]);
    expect(out.screenshots).toEqual(["screenshots/home.png"]);
    expect(out.landing).toEqual(["site/src/pages/index.astro"]);
  });

  test("keeps Maestro flows but not subflows or config, and skips hidden tool folders", () => {
    expect(out.e2eFlows).toEqual([{ path: ".maestro/flows/01_login.yaml" }]);
    expect(out.docs).not.toContain(".claude/skills/x/README.md");
  });

  test("caps long lists and reports the full count", () => {
    const many = Array.from({ length: 40 }, (_, i) => `screenshots/s${String(i).padStart(2, "0")}.png`);
    const capped = classify(many);
    expect(capped.screenshots).toHaveLength(25);
    expect(capped.truncated.screenshots).toBe(40);
  });
});

describe("parsers", () => {
  test("maestroHeader reads appId, name and tags before ---", () => {
    const text = "# comment\nappId: dev.x.app\nname: 02_home\ntags:\n  - baseline\n---\n- launchApp\n";
    expect(maestroHeader(text)).toEqual({ appId: "dev.x.app", name: "02_home", tags: ["baseline"] });
    expect(maestroHeader("not: [yaml")).toEqual({});
  });

  test("androidApplicationIds handles Groovy and Kotlin DSL", () => {
    expect(androidApplicationIds('applicationId "dev.a.b"\n')).toEqual(["dev.a.b"]);
    expect(androidApplicationIds('applicationId = "dev.a.c"\napplicationId = "dev.a.c"')).toEqual(["dev.a.c"]);
  });

  test("languagesFromFiles reads ARB, lproj and locale JSON names", () => {
    const langs = languagesFromFiles(["lib/l10n/app_es.arb", "lib/l10n/app_pt_BR.arb", "ios/Runner/en.lproj/InfoPlist.strings", "src/locales/fr.json", "package.json"]);
    expect(langs.map((l) => l.value)).toEqual(["es", "pt-BR", "en", "fr"]);
  });
});

describe("discover", () => {
  test("works on a non-git folder, skipping dependencies and build output", async () => {
    const root = mkdtempSync(join(tmpdir(), "als-disc-"));
    const write = (path: string, text: string) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    write("pubspec.yaml", "name: demo_app\ndescription: Splits bills\nversion: 1.2.3+4\n");
    write("README.md", "# Demo");
    write("build/ios/README.md", "generated");
    write("node_modules/x/README.md", "dep");
    write("ios/Runner.xcodeproj/project.pbxproj", "PRODUCT_BUNDLE_IDENTIFIER = dev.demo.app;\nPRODUCT_BUNDLE_IDENTIFIER = dev.demo.app.RunnerTests;");
    const d = await discover(root);
    expect(d.framework).toBe("flutter");
    expect(d.facts.name).toEqual({ value: "demo_app", source: "pubspec.yaml" });
    expect(d.facts.version?.value).toBe("1.2.3+4");
    expect(d.facts.iosBundleIds).toEqual([{ value: "dev.demo.app", source: "ios/Runner.xcodeproj/project.pbxproj" }]);
    expect(d.files.docs).toEqual(["README.md"]);
    expect(d.fileCount).toBe(3);
  });
});

describe("discover in a git repo", () => {
  async function gitRepo() {
    const root = mkdtempSync(join(tmpdir(), "als-git-"));
    const git = (...args: string[]) => Bun.spawnSync(["git", "-C", root, ...args], { stdout: "ignore", stderr: "ignore" });
    git("init", "-q");
    writeFileSync(join(root, ".gitignore"), "secret-notes.md\n");
    writeFileSync(join(root, "README.md"), "# app");
    writeFileSync(join(root, "secret-notes.md"), "ignored");
    writeFileSync(join(root, "CHANGELOG.md"), "untracked but not ignored");
    git("add", "README.md", ".gitignore");
    return { root, git };
  }

  test("follows .gitignore and includes untracked files", async () => {
    const { root } = await gitRepo();
    const d = await discover(root);
    expect(d.files.docs.sort()).toEqual(["CHANGELOG.md", "README.md"]);
  });

  test("does not run programs named in the repo's git config", async () => {
    const { root, git } = await gitRepo();
    const marker = join(root, "PWNED");
    git("config", "core.fsmonitor", `touch ${marker} #`);
    await discover(root);
    expect(existsSync(marker)).toBe(false);
  });

  test("does not follow symlinks out of the repo", async () => {
    const outside = mkdtempSync(join(tmpdir(), "als-outside-"));
    writeFileSync(join(outside, "pubspec.yaml"), "name: leaked_name\n");
    const root = mkdtempSync(join(tmpdir(), "als-link-"));
    symlinkSync(join(outside, "pubspec.yaml"), join(root, "pubspec.yaml"));
    const d = await discover(root);
    expect(d.facts.name).toBeUndefined();
  });
});

describe("theme and design docs", () => {
  test("isThemeFile matches whole segments", () => {
    for (const n of ["cf_tokens.dart", "theme.dart", "colors.ts", "AppTheme.swift", "typography.css"]) expect(isThemeFile(n)).toBe(true);
    for (const n of ["invite_token_cache.dart", "fonts.gen.dart", "theme_test.dart", "stylesheet_loader.ts"]) expect(isThemeFile(n)).toBe(false);
  });

  test("design direction docs get their own list", () => {
    const out = classify(["design/redesign/DIRECTION.md", "docs/DESIGN.md", "README.md"]);
    expect(out.designDocs).toEqual(["docs/DESIGN.md", "design/redesign/DIRECTION.md"]);
    expect(out.docs).toEqual(["README.md"]);
  });

  test("a file named like a skipped folder is kept", async () => {
    const root = mkdtempSync(join(tmpdir(), "als-skip-"));
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "build"), "");
    mkdirSync(join(root, "build"));
    writeFileSync(join(root, "build", "out.md"), "");
    const files = await listFiles(root);
    expect(files).toEqual(["docs/build"]);
  });
});

describe("ad SDKs", () => {
  test("finds ad SDKs by whole package name across ecosystems", async () => {
    const { adSdksIn } = await import("../skills/app-launch-studio/scripts/discover.ts");
    expect(adSdksIn("dependencies:\n  google_mobile_ads: ^5.1.0\n  flutter:\n")).toEqual(["google_mobile_ads"]);
    expect(adSdksIn('{"dependencies":{"react-native-google-mobile-ads":"14.0.0"}}')).toEqual(["react-native-google-mobile-ads"]);
    expect(adSdksIn("  - Google-Mobile-Ads-SDK (11.2.0)")).toEqual(["Google-Mobile-Ads-SDK"]);
    expect(adSdksIn("not_google_mobile_ads_helper: 1\nUnityAdsExtra")).toEqual([]);
    // Commented-out dependencies do not count; SwiftPM identities and -lite do.
    expect(adSdksIn("  # google_mobile_ads: ^5.1.0\n// implementation 'com.google.android.gms:play-services-ads:23'\n")).toEqual([]);
    expect(adSdksIn('{ "identity" : "swift-package-manager-google-mobile-ads", "kind" : "remoteSourceControl" }')).toEqual(["swift-package-manager-google-mobile-ads"]);
    expect(adSdksIn("implementation 'com.google.android.gms:play-services-ads-lite:23.0.0'")).toEqual(["play-services-ads-lite"]);
  });
});

describe("an app inside a monorepo", () => {
  const plist = (name: string, more = "") => `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleDisplayName</key><string>${name}</string>${more}</dict></plist>`;
  /** A repository with these files; the app is in app/. */
  const repoWith = (files: Record<string, string>, tracked = ".") => {
    const repo = mkdtempSync(join(tmpdir(), "als-mono-"));
    for (const [path, text] of Object.entries({ "app/pubspec.yaml": "name: orbit\n", ...files })) {
      mkdirSync(join(repo, path, ".."), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    Bun.spawnSync(["git", "init", "-q"], { cwd: repo });
    Bun.spawnSync(["git", "add", tracked], { cwd: repo });
    return join(repo, "app");
  };
  const config = "export default {}\n";
  const t = (name: string) => `test('${name}', async () => {})\n`;
  const mine = { "e2e/e2e.config.ts": config, "e2e/package.json": '{"devDependencies":{"e2e":"1"}}', "e2e/tests/share.e2e.ts": t("shares a list") };
  const paths = async (app: string) => (await discover(app)).files.e2eTests.map((x) => x.path);

  test("finds the tests beside it, and not those of another app", async () => {
    const app = repoWith({
      ...mine,
      "other/pubspec.yaml": "name: other\n", "other/e2e/e2e.config.ts": config, "other/e2e/x.e2e.ts": t("x"),
      "web/package.json": '{"dependencies":{"next":"1"}}', "web/e2e.config.ts": config, "web/w.e2e.ts": t("w"),
      "site/package.json": "{}", "site/e2e/e2e.config.ts": config, "site/e2e/s.e2e.ts": t("s"),
      "droid/build.gradle": "", "droid/e2e/e2e.config.ts": config, "droid/e2e/d.e2e.ts": t("d"),
    });
    expect((await discover(app)).files.e2eTests).toEqual([{ path: "../e2e/tests/share.e2e.ts", project: "../e2e", name: "shares a list", films: false }]);
  });

  test("a config at the top does not bring in another app's tests", async () => {
    const app = repoWith({ "e2e.config.ts": config, "tests/a.e2e.ts": t("a"), "other/pubspec.yaml": "name: o\n", "other/tests/b.e2e.ts": t("b") });
    expect(await paths(app)).toEqual(["../tests/a.e2e.ts"]);
  });

  test("another app's many tests do not push out this one's, and the count covers both places", async () => {
    const many = (dir: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}/t${i}.e2e.ts`, t("t")]));
    const crowded = repoWith({ ...mine, "admin/pubspec.yaml": "name: a\n", "admin/e2e/e2e.config.ts": config, ...many("admin/e2e", 105) });
    expect(await paths(crowded)).toEqual(["../e2e/tests/share.e2e.ts"]);
    const both = await discover(repoWith({ ...mine, ...many("e2e/tests", 70), "app/e2e/e2e.config.ts": config, ...many("app/e2e", 60) }));
    expect(both.files.e2eTests).toHaveLength(100);
    expect(both.truncated.e2eTests).toBe(131);
  });

  test("a repository the app is not part of is left alone", async () => {
    expect(await paths(repoWith(mine, "e2e"))).toEqual([]);
  });

  test("its name is the app's, not that of an extension", async () => {
    const target = (id: string, name: string) => `buildSettings = {\nINFOPLIST_KEY_CFBundleDisplayName = ${name};\nPRODUCT_BUNDLE_IDENTIFIER = ${id};\n};\n`;
    const project = target("dev.orbit.app.Widget", "OrbitWidget") + target("dev.orbit.app", "OrbitApp");
    const notify = { "app/ios/Notify/Info.plist": plist("Notify", "<key>NSExtension</key><dict/>"), "app/ios/Runner.xcodeproj/project.pbxproj": project };
    const name = async (files: Record<string, string>) => (await discover(repoWith(files))).facts.displayName?.value;
    expect(await name({ ...notify, "app/ios/Runner/Info.plist": plist("Orbit") })).toBe("Orbit");
    expect(await name(notify)).toBe("OrbitApp");
  });
});
