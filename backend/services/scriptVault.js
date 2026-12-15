"use strict";

/**
 * Encryption at rest for the Script Console (see routes/scriptConsole.js). Saved scripts, run history and output are
 * AES-256-GCM encrypted with a key the server derives (HKDF-SHA256) from SCRIPT_CONSOLE_SECRET, or JWT_SECRET when that
 * is not set, so a copy of the database alone reads nothing. There is no key for a person to enter: being signed in as
 * a super admin is what opens the console (decided 2026-12-15). Changing that secret makes the saved rows unreadable.
 */

const crypto = require("crypto");

let cached = null;
/** The 32-byte encryption key, from the server's own secret. */
function serverEncKey() {
  if (cached) return cached;
  const secret = process.env.SCRIPT_CONSOLE_SECRET || process.env.JWT_SECRET;
  if (!secret) throw Object.assign(new Error("The Script Console needs SCRIPT_CONSOLE_SECRET or JWT_SECRET on the server."), { status: 503 });
  cached = Buffer.from(crypto.hkdfSync("sha256", Buffer.from(secret, "utf8"), Buffer.alloc(0), "civilier/script-console/aes-256-gcm", 32));
  return cached;
}

/** "v1:" + base64(iv | tag | ciphertext). Null stays null. */
function encrypt(encKey, plaintext) {
  if (plaintext === null || plaintext === undefined) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encKey, iv);
  const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  return "v1:" + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64");
}

/** The text, or null when it was not written with this key (a wrong key never yields garbage). */
function decrypt(encKey, blob) {
  if (blob === null || blob === undefined) return null;
  try {
    if (!String(blob).startsWith("v1:")) return null;
    const raw = Buffer.from(String(blob).slice(3), "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", encKey, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

module.exports = { serverEncKey, encrypt, decrypt };
