// oxlint-disable effecttsgo/node-builtin-import -- AES-GCM and zstd are not on Effect's services
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import * as Schema from "effect/Schema";

const compress = NodeUtil.promisify(NodeZlib.zstdCompress);
const decompress = NodeUtil.promisify(NodeZlib.zstdDecompress);

const FORMAT = "T3SEAL";
const VERSION = "1\n";
const HEADER = Buffer.from(FORMAT + VERSION, "latin1");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const PREFIX_BYTES = 4 + NONCE_BYTES;
/** Far above any part this writes, so a damaged length cannot ask for all memory. */
const MAX_PART_BYTES = 512 * 1024 * 1024;

export class SealedFileError extends Schema.TaggedError<SealedFileError>()("SealedFileError", {
  reason: Schema.Literals(["damaged", "newer"]),
  message: Schema.String,
}) {}

const damaged = () =>
  new SealedFileError({ reason: "damaged", message: "A saved file is damaged or incomplete." });

/** Ties each part to its file and place, so parts cannot be swapped, dropped or cut off. */
const placeOf = (name: string, index: number, last: boolean) =>
  Buffer.from(JSON.stringify([name, index, last]));

/**
 * Starts a compressed and encrypted `file`. Each part is sealed on its own, so that neither side
 * holds the whole. `name` is part of what is checked when it is opened.
 */
export async function createSealedFile(file: string, key: Buffer, name: string) {
  const handle = await NodeFSP.open(file, "wx", 0o600);
  let bytes = HEADER.length;
  let index = 0;
  const append = async (part: Uint8Array, last: boolean) => {
    const compressed = await compress(part);
    const nonce = NodeCrypto.randomBytes(NONCE_BYTES);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(placeOf(name, index++, last));
    const sealed = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(sealed.length);
    const frame = Buffer.concat([length, nonce, sealed, cipher.getAuthTag()]);
    bytes += frame.length;
    await handle.writeFile(frame);
  };
  try {
    await handle.writeFile(HEADER);
  } catch (error) {
    await handle.close();
    throw error;
  }
  return {
    write: (part: Uint8Array) => append(part, false),
    /** Without this the file counts as cut off. Answers its size. */
    finish: async () => {
      await append(new Uint8Array(), true);
      return bytes;
    },
    close: () => handle.close(),
  };
}
export type SealedFileWriter = Awaited<ReturnType<typeof createSealedFile>>;

export async function sealFile(
  file: string,
  key: Buffer,
  name: string,
  parts: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): Promise<number> {
  const sealed = await createSealedFile(file, key, name);
  try {
    for await (const part of parts) await sealed.write(part);
    return await sealed.finish();
  } finally {
    await sealed.close();
  }
}

/** The parts of a sealed file in order. Throws before the end when any of it is not as written. */
export async function* openSealedFile(
  file: string,
  key: Buffer,
  name: string,
): AsyncGenerator<Buffer> {
  const handle = await NodeFSP.open(file, "r");
  try {
    const { size } = await handle.stat();
    let position = 0;
    const read = async (length: number) => {
      if (position + length > size) throw damaged();
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      if (bytesRead !== length) throw damaged();
      position += length;
      return buffer;
    };
    const header = await read(HEADER.length);
    if (!header.equals(HEADER)) {
      throw header.subarray(0, FORMAT.length).toString("latin1") === FORMAT
        ? new SealedFileError({
            reason: "newer",
            message: "These backups were written by a newer T3 Code.",
          })
        : damaged();
    }
    for (let index = 0; ; index++) {
      const prefix = await read(PREFIX_BYTES);
      const length = prefix.readUInt32BE(0);
      const last = position + length + TAG_BYTES === size;
      const sealed = await read(length);
      const tag = await read(TAG_BYTES);
      const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, prefix.subarray(4));
      decipher.setAAD(placeOf(name, index, last));
      decipher.setAuthTag(tag);
      let compressed: Buffer;
      try {
        compressed = Buffer.concat([decipher.update(sealed), decipher.final()]);
      } catch {
        throw damaged();
      }
      const part = await decompress(compressed, { maxOutputLength: MAX_PART_BYTES });
      if (last) return;
      yield part;
    }
  } finally {
    await handle.close();
  }
}

/** Reads a whole sealed file to its end, which is what proves it can be restored. */
export async function readSealedFile(file: string, key: Buffer, name: string): Promise<Buffer> {
  const parts: Array<Buffer> = [];
  for await (const part of openSealedFile(file, key, name)) parts.push(part);
  return Buffer.concat(parts);
}
