// oxlint-disable effecttsgo/node-builtin-import -- reading a file in slices is not on Effect's FileSystem
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { MAX_HANDOFF_HISTORY_UPLOADS } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Tar from "tar";

import {
  ARCHIVE_ATTACHMENTS,
  ARCHIVE_DATABASE,
  ARCHIVE_MANIFEST,
} from "../../historyTransfer/HistoryExporter.ts";

/** Well under what one upload may hold, and small enough to read into memory. */
const PART_BYTES = 32 * 1024 * 1024;
/** Text compresses well, so what arrives may be far larger than what was sent. */
const MAX_UNPACKED_BYTES = 4 * 1024 * 1024 * 1024;

export class HistoryPartsError extends Schema.TaggedError<HistoryPartsError>()(
  "HistoryPartsError",
  { detail: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

const isHistoryPartsError = Schema.is(HistoryPartsError);
const failure = (detail: string) => (cause: unknown) =>
  isHistoryPartsError(cause) ? cause : new HistoryPartsError({ detail, cause });

/** Packs a history archive into files that fit one upload each. */
export const packHistory = Effect.fn("historyParts.pack")(
  (folder: string, outDir: string, partBytes = PART_BYTES) =>
    Effect.tryPromise({
      try: async () => {
        const packed = NodePath.join(outDir, "history.tar.gz");
        await Tar.create(
          { cwd: folder, file: packed, gzip: { level: 1 }, portable: true, strict: true },
          [ARCHIVE_MANIFEST, ARCHIVE_DATABASE, ARCHIVE_ATTACHMENTS],
        );
        const handle = await NodeFSP.open(packed, "r");
        try {
          const { size } = await handle.stat();
          if (size > partBytes * MAX_HANDOFF_HISTORY_UPLOADS) {
            throw new HistoryPartsError({
              detail: "This thread's history and attachments are too large to move.",
            });
          }
          const parts: Array<{ readonly path: string; readonly bytes: number }> = [];
          for (let start = 0; start < size; start += partBytes) {
            const bytes = Math.min(partBytes, size - start);
            const part = NodePath.join(outDir, `history-${parts.length + 1}.part`);
            const { bytesRead, buffer } = await handle.read(Buffer.alloc(bytes), 0, bytes, start);
            if (bytesRead !== bytes)
              throw new Error("The packed history changed while it was read.");
            await NodeFSP.writeFile(part, buffer, { mode: 0o600 });
            parts.push({ path: part, bytes });
          }
          return parts;
        } finally {
          await handle.close();
          await NodeFSP.rm(packed, { force: true });
        }
      },
      catch: failure("The thread's history could not be packed."),
    }),
);

const isExpected = (name: string, type: string) => {
  if (name === ARCHIVE_MANIFEST || name === ARCHIVE_DATABASE) return type === "File";
  if (name === `${ARCHIVE_ATTACHMENTS}/`) return type === "Directory";
  const [folder, file, ...rest] = name.split("/");
  return (
    type === "File" &&
    folder === ARCHIVE_ATTACHMENTS &&
    rest.length === 0 &&
    /^[a-z0-9_-][a-z0-9._-]*$/i.test(file ?? "")
  );
};

/** Unpacks what `packHistory` made. Anything else in it is refused. */
export const unpackHistory = Effect.fn("historyParts.unpack")(
  (parts: ReadonlyArray<string>, folder: string) =>
    Effect.tryPromise({
      try: async () => {
        let bytes = 0;
        let refused = false;
        const extractor = Tar.extract({
          cwd: folder,
          strict: true,
          preserveOwner: false,
          filter: (name, entry) => {
            bytes += entry.size;
            refused ||=
              !("type" in entry) || !isExpected(name, entry.type) || bytes > MAX_UNPACKED_BYTES;
            return !refused;
          },
        });
        const finished = new Promise<void>((resolve, reject) => {
          extractor.once("close", () => resolve());
          extractor.once("error", reject);
        });
        const write = async () => {
          for (const part of parts) {
            const chunk = await NodeFSP.readFile(part);
            if (!extractor.write(chunk)) {
              await Promise.race([
                new Promise<void>((resolve) => extractor.once("drain", () => resolve())),
                finished,
              ]);
            }
          }
          extractor.end();
        };
        await Promise.all([finished, write()]);
        if (refused) throw new Error("The packed history holds something else.");
      },
      catch: failure("The thread's history did not arrive whole."),
    }),
);
