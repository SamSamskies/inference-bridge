import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractBuildNumberFromArchiveName,
  extractBuildNumberFromArchivePlist,
  extractProjectBuildNumber,
  findHighestLocalMacosBuild,
  parseArchiveArgs,
  resolveMacosBuildNumber,
  updateProjectVersions,
} from "../scripts/archive-safari-macos.mjs";

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "safari-macos-archive-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("archive-safari-macos helpers", () => {
  it("parses required and optional CLI flags", () => {
    expect(parseArchiveArgs(["--version", "1.2.2"])).toEqual({
      marketingVersion: "1.2.2",
      explicitBuild: undefined,
      minBuild: 0,
      dryRun: false,
      skipPrepare: false,
      help: false,
    });

    expect(
      parseArchiveArgs([
        "--marketing-version",
        "1.3",
        "--build",
        "5",
        "--min-build",
        "4",
        "--skip-prepare",
        "--dry-run",
      ]),
    ).toEqual({
      marketingVersion: "1.3",
      explicitBuild: 5,
      minBuild: 4,
      dryRun: true,
      skipPrepare: true,
      help: false,
    });

    expect(() => parseArchiveArgs([])).toThrow(/--version is required/);
    expect(() => parseArchiveArgs(["--version", "1.2.1", "--build", "0"])).toThrow(
      /positive integer/,
    );
  });

  it("extracts CFBundleVersion and uploadedBuildNumber from archive plists and names", () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>ApplicationProperties</key>
  <dict>
    <key>CFBundleShortVersionString</key><string>1.2.1</string>
    <key>CFBundleVersion</key><string>4</string>
  </dict>
  <key>Distributions</key>
  <array><dict><key>uploadedBuildNumber</key><string>6</string></dict></array>
</dict></plist>`;
    expect(extractBuildNumberFromArchivePlist(plist)).toBe(6);
    expect(
      extractBuildNumberFromArchiveName("InferenceBridge-macOS-1.2.1-4.xcarchive"),
    ).toBe(4);
    expect(extractBuildNumberFromArchiveName("Other.xcarchive")).toBe(0);
  });

  it("scans local archives and Xcode project files for the highest macOS build floor", () => {
    const dir = makeTempDir();
    const archiveDir = join(dir, "testflight");
    const projectDir = join(dir, "Inference Bridge.xcodeproj");
    mkdirSync(join(archiveDir, "InferenceBridge-macOS-1.1-2.xcarchive"), {
      recursive: true,
    });
    mkdirSync(join(archiveDir, "InferenceBridge-macOS-1.2.1-4.xcarchive"), {
      recursive: true,
    });
    mkdirSync(projectDir, { recursive: true });

    writeFileSync(
      join(archiveDir, "InferenceBridge-macOS-1.2.1-4.xcarchive", "Info.plist"),
      "<dict><key>CFBundleVersion</key><string>4</string></dict>",
    );
    writeFileSync(
      join(projectDir, "project.xcproj"),
      '{\n  "CURRENT_PROJECT_VERSION": "3",\n  "MARKETING_VERSION": "1.2"\n}\n',
    );

    const { maxBuild } = findHighestLocalMacosBuild({ archiveDir, projectDir });
    expect(maxBuild).toBe(4);
    expect(
      extractProjectBuildNumber('CURRENT_PROJECT_VERSION = 7;'),
    ).toBe(7);
  });

  it("enforces globally monotonic macOS CFBundleVersion across marketing versions", () => {
    expect(
      resolveMacosBuildNumber({ highestLocalBuild: 4, minBuild: 0 }),
    ).toBe(5);
    expect(
      resolveMacosBuildNumber({ highestLocalBuild: 2, minBuild: 4 }),
    ).toBe(5);
    expect(
      resolveMacosBuildNumber({
        explicitBuild: 5,
        highestLocalBuild: 4,
        minBuild: 0,
      }),
    ).toBe(5);
    expect(() =>
      resolveMacosBuildNumber({
        explicitBuild: 1,
        highestLocalBuild: 4,
        minBuild: 0,
      }),
    ).toThrow(/strictly greater than existing build floor \(4\)/);
    expect(() =>
      resolveMacosBuildNumber({
        explicitBuild: 4,
        highestLocalBuild: 2,
        minBuild: 4,
      }),
    ).toThrow(/strictly greater than existing build floor \(4\)/);
  });

  it("updates MARKETING_VERSION and CURRENT_PROJECT_VERSION in xcproj and pbxproj", () => {
    const xcproj = `{
  "CURRENT_PROJECT_VERSION": "1",
  "MARKETING_VERSION": "1.0",
}`;
    expect(
      updateProjectVersions(xcproj, { marketingVersion: "1.2.1", buildNumber: 4 }),
    ).toBe(`{
  "CURRENT_PROJECT_VERSION": "4",
  "MARKETING_VERSION": "1.2.1",
}`);

    const pbxproj = `CURRENT_PROJECT_VERSION = 1;\nMARKETING_VERSION = 1.0;\n`;
    expect(
      updateProjectVersions(pbxproj, { marketingVersion: "1.2.1", buildNumber: 4 }),
    ).toBe(`CURRENT_PROJECT_VERSION = 4;\nMARKETING_VERSION = 1.2.1;\n`);
  });
});
