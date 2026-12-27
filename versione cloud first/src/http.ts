// Pezzi HTTP comuni a file statici e API: intestazioni di sicurezza e compressione.

import type { IncomingMessage } from "node:http";
import { brotliCompressSync, constants } from "node:zlib";

export const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
};

/** brotli se il browser lo accetta, poi gzip, altrimenti niente. */
export function pickEncoding(req: IncomingMessage): "br" | "gzip" | null {
  const accepted = String(req.headers["accept-encoding"] ?? "");
  if (/\bbr\b/.test(accepted)) return "br";
  return /\bgzip\b/.test(accepted) ? "gzip" : null;
}

export const brotli = (data: Buffer, quality: number) =>
  brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: quality } });
