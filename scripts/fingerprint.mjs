// One owner for the fingerprint in asset names: name.<hash>.ext, where <hash> is the
// first FINGERPRINT_HEX hex characters of the sha256 of the served bytes.
// build.mjs names assets with fingerprint(); checks recognise them with FINGERPRINTED.
import { createHash } from "node:crypto";

export const FINGERPRINT_HEX = 12;
export const fingerprint = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, FINGERPRINT_HEX);
export const FINGERPRINTED = new RegExp(`\\.[0-9a-f]{${FINGERPRINT_HEX}}\\.[a-z0-9]+$`);
