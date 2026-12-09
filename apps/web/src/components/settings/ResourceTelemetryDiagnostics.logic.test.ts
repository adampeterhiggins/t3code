import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { ResourceTelemetryProcess } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { resourceProcessLabel } from "./ResourceTelemetryDiagnostics.logic";

const process = (pid: number, ppid: number, depth: number): ResourceTelemetryProcess => ({
  identity: { pid, startTimeMs: pid * 1_000 },
  ppid,
  childPids: [],
  depth,
  name: `process-${pid}`,
  command: `process-${pid}`,
  status: "Running",
  category: pid === 1 ? "server" : "server-child",
  cpuPercent: 0,
  cpuTimeMs: 0,
  residentBytes: 0,
  peakResidentBytes: 0,
  virtualBytes: 0,
  ioReadBytes: 0,
  ioWriteBytes: 0,
  ioReadBytesPerSecond: 0,
  ioWriteBytesPerSecond: 0,
  ioSemantics: "storage",
  runTimeMs: 0,
  firstSeenAt: DateTime.makeUnsafe(0),
  lastSeenAt: DateTime.makeUnsafe(0),
});

describe("resourceProcessLabel", () => {
  it("shows executable names for utility processes without a service name", () => {
    expect(
      resourceProcessLabel({ ...process(1, 0, 0), category: "electron-utility", name: "codex" }),
    ).toBe("codex");
    expect(
      resourceProcessLabel({
        ...process(1, 0, 0),
        category: "electron-utility",
        name: "",
        command: "/usr/bin/node app.js",
      }),
    ).toBe("node");
  });

  it("prefers an Electron service name and keeps app roles recognizable", () => {
    expect(
      resourceProcessLabel({
        ...process(1, 0, 0),
        category: "electron-utility",
        electronServiceName: "Network Service",
      }),
    ).toBe("Network Service");
    expect(resourceProcessLabel({ ...process(1, 0, 0), category: "electron-renderer" })).toBe(
      "Renderer",
    );
  });
});

import { formatCpuPercent } from "./ResourceTelemetryDiagnostics.logic";

const runtime = vi.hoisted(() => ({ formattingLocale: "en" as string | undefined }));
vi.mock("../../i18n/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../i18n/runtime")>()),
  getFormattingLocale: () => runtime.formattingLocale,
}));

afterEach(() => {
  runtime.formattingLocale = "en";
});

describe("formatCpuPercent", () => {
  it("uses the app language's decimal separator", () => {
    runtime.formattingLocale = "de";
    expect(formatCpuPercent(12.34)).toBe("12,3");
  });

  it("keeps toFixed rounding and skips digit grouping", () => {
    expect(formatCpuPercent(0.15)).toBe((0.15).toFixed(1));
    expect(formatCpuPercent(1234.56)).toBe("1234.6");
  });
});
