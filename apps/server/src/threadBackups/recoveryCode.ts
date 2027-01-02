// oxlint-disable effecttsgo/node-builtin-import -- key derivation and keyed hashes are synchronous in node:crypto
import * as NodeCrypto from "node:crypto";

/** Without the letters that read as digits, so a code can be copied from paper. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SECRET_BYTES = 20;
const SECRET_LENGTH = (SECRET_BYTES * 8) / 5;
const CHECK_LENGTH = 4;
const GROUP_LENGTH = 6;

function toBase32(bytes: Uint8Array): string {
  let text = "";
  let held = 0;
  let bits = 0;
  for (const byte of bytes) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET[(held >> bits) & 31];
      held &= (1 << bits) - 1;
    }
  }
  return text;
}

const checksum = (secret: string) =>
  toBase32(NodeCrypto.createHash("sha256").update(secret).digest()).slice(0, CHECK_LENGTH);

const format = (code: string) => code.match(new RegExp(`.{${GROUP_LENGTH}}`, "g"))!.join("-");

export function makeRecoveryCode(random: Uint8Array): string {
  const secret = toBase32(random);
  return format(secret + checksum(secret));
}
makeRecoveryCode.bytes = SECRET_BYTES;

/** The code as it was first shown, however it was typed. Null when a character is wrong. */
export function parseRecoveryCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  if (code.length !== SECRET_LENGTH + CHECK_LENGTH) return null;
  const secret = code.slice(0, SECRET_LENGTH);
  return checksum(secret) === code.slice(SECRET_LENGTH) ? format(code) : null;
}

/** Whether a short text has a code in it. In a long one, such as a key file, chance finds some. */
export function hasRecoveryCode(text: string): boolean {
  if (text.length > 200) return false;
  const typed = text.replace(/[\s-]/g, "");
  const length = SECRET_LENGTH + CHECK_LENGTH;
  for (let at = 0; at + length <= typed.length; at += 1) {
    if (parseRecoveryCode(typed.slice(at, at + length)) !== null) return true;
  }
  return false;
}

export interface VaultKeys {
  /** Encrypts every file. */
  readonly files: Buffer;
  /** Names files, so a listing says nothing about what they hold. */
  readonly names: Buffer;
  /** Encrypts the user's signing certificates, which are no part of the backups. */
  readonly certificates: Buffer;
  /** Kept with the vault to recognise the right code. It opens nothing. */
  readonly check: string;
}

/** The code carries 160 random bits, so a fast derivation is enough. */
export function deriveVaultKeys(code: string, vaultId: string): VaultKeys {
  const derive = (purpose: string) =>
    Buffer.from(
      NodeCrypto.hkdfSync("sha256", code.replaceAll("-", ""), vaultId, `t3 threads ${purpose}`, 32),
    );
  return {
    files: derive("files"),
    names: derive("names"),
    certificates: derive("certificates"),
    check: derive("check").toString("hex"),
  };
}

export const objectName = (keys: VaultKeys, ...parts: ReadonlyArray<string | number>) =>
  NodeCrypto.createHmac("sha256", keys.names).update(JSON.stringify(parts)).digest("hex");
