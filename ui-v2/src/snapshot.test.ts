import { expect, test } from "vitest";
import {
  SNAPSHOT_WIDTH,
  formatByteSize,
  formatDesktopMeta,
  formatMobileMeta,
  initialSnapshotView,
  resolveSnapshotTheme,
  snapshotFilename,
  snapshotPeriodKey,
  snapshotPeriodLabel,
  themeTokens,
  themeVarCss,
} from "./snapshot/model";
import { buildSnapshotSvg } from "./snapshot/render";

test("theme resolution honours explicit choice, then app setting, then device scheme", () => {
  expect(resolveSnapshotTheme("light", "dark", false)).toBe("light");
  expect(resolveSnapshotTheme("dark", "light", true)).toBe("dark");
  expect(resolveSnapshotTheme("auto", "light", false)).toBe("light");
  expect(resolveSnapshotTheme("auto", "dark", true)).toBe("dark");
  expect(resolveSnapshotTheme("auto", "auto", true)).toBe("light");
  expect(resolveSnapshotTheme("auto", "auto", false)).toBe("dark");
});

test("initial snapshot view follows active screen with Day default", () => {
  expect(initialSnapshotView("home")).toBe("day");
  expect(initialSnapshotView("month")).toBe("month");
  expect(initialSnapshotView("year")).toBe("year");
  expect(initialSnapshotView("settings")).toBe("day");
  expect(initialSnapshotView("health")).toBe("day");
  expect(initialSnapshotView("savings")).toBe("day");
});

test("period keys, labels, and filenames reflect view and theme", () => {
  const periods = { date: "2026-12-14", month: "2026-12", year: "2026" };
  expect(snapshotPeriodKey("day", periods)).toBe("2026-12-14");
  expect(snapshotPeriodKey("month", periods)).toBe("2026-12");
  expect(snapshotPeriodKey("year", periods)).toBe("2026");

  expect(snapshotPeriodLabel("day", periods)).toBe("14 Dec 2026");
  expect(snapshotPeriodLabel("month", periods)).toBe("December 2026");
  expect(snapshotPeriodLabel("year", periods)).toBe("2026");

  expect(snapshotFilename({ view: "day", period: "2026-12-14", theme: "dark" })).toBe("solax-day-2026-12-14-dark.png");
  expect(snapshotFilename({ view: "month", period: "2026-12", theme: "light" })).toBe("solax-month-2026-12-light.png");
});

test("dimension and byte size formatting matches design text", () => {
  expect(formatByteSize(512)).toBe("512 B");
  expect(formatByteSize(655360)).toBe("640 KB");
  expect(formatByteSize(1_468_006)).toBe("1.4 MB");

  expect(formatDesktopMeta(SNAPSHOT_WIDTH, 2310, 2, null)).toBe("1,440 × 2,310 px · PNG · rendering…");
  expect(formatDesktopMeta(SNAPSHOT_WIDTH, 2310, 2, 1_468_006)).toBe("1,440 × 2,310 px · PNG · 1.4 MB at 2×");
  expect(formatDesktopMeta(SNAPSHOT_WIDTH, 2310, 3, 2_200_000)).toBe("1,440 × 2,310 px · PNG · 2.1 MB at 3×");
  expect(formatMobileMeta(SNAPSHOT_WIDTH, 2310, 1_468_006)).toBe("1,440 × 2,310 px · 1.4 MB");
});

test("buildSnapshotSvg serializes valid SVG foreignObject with theme tokens and safe CDATA", () => {
  const lightVars = themeTokens("light");
  expect(lightVars["--bg"]).toBe("#f3f4f6");
  expect(themeVarCss("dark")).toContain("--bg: #0a0c0f;");

  const svg = buildSnapshotSvg({
    markup: '<main class="page snap-stage"><div>Hello</div></main>',
    cssText: ".demo { content: ']]>'; }",
    width: 1440,
    height: 2310,
    resolvedTheme: "light",
  });

  expect(svg).toContain('width="1440" height="2310" viewBox="0 0 1440 2310"');
  expect(svg).toContain('<foreignObject x="0" y="0" width="1440" height="2310">');
  expect(svg).toContain('xmlns="http://www.w3.org/1999/xhtml" class="snap-root" data-theme="light"');
  expect(svg).toContain("--bg: #f3f4f6;");
  expect(svg).toContain("]]]]><![CDATA[>");
  expect(svg).toContain('<main class="page snap-stage">');
});
