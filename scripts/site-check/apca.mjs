// APCA-W3 0.0.98G-4g lightness contrast (Lc), as published in Myndex/apca-w3 src/apca-w3.js
// (SA98G constants). Copied from a local aya working copy (tools/apca.mjs); that copy is not on
// bounded-systems/aya main, and its sha256 does not equal aya evidence.json's tool/apca pin, so
// no blessing is claimed here. site-check.mjs pins this file by sha256.
const S = { mainTRC: 2.4, sRco: 0.2126729, sGco: 0.7151522, sBco: 0.0721750, normBG: 0.56, normTXT: 0.57,
  revTXT: 0.62, revBG: 0.65, blkThrs: 0.022, blkClmp: 1.414, scaleBoW: 1.14, scaleWoB: 1.14,
  loBoWoffset: 0.027, loWoBoffset: 0.027, deltaYmin: 0.0005, loClip: 0.1 };
const Y = (rgb) => rgb.reduce((t, v, i) => t + (v / 255) ** S.mainTRC * [S.sRco, S.sGco, S.sBco][i], 0);
/** Lc of text `fg` on background `bg` (8-bit sRGB triples); positive for dark on light. */
export function apcaLc(fg, bg) {
  let t = Y(fg), b = Y(bg);
  t = t > S.blkThrs ? t : t + (S.blkThrs - t) ** S.blkClmp;
  b = b > S.blkThrs ? b : b + (S.blkThrs - b) ** S.blkClmp;
  if (Math.abs(b - t) < S.deltaYmin) return 0;
  if (b > t) { const s = (b ** S.normBG - t ** S.normTXT) * S.scaleBoW; return s < S.loClip ? 0 : (s - S.loBoWoffset) * 100; }
  const s = (b ** S.revBG - t ** S.revTXT) * S.scaleWoB; return s > -S.loClip ? 0 : (s + S.loWoBoffset) * 100;
}
