// oxlint-disable-next-line effecttsgo/node-builtin-import -- Runs the real command line.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The command checks this hash.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Serves the installer to curl.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { describe, expect, it } from "vite-plus/test";

import { macInstallCommand } from "./desktopUpdateSetup.ts";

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
