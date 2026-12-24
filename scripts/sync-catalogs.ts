import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const decodeConfig = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      defaultLocale: Schema.Literal("en"),
      src: Schema.Array(Schema.String),
    }),
  ),
);
const encodeConfig = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// Scan into a private directory. Running GT against the real catalogs here
// could overwrite a partially resolved locale or read Git conflict markers.
export const scanMessages = Effect.fn("sync.scanMessages")(function* (app: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const config = yield* decodeConfig(yield* fs.readFileString(path.join(app, "gt.config.json")));
  const temp = yield* fs.makeTempDirectoryScoped({
    directory: path.resolve(app),
    prefix: ".sync-gt-",
  });
  const relative = path.basename(temp);
  yield* fs.writeFileString(
    path.join(temp, "gt.config.json"),
    yield* encodeConfig({
      ...config,
      locales: [],
      files: { gt: { output: `${relative}/[locale].json` } },
    }),
  );
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      "node",
      ["node_modules/gt/bin/main.js", "generate", "--config", `${relative}/gt.config.json`],
      { cwd: app },
    ),
  );
  const [output, status] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
    { concurrency: 2 },
  );
  if (status !== 0) return yield* Effect.fail(`${app} message scan failed: ${output.slice(-1500)}`);
  const english = yield* fs.readFileString(path.join(temp, "en.json"));
  const messages = yield* Effect.try({
    try: () => catalog(english),
    catch: () => `Invalid scan in ${app}`,
  });
  if (!messages?.size) return yield* Effect.fail(`No valid messages scanned in ${app}`);
  return messages;
}, Effect.scoped);

function catalog(text: string) {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const entries = Object.entries(value);
  if (entries.some(([key]) => !/^[a-f0-9]{16}$/.test(key))) return;
  const rows = text
    .trim()
    .slice(2, -2)
    .split(/,\n(?=  ")/);
  const result = new Map<string, string>();
  for (const row of rows) {
    const key = /^  "([a-f0-9]{16})": /.exec(row)?.[1];
    if (!key || !Object.hasOwn(value, key)) return;
    if (result.has(key) && result.get(key) !== row) return;
    result.set(key, row);
  }
  if (result.size === entries.length) return result;
  return undefined;
}

export function mergeCatalog(
  base: string,
  ours: string,
  theirs: string,
  messages: ReadonlyMap<string, string>,
  english: boolean,
) {
  const a = catalog(base);
  const b = catalog(ours);
  const c = catalog(theirs);
  if (!a || !b || !c) return;
  // A missing fork-only message may mean a caller was lost during the port.
  for (const key of b.keys()) {
    if (!messages.has(key) && (c.has(key) || !a.has(key))) return;
  }
  const result: string[] = [];
  for (const key of [...messages.keys()].sort()) {
    const before = a.get(key);
    const left = b.get(key);
    const right = c.get(key);
    // A deletion on one side is not a deletion in the merged source.
    // Keep the surviving translation, but never guess between two edits.
    if (left && right && left !== right && left !== before && right !== before) return;
    const row = left === before ? (right ?? left) : (left ?? right);
    if (!row) return;
    if (english) {
      const source = messages.get(key);
      if (
        !source ||
        JSON.stringify(JSON.parse(`{${source}}`)) !== JSON.stringify(JSON.parse(`{${row}}`))
      )
        return;
    }
    result.push(row);
  }
  const output = `{\n${result.join(",\n")}\n}\n`;
  if (catalog(output)) return output;
  return undefined;
}
