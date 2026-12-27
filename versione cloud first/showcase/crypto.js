import { scryptAsync } from "@noble/hashes/scrypt.js";
import { equal as equalBytes } from "@stablelib/constant-time";
export const randomBytes = (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n)));
export const timingSafeEqual = equalBytes;
export function scrypt(password, salt, length, options, callback) {
  scryptAsync(new TextEncoder().encode(password), salt, { ...options, dkLen: length })
    .then(bytes => callback(null, Buffer.from(bytes)), callback);
}
