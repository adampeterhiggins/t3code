// oxlint-disable-next-line effecttsgo/node-builtin-import -- Runs the real command line.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The command checks this hash.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Serves the installer to curl.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopUpdateSetup,
  PublicCertificatesResult,
} from "@t3tools/contracts/desktopUpdateSetup";

import {
  fleetCertificatesStanding,
  macInstallCommand,
  publicCertificateOptions,
} from "./desktopUpdateSetup.ts";

const INSTALLER = 'echo "installing from $1"\n';
const PATH = "/api/desktop-install/token";

const run = (command: string) =>
  new Promise<{ readonly code: number | null; readonly out: string }>((resolve) => {
    const child = NodeChildProcess.spawn("bash", ["-c", command]);
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve({ code, out }));
  });

describe("macInstallCommand", () => {
  it("runs the installer from the first address that answers, and only if it is the right one", async () => {
    const server = NodeHttp.createServer((request, response) => {
      response.writeHead(request.url === `${PATH}/install.sh` ? 200 : 404).end(INSTALLER);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as NodeNet.AddressInfo;
    const config = {
      directEndpoints: [
        { kind: "lan", httpBaseUrl: `http://127.0.0.1:${port}/` },
        // Nothing listens there, and it goes first.
        { kind: "tailnet", httpBaseUrl: "http://127.0.0.1:1/" },
      ],
    } as const;
    const sha256 = NodeCrypto.createHash("sha256").update(INSTALLER).digest("hex");
    const link = { version: "1.0.0", path: PATH, sha256 };
    try {
      const good = await run(macInstallCommand(link, config)!);
      expect(good).toEqual({
        code: 0,
        out: `installing from http://127.0.0.1:${port}${PATH}\n`,
      });
      const tampered = await run(macInstallCommand({ ...link, sha256: "0".repeat(64) }, config)!);
      expect(tampered.out).toBe("");
      expect(tampered.code).not.toBe(0);
    } finally {
      server.close();
    }
  });

  it("is missing when no other machine can reach this one", () => {
    const link = { version: "1.0.0", path: PATH, sha256: "0".repeat(64) };
    expect(macInstallCommand(link, { directEndpoints: [] })).toBeNull();
  });
});

const mac = (label: string, setup: Partial<DesktopUpdateSetup>) => ({
  environmentId: EnvironmentId.make(label),
  label,
  setup: {
    buildingNeeds: [],
    certificate: { sharing: "on" },
    ...setup,
  } as unknown as DesktopUpdateSetup,
});

describe("fleetCertificatesStanding", () => {
  it("names the Mac that needs something, and stays quiet about public releases when there are none", () => {
    const text = (...macs: Parameters<typeof fleetCertificatesStanding>[0]) =>
      fleetCertificatesStanding(macs);
    expect(
      text(
        mac("Desk", { publicCertificate: "ready" }),
        mac("Laptop", { publicCertificate: "ready" }),
      )?.text,
    ).toBe("Both certificates are on Desk, Laptop.");
    expect(text(mac("Desk", {}), mac("Laptop", {}), mac("Studio", {}))?.text).toBe(
      "On all 3 Macs.",
    );
    const waiting = text(
      mac("Desk", { publicCertificate: "ready" }),
      mac("Laptop", { publicCertificate: "not_added" }),
    );
    expect(waiting?.text).toContain("Laptop");
    expect(waiting?.step).toMatchObject({ kind: "add", mac: { label: "Laptop" } });
    // Only one Mac has it, so the others have nothing to add yet.
    expect(
      text(
        mac("Desk", { publicCertificate: "not_shared" }),
        mac("Laptop", { publicCertificate: "missing" }),
      )?.step,
    ).toMatchObject({ kind: "share", mac: { label: "Desk" } });
  });
});

describe("publicCertificateOptions", () => {
  const certificate = (fingerprint: string, more: object) => ({
    fingerprint,
    madeAt: "2026-01-01T00:00:00.000Z",
    onThisMac: true,
    hasCopy: true,
    inUse: false,
    releasedAt: null,
    ...more,
  });
  const answer = (label: string, result: PublicCertificatesResult) => ({
    environmentId: EnvironmentId.make(label),
    label,
    result,
  });

  it("follows the Mac that heard of the newest choice, and warns only when people are left behind", () => {
    const options = publicCertificateOptions([
      answer("Desk", {
        certificates: [certificate("old", { inUse: true, releasedAt: 5 }), certificate("new", {})],
        chosenAt: null,
        published: "yes",
      }),
      answer("Laptop", {
        certificates: [
          certificate("old", { onThisMac: false, releasedAt: 5 }),
          certificate("new", { inUse: true }),
        ],
        chosenAt: 10,
        published: "yes",
      }),
    ]);
    expect(options.map(({ key }) => key)).toEqual(["new", "old", "new:Desk", "new:Laptop"]);
    expect(options[0]).toMatchObject({ inUse: true, macs: ["Desk", "Laptop"] });
    // Going back to what people have installed leaves nobody behind, but a new one does.
    expect(options[1]).toMatchObject({ inUse: false, macs: ["Desk"], leavesPeopleBehind: false });
    expect(options[2]).toMatchObject({ leavesPeopleBehind: true });
  });

  it("does not warn when nothing was published", () => {
    const options = publicCertificateOptions([
      answer("Desk", { certificates: [], chosenAt: null, published: "no" }),
    ]);
    expect(options).toMatchObject([{ key: "new:Desk", leavesPeopleBehind: false }]);
  });
});
