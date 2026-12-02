import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const CREDENTIAL_CONTEXT = Buffer.from("zkteco-biotime-reporting:credential:v1");

export type EncryptedSecret = {
  keyId: string;
  nonce: string;
  ciphertext: string;
  tag: string;
};

export function readCredentialEncryptionKey(value = process.env.CREDENTIAL_ENCRYPTION_KEY): Buffer {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("CREDENTIAL_ENCRYPTION_KEY debe codificar exactamente 32 bytes en base64url.");
  }
  const key = Buffer.from(value, "base64url");
  if (key.length !== KEY_BYTES || key.toString("base64url") !== value) {
    throw new Error("CREDENTIAL_ENCRYPTION_KEY debe codificar exactamente 32 bytes en base64url.");
  }
  return key;
}

function keyId(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export function encryptSecret(plaintext: string, key = readCredentialEncryptionKey()): EncryptedSecret {
  if (key.length !== KEY_BYTES) throw new Error("La clave de cifrado debe tener 32 bytes.");
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(CREDENTIAL_CONTEXT);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    keyId: keyId(key),
    nonce: nonce.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
  };
}

export function decryptSecret(encrypted: EncryptedSecret, key = readCredentialEncryptionKey()): string {
  if (key.length !== KEY_BYTES || encrypted.keyId !== keyId(key)) throw new Error("La clave de cifrado no corresponde a este secreto.");
  const nonce = Buffer.from(encrypted.nonce, "base64url");
  const ciphertext = Buffer.from(encrypted.ciphertext, "base64url");
  const tag = Buffer.from(encrypted.tag, "base64url");
  if (nonce.length !== NONCE_BYTES || tag.length !== 16) throw new Error("El secreto cifrado está mal formado.");

  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(CREDENTIAL_CONTEXT);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
