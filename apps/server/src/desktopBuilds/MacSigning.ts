// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect has no certificate parser.
import * as NodeCrypto from "node:crypto";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { LINKED_UPDATES_FEED_URL } from "@t3tools/shared/desktopBuilds";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { rawAsset } from "../rawAsset.ts";

/** What Apple calls the free certificate the user's own builds are signed with. */
const CERTIFICATE_NAME = "Apple Development";
/** macOS shows its own window for the keychain password, and someone has to walk over to it. */
const EXPORT_TIMEOUT = Duration.minutes(3);

export class MacSigningError extends Schema.TaggedError<MacSigningError>()("MacSigningError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

/** Who signed an app, as far as updating it goes. */
export interface AppSigner {
  /** Hash of its designated requirement, which holds the signer's email address in the clear. */
  readonly requirement: string;
  readonly team: string | undefined;
  readonly expiresAt: string | undefined;
}

export interface InstalledApp {
  /** The .app folder. */
  readonly path: string;
  readonly version: string;
  /** Whether it looks for updates on the user's own machines. */
  readonly followsOwnBuilds: boolean;
  readonly signer: AppSigner | undefined;
}

export interface SigningIdentity {
  readonly fingerprint: string;
  readonly team: string;
  readonly expiresAt: string;
}

/** An identity as it travels: a PKCS #12 file in base64, and its password. */
export interface ExportedIdentity {
  readonly p12: string;
  readonly password: string;
}

const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const readCertificate = (encoded: string | Uint8Array): SigningIdentity | undefined => {
  try {
    const certificate = new NodeCrypto.X509Certificate(encoded);
    return {
      fingerprint: certificate.fingerprint.replaceAll(":", ""),
      team: /^OU=(.+)$/m.exec(certificate.subject)?.[1] ?? "",
      expiresAt: certificate.validToDate.toISOString(),
    };
  } catch {
    return undefined;
  }
};

/** Reads and moves the signatures and certificates desktop builds depend on. All of it is macOS's. */
export class MacSigning extends Context.Service<
  MacSigning,
  {
    /** The desktop app that started this server, or undefined when none did. */
    readonly app: Effect.Effect<InstalledApp | undefined>;
    /** Undefined when the zip holds no signed app. */
    readonly signerOfBuild: (zip: string) => Effect.Effect<AppSigner | undefined>;
    /** The certificates this Mac can sign builds with, the longest-lasting first. */
    readonly identities: Effect.Effect<ReadonlyArray<SigningIdentity>>;
    /** macOS may ask for the login password on this Mac's screen first. */
    readonly exportIdentity: (
      fingerprint: string,
    ) => Effect.Effect<ExportedIdentity, MacSigningError>;
    readonly importIdentity: (identity: ExportedIdentity) => Effect.Effect<void, MacSigningError>;
    /** Whether Apple's developer tools are installed. */
    readonly hasDeveloperTools: Effect.Effect<boolean>;
  }
>()("t3/desktopBuilds/MacSigning") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const runner = yield* ProcessRunner.ProcessRunner;
  const random = yield* SecureRandom.SecureRandom;
  const onMac = (yield* HostProcess.Platform) === "darwin";
  const executable = yield* HostProcess.ExecutablePath;
  const keychain = path.join(
    yield* HostProcess.HomeDirectory,
    "Library/Keychains/login.keychain-db",
  );

  /** What a command printed, or undefined when it failed. */
  const ask = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: Duration.seconds(60) }).pipe(
      Effect.map((result) => (Number(result.code) === 0 ? result : undefined)),
      Effect.orElseSucceed(() => undefined),
    );

  const signerOf = Effect.fn("MacSigning.signerOf")(
    function* (app: string) {
      const shown = yield* ask("/usr/bin/codesign", ["-d", "-r-", app]);
      // A leading # marks a requirement macOS works out from the signature instead of one in it.
      const requirement = /^(?:# )?designated => (.+)$/m.exec(shown?.stdout ?? "")?.[1];
      if (requirement === undefined) return undefined;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-signer-" });
      const prefix = path.join(directory, "certificate");
      const details = yield* ask("/usr/bin/codesign", [
        "-d",
        "--verbose=2",
        `--extract-certificates=${prefix}`,
        app,
      ]);
      const team = /^TeamIdentifier=(\w+)$/m.exec(details?.stderr ?? "")?.[1];
      const certificate = yield* fs.readFile(`${prefix}0`).pipe(
        Effect.map(readCertificate),
        Effect.orElseSucceed(() => undefined),
      );
      return { requirement: sha256(requirement), team, expiresAt: certificate?.expiresAt };
    },
    Effect.scoped,
    Effect.orElseSucceed(() => undefined),
  );

  const readApp = Effect.gen(function* () {
    const bundle = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(executable)?.[1];
    if (!onMac || config.mode !== "desktop" || bundle === undefined) return undefined;
    const contents = path.join(bundle, "Contents");
    // Only a packaged app has one; `vp run dev:desktop` runs a bare Electron.
    const feed = yield* fs
      .readFileString(path.join(contents, "Resources/app-update.yml"))
      .pipe(Effect.orElseSucceed(() => undefined));
    const version = yield* ask("/usr/libexec/PlistBuddy", [
      "-c",
      "Print CFBundleShortVersionString",
      path.join(contents, "Info.plist"),
    ]);
    if (feed === undefined || version === undefined) return undefined;
    return {
      path: bundle,
      version: version.stdout.trim(),
      followsOwnBuilds: feed.includes(LINKED_UPDATES_FEED_URL),
      signer: yield* signerOf(bundle),
    } satisfies InstalledApp;
  }).pipe(Effect.withSpan("MacSigning.readApp"));

  const signerOfBuild: MacSigning["Service"]["signerOfBuild"] = Effect.fn(
    "MacSigning.signerOfBuild",
  )(
    function* (zip) {
      if (!onMac) return undefined;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-build-signer-" });
      if ((yield* ask("/usr/bin/ditto", ["-x", "-k", zip, directory])) === undefined) {
        return undefined;
      }
      const app = (yield* fs.readDirectory(directory)).find((name) => name.endsWith(".app"));
      return app === undefined ? undefined : yield* signerOf(path.join(directory, app));
    },
    Effect.scoped,
    Effect.orElseSucceed(() => undefined),
  );

  const identities = Effect.gen(function* () {
    if (!onMac) return [];
    const listed = yield* Effect.all(
      [
        ask("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning", keychain]),
        ask("/usr/bin/security", [
          "find-certificate",
          "-a",
          "-c",
          CERTIFICATE_NAME,
          "-p",
          keychain,
        ]),
      ],
      { concurrency: 2 },
    );
    // The first list is of valid certificates with their keys, the second says what is in them.
    const usable = new Set(
      [...(listed[0]?.stdout ?? "").matchAll(/^\s*\d+\) ([0-9A-F]{40}) "(.+)"$/gm)].flatMap(
        ([, fingerprint, name]) =>
          name!.startsWith(`${CERTIFICATE_NAME}: `) ? [fingerprint!] : [],
      ),
    );
    const found = new Map<string, SigningIdentity>();
    for (const [pem] of (listed[1]?.stdout ?? "").matchAll(
      /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g,
    )) {
      const identity = readCertificate(pem);
      if (identity !== undefined && usable.has(identity.fingerprint)) {
        found.set(identity.fingerprint, identity);
      }
    }
    return [...found.values()].sort((a, b) => b.expiresAt.localeCompare(a.expiresAt));
  }).pipe(Effect.withSpan("MacSigning.identities"));

  const exportIdentity: MacSigning["Service"]["exportIdentity"] = Effect.fn(
    "MacSigning.exportIdentity",
  )(
    function* (fingerprint) {
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-certificate-" });
      const script = path.join(directory, "export.swift");
      const output = path.join(directory, "certificate.p12");
      yield* fs.writeFileString(
        script,
        rawAsset("desktopBuilds/exportSigningCertificates.raw.swift"),
      );
      const password = (yield* random.uuidV4()) + (yield* random.uuidV4());
      const result = yield* runner.run({
        command: "/usr/bin/swift",
        args: ["-suppress-warnings", script, output, keychain, fingerprint],
        stdin: `${password}\n${password}\n`,
        timeout: EXPORT_TIMEOUT,
      });
      if (Number(result.code) !== 0) {
        return yield* new MacSigningError({
          message:
            `macOS did not give out the certificate. ${result.stderr.trim().split("\n").at(-1) ?? ""}`.trim(),
        });
      }
      return { p12: Buffer.from(yield* fs.readFile(output)).toString("base64"), password };
    },
    Effect.scoped,
    Effect.catchTags({
      ProcessTimeoutError: (cause) =>
        Effect.fail(
          new MacSigningError({
            message: "Nobody allowed it on that Mac's screen within three minutes. Try again.",
            cause,
          }),
        ),
    }),
    Effect.mapError((cause) =>
      cause._tag === "MacSigningError"
        ? cause
        : new MacSigningError({ message: "Could not read the certificate.", cause }),
    ),
  );

  const importIdentity: MacSigning["Service"]["importIdentity"] = Effect.fn(
    "MacSigning.importIdentity",
  )(
    function* ({ p12, password }) {
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-certificate-" });
      const file = path.join(directory, "certificate.p12");
      yield* fs.writeFile(file, Buffer.from(p12, "base64"), { mode: 0o600 });
      // Its exit code says nothing: it also fails when only the issuer was already there.
      yield* runner.run({
        command: "/usr/bin/security",
        args: ["import", file, "-k", keychain, "-P", password, "-T", "/usr/bin/codesign"],
        timeout: EXPORT_TIMEOUT,
      });
    },
    Effect.scoped,
    Effect.mapError(
      (cause) => new MacSigningError({ message: "Could not add the certificate.", cause }),
    ),
  );

  return MacSigning.of({
    app: yield* Effect.cached(readApp),
    signerOfBuild,
    identities,
    exportIdentity,
    importIdentity,
    hasDeveloperTools: ask("/usr/bin/xcode-select", ["-p"]).pipe(
      Effect.map((result) => result !== undefined),
    ),
  });
});

export const layer = Layer.effect(MacSigning, make);
