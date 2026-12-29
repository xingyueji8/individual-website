import { json } from "../http/responses.js";

// Inspect headers only. Bit depth, filename and a wide colour gamut alone do
// not identify HDR. The offsets in a 'colr' property are relative to nclx.
const limit = 128 * 1024;
const latin = new TextDecoder("latin1");
export function identifyHdr(bytes, video = false, movieBox = false) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = latin.decode(bytes);
  if (!video && bytes[0] === 255 && bytes[1] === 216) {
    for (let p = 2; p + 4 <= bytes.length && bytes[p] === 255;) {
      const marker = bytes[p + 1], length = view.getUint16(p + 2);
      if (length < 2 || marker === 218 || marker === 217) break;
      const data = text.slice(p + 4, p + 2 + length);
      if (marker === 225 && data.startsWith("http://ns.adobe.com/xap/1.0/\0")
          && data.includes("http://ns.adobe.com/hdr-gain-map/1.0/")
          && /hdrgm:Version\s*=\s*["']1\.0["']/.test(data)) return "Ultra HDR";
      if (marker === 226 && data.startsWith("urn:iso:std:iso:ts:21496:-1\0")) return "ISO HDR";
      p += length + 2;
    }
    return "";
  }
  if (!movieBox && text.slice(4, 8) !== "ftyp") return "";
  if (video && /dvcC|dvvC|dvwC|dvhe|dvh1/.test(text)) return "Dolby Vision";
  if (!video && (/auxC[\s\S]{4}urn:com:apple:photo:\d+:aux:hdrgainmap/.test(text)
      || text.includes("urn:iso:std:iso:ts:21496:-1") || /infe.{8,16}tmap/s.test(text))) return "HDR Gain Map";
  for (const match of text.matchAll(/colrncl[xc]/g)) {
    if (match.index + 12 > bytes.length) continue;
    const transfer = view.getUint16(match.index + 10);
    if (transfer === 16) return "PQ";
    if (transfer === 18) return "HLG";
  }
  return "";
}

export async function hdrInfo(bucket, key, { video = false, original = false, hdrPreview = false, live } = {}) {
  if (hdrPreview) return json({ format: "Ultra HDR", original, hdrPreview, live });
  const read = async (offset, length) => {
    const part = await bucket.get(key, { range: { offset, length } });
    if (!part) return null;
    return { bytes: new Uint8Array(await part.arrayBuffer()), size: part.size };
  };
  const first = await read(0, limit);
  if (!first) return json({ format: "" });
  let format = identifyHdr(first.bytes, video);
  // Many cameras put moov after a multi-GB mdat. Skip its bytes by size,
  // never download the entire video just to choose a source.
  if (video && !format) {
    const view = new DataView(first.bytes.buffer);
    for (let p = 0; p + 8 <= first.bytes.length;) {
      const length = view.getUint32(p);
      const extended = length === 1 && p + 16 <= first.bytes.length;
      const size = extended ? Number(view.getBigUint64(p + 8)) : length;
      if (size < (extended ? 16 : 8) || !Number.isSafeInteger(size) || p + size > first.size) break;
      p += size;
      if (p >= first.bytes.length && p < first.size) {
        const tail = await read(p, Math.min(limit, first.size - p));
        if (tail) format = identifyHdr(tail.bytes, true, true);
        break;
      }
    }
  }
  return json({ format, original, hdrPreview, live });
}
