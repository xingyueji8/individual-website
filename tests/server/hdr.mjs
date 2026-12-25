import assert from "node:assert/strict";
import { hdrInfo, identifyHdr } from "../../src/server/media/hdr.js";

const xmp = Buffer.from('http://ns.adobe.com/xap/1.0/\0<rdf:Description xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" hdrgm:Version="1.0"/>');
const jpeg = Buffer.concat([Buffer.from([255,216,255,225,0,xmp.length+2]), xmp]);
assert.equal(identifyHdr(jpeg), "Ultra HDR");
assert.equal(identifyHdr(Buffer.from([255,216,255,217])), "");
assert.equal(identifyHdr(Buffer.from("ordinary HDR photo.heic")), "");

function box(type, bytes) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(bytes.length + 8);
  head.write(type, 4);
  return Buffer.concat([head, bytes]);
}
const ftyp = box("ftyp", Buffer.from("heic0000"));
const color = transfer => box("colr", Buffer.from([110,99,108,120,0,9,0,transfer,0,9,0]));
for (const [transfer, format] of [[1,""],[16,"PQ"],[18,"HLG"]]) {
  assert.equal(identifyHdr(Buffer.concat([ftyp, color(transfer)])), format);
}
const movie = Buffer.concat([ftyp, box("mdat", Buffer.alloc(2 ** 20)), box("moov", color(18))]);
const reads = [];
const bucket = {
  async get(key, { range: { offset, length } }) {
    reads.push({ offset, length });
    return { size: movie.length, arrayBuffer: () => Uint8Array.from(movie.subarray(offset, offset + length)).buffer };
  }
};
const info = await hdrInfo(bucket, "movie", { video: true });
assert.equal((await info.json()).format, "HLG");
assert.equal(reads.length, 2);
assert.ok(reads.every(read => read.length <= 131072));
assert.equal(info.headers.get("cache-control"), "no-store");
console.log("HDR JPEG, PQ/HLG, SDR and bounded movie reads passed");
