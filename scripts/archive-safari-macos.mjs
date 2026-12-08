#!/usr/bin/env node
/** Archive the macOS Safari wrapper with a globally monotonic CFBundleVersion. */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const macosDeploymentTarget = "15.0";
const defaultProjectDir = join(
  root,
  "build",
  "safari-macos-xcode",
  "Inference Bridge",
  "Inference Bridge.xcodeproj",
);
const defaultArchiveDir = join(root, "build", "safari-macos-xcode", "testflight");

function parsePositiveInt(value, flag) {
  if (!/^[1-9]\d*$/.test(String(value ?? "").trim())) {
    throw new Error(`${flag} must be a positive integer (got ${value})`);
  }
  return Number.parseInt(String(value).trim(), 10);
}

function parseNonNegativeInt(value, flag) {
  if (!/^\d+$/.test(String(value ?? "").trim())) {
    throw new Error(`${flag} must be a non-negative integer (got ${value})`);
  }
  return Number.parseInt(String(value).trim(), 10);
}

/**
 * Parse CLI flags for macOS archiving.
 * @param {string[]} argv
 */
export function parseArchiveArgs(argv) {
  const parsed = {
    marketingVersion: "",
    explicitBuild: undefined,
    minBuild: 0,
    dryRun: false,
    skipPrepare: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }
    if (arg === "--dry-run") {
      parsed.dryRun = true;
      continue;
    }
    if (arg === "--skip-prepare") {
      parsed.skipPrepare = true;
      continue;
    }
    if (arg === "--version" || arg === "--marketing-version") {
      const next = argv[++i];
      if (!next) throw new Error(`Missing value for ${arg}`);
      parsed.marketingVersion = next.trim();
      continue;
    }
    if (arg === "--build") {
      const next = argv[++i];
      if (!next) throw new Error("Missing value for --build");
      parsed.explicitBuild = parsePositiveInt(next, "--build");
      continue;
    }
    if (arg === "--min-build") {
      const next = argv[++i];
      if (!next) throw new Error("Missing value for --min-build");
      parsed.minBuild = parseNonNegativeInt(next, "--min-build");
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (!parsed.help && !/^\d+\.\d+(?:\.\d+)?$/.test(parsed.marketingVersion)) {
    throw new Error(
      "--version is required and must match X.Y or X.Y.Z (for example 1.2.1)",
    );
  }
  return parsed;
}

/**
 * Extract integer CFBundleVersion values from an XML archive Info.plist.
 * @param {string} xml
 * @returns {number}
 */
export function extractBuildNumberFromArchivePlist(xml) {
  let max = 0;
  for (const pattern of [
    /<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/g,
    /<key>uploadedBuildNumber<\/key>\s*<string>(\d+)<\/string>/g,
  ]) {
    for (const match of xml.matchAll(pattern)) {
      const value = Number.parseInt(match[1], 10);
      if (value > max) max = value;
    }
  }
  return max;
}

/**
 * Fallback parser for archive names like InferenceBridge-macOS-1.2.1-4.xcarchive.
 * @param {string} name
 * @returns {number}
 */
export function extractBuildNumberFromArchiveName(name) {
  const match = name.match(/^InferenceBridge-macOS-\d+\.\d+(?:\.\d+)?-(\d+)\.xcarchive$/);
  return match ? Number.parseInt(match[1], 10) : 0;
}

/**
 * Extract the highest CURRENT_PROJECT_VERSION from project.xcproj or project.pbxproj.
 * @param {string} projectText
 * @returns {number}
 */
export function extractProjectBuildNumber(projectText) {
  let max = 0;
  for (const pattern of [
    /"CURRENT_PROJECT_VERSION"\s*:\s*"(\d+)"/g,
    /\bCURRENT_PROJECT_VERSION\s*=\s*"?(\d+)"?\s*;/g,
  ]) {
    for (const match of projectText.matchAll(pattern)) {
      const value = Number.parseInt(match[1], 10);
      if (value > max) max = value;
    }
  }
  return max;
}

/**
 * Inspect local macOS xcarchives and Xcode project files for the highest build number.
 * @param {{ archiveDir?: string, projectDir?: string }} [options]
 */
export function findHighestLocalMacosBuild({
  archiveDir = defaultArchiveDir,
  projectDir = defaultProjectDir,
} = {}) {
  let maxBuild = 0;
  const sources = [];

  if (existsSync(archiveDir)) {
    for (const entry of readdirSync(archiveDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith(".xcarchive")) continue;
      const plistPath = join(archiveDir, entry.name, "Info.plist");
      const fromPlist = existsSync(plistPath)
        ? extractBuildNumberFromArchivePlist(readFileSync(plistPath, "utf8"))
        : 0;
      const fromName = extractBuildNumberFromArchiveName(entry.name);
      const build = Math.max(fromPlist, fromName);
      if (build > 0) {
        sources.push({ source: entry.name, build });
        if (build > maxBuild) maxBuild = build;
      }
    }
  }

  for (const filename of ["project.xcproj", "project.pbxproj"]) {
    const filePath = join(projectDir, filename);
    if (!existsSync(filePath)) continue;
    const build = extractProjectBuildNumber(readFileSync(filePath, "utf8"));
    if (build > 0) {
      sources.push({ source: filename, build });
      if (build > maxBuild) maxBuild = build;
    }
  }

  return { maxBuild, sources };
}

/**
 * Resolve the next globally monotonic macOS CFBundleVersion.
 * App Store Connect requires macOS CFBundleVersion to exceed every previously
 * uploaded macOS build across all marketing versions.
 * @param {{ explicitBuild?: number, highestLocalBuild: number, minBuild?: number }} options
 * @returns {number}
 */
export function resolveMacosBuildNumber({
  explicitBuild,
  highestLocalBuild,
  minBuild = 0,
}) {
  const floor = Math.max(highestLocalBuild, minBuild);
  if (explicitBuild !== undefined) {
    if (!Number.isInteger(explicitBuild) || explicitBuild <= 0) {
      throw new Error(`--build must be a positive integer (got ${explicitBuild})`);
    }
    if (explicitBuild <= floor) {
      throw new Error(
        `macOS CFBundleVersion (${explicitBuild}) must be strictly greater than existing build floor (${floor}). ` +
          "App Store Connect requires macOS build numbers to increase monotonically across all marketing versions.",
      );
    }
    return explicitBuild;
  }
  return floor + 1;
}

/**
 * Keep MARKETING_VERSION and CURRENT_PROJECT_VERSION in sync inside project files.
 * @param {string} text
 * @param {{ marketingVersion: string, buildNumber: number }} versions
 * @returns {string}
 */
export function updateProjectVersions(text, { marketingVersion, buildNumber }) {
  return text
    .replace(
      /("MARKETING_VERSION"\s*:\s*")[^"]+(")/g,
      (_, prefix, suffix) => `${prefix}${marketingVersion}${suffix}`,
    )
    .replace(
      /(\bMARKETING_VERSION\s*=\s*"?)[^";]+("?\s*;)/g,
      (_, prefix, suffix) => `${prefix}${marketingVersion}${suffix}`,
    )
    .replace(
      /("CURRENT_PROJECT_VERSION"\s*:\s*")[^"]+(")/g,
      (_, prefix, suffix) => `${prefix}${buildNumber}${suffix}`,
    )
    .replace(
      /(\bCURRENT_PROJECT_VERSION\s*=\s*"?)[^";]+("?\s*;)/g,
      (_, prefix, suffix) => `${prefix}${buildNumber}${suffix}`,
    );
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed (${result.signal ?? result.status})`);
  }
}

function printHelp() {
  console.log(`Usage: node scripts/archive-safari-macos.mjs --version <X.Y[.Z]> [options]

Options:
  --version <X.Y[.Z]>  Apple MARKETING_VERSION (required)
  --build <N>          Explicit CURRENT_PROJECT_VERSION (must exceed local/min floor)
  --min-build <N>      Known uploaded macOS build floor from App Store Connect
  --skip-prepare       Skip running scripts/prepare-safari-macos.mjs first
  --dry-run            Print resolved version, build, and xcodebuild command
  -h, --help           Show this help message`);
}

function main() {
  const args = parseArchiveArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  if (!args.skipPrepare && !args.dryRun) {
    run(process.execPath, [join(root, "scripts", "prepare-safari-macos.mjs")]);
  }

  const { maxBuild } = findHighestLocalMacosBuild();
  const buildNumber = resolveMacosBuildNumber({
    explicitBuild: args.explicitBuild,
    highestLocalBuild: maxBuild,
    minBuild: args.minBuild,
  });

  const archivePath = join(
    defaultArchiveDir,
    `InferenceBridge-macOS-${args.marketingVersion}-${buildNumber}.xcarchive`,
  );
  const xcodeArgs = [
    "-project",
    defaultProjectDir,
    "-scheme",
    "Inference Bridge",
    "-destination",
    "generic/platform=macOS",
    "-archivePath",
    archivePath,
    "-allowProvisioningUpdates",
    `MARKETING_VERSION=${args.marketingVersion}`,
    `CURRENT_PROJECT_VERSION=${buildNumber}`,
    `MACOSX_DEPLOYMENT_TARGET=${macosDeploymentTarget}`,
    "archive",
  ];

  console.log(
    `macOS archive plan: MARKETING_VERSION=${args.marketingVersion}, CURRENT_PROJECT_VERSION=${buildNumber} (local floor=${maxBuild}, min-build=${args.minBuild})`,
  );
  console.log(`Archive path: ${archivePath}`);

  if (args.dryRun) {
    console.log(`Dry run: xcodebuild ${xcodeArgs.join(" ")}`);
    return;
  }

  if (!existsSync(defaultProjectDir)) {
    throw new Error(
      `Missing macOS Xcode project at ${defaultProjectDir}. Run npm run prepare:safari:macos first.`,
    );
  }

  mkdirSync(defaultArchiveDir, { recursive: true });
  run("xcodebuild", xcodeArgs);

  for (const filename of ["project.xcproj", "project.pbxproj"]) {
    const filePath = join(defaultProjectDir, filename);
    if (!existsSync(filePath)) continue;
    const text = readFileSync(filePath, "utf8");
    const updated = updateProjectVersions(text, {
      marketingVersion: args.marketingVersion,
      buildNumber,
    });
    if (updated !== text) writeFileSync(filePath, updated);
  }
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
