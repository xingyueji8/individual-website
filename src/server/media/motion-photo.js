import { HttpError, SECURITY_HEADERS } from "../http/responses.js";

// A single R2 object keeps deduplication, deletion and the access graph atomic.
// Only keys written after validating the video receive this reserved prefix.
export async function motionPrefix(form, file) {
  const mode = form.get("motion");
  if (!mode) return "";
  const start = Number(form.get("motionOffset"));
  if (!["embedded", "mov", "mp4"].includes(mode) || !Number.isSafeInteger(start) ||
      start < 12 || start + 24 > file.size) throw new HttpError(400, "动态照片参数无效");
  const data = new DataView(await file.slice(start).arrayBuffer());
  if (data.getUint32(4) !== 0x66747970) throw new HttpError(400, "动态照片缺少视频片段");
  let movie = false, media = false, end = 0;
  for (let p = 0, count = 0; p + 8 <= data.byteLength && count < 4096; count++) {
    const size = data.getUint32(p);
    if (size < 8 || p + size > data.byteLength) break;
    const type = data.getUint32(p + 4);
    if (type === 0x6d6f6f76 && size > 8) movie = true;
    if (type === 0x6d646174 && size > 8) media = true;
    p += size;
    end = p;
  }
  if (!movie || !media || (mode !== "embedded" && end !== data.byteLength)) {
    throw new HttpError(400, "动态照片的视频数据不完整");
  }
  return "live-" + mode + "-" + start + "-" + end + "/";
}

export function motionInfo(key) {
  const match = /^media\/\d{4}-\d{2}-\d{2}\/live-(embedded|mov|mp4)-(\d+)-(\d+)\//.exec(key);
  return match ? { mode: match[1], start: Number(match[2]), size: Number(match[3]) } : null;
}

export async function serveMotion(request, bucket, media, info, download) {
  const range = request.headers.get("Range");
  const total = info.size;
  let first = 0, last = total - 1;
  const headers = new Headers(SECURITY_HEADERS);
  const mov = info.mode === "mov";
  headers.set("Content-Type", mov ? "video/quicktime" : "video/mp4");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "private, no-store");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (match) {
      first = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2]));
      if (match[1] && match[2]) last = Math.min(last, Number(match[2]));
    }
    if (!match || first > last || first >= total) {
      headers.set("Content-Range", "bytes */" + total);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", "bytes " + first + "-" + last + "/" + total);
  }
  const name = media.filename.replace(/\.[^.]+$/, "") + (mov ? ".mov" : ".mp4");
  headers.set("Content-Disposition", (download ? "attachment" : "inline") + "; filename*=UTF-8''" + encodeURIComponent(name));
  const length = last + 1 - first;
  headers.set("Content-Length", String(length));
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  const part = await bucket.get(media.object_key, { range: { offset: info.start + first, length } });
  if (!part || part.size < info.start + info.size) throw new HttpError(404, "动态视频不存在");
  return new Response(part.body, { status, headers });
}

// Apple exports two originals. Package both unchanged, with the same basename,
// so their embedded pairing metadata survives the round trip.
export async function pairedDownload(object, media, info, headers) {
  const raw = new Uint8Array(await object.arrayBuffer());
  if (raw.length !== info.start + info.size) throw new HttpError(409, "动态照片不完整");
  const still = media.filename.replace(/[\\/\u0000-\u001f]/g, "-");
  const base = still.replace(/\.[^.]*$/, "");
  const names = [still, base + "." + info.mode];
  const chunks = [raw.subarray(0, info.start), raw.subarray(info.start)];
  const table = Uint32Array.from({length: 256}, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value;
  });
  const local = [], central = [];
  let offset = 0, directorySize = 0;
  for (const [index, bytes] of chunks.entries()) {
    const name = new TextEncoder().encode(names[index]);
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 255];
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x800, true);
    header.setUint16(12, 33, true);
    header.setUint32(14, crc ^ 0xffffffff, true);
    header.setUint32(18, bytes.length, true);
    header.setUint32(22, bytes.length, true);
    header.setUint16(26, name.length, true);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    new Uint8Array(record.buffer, 6, 26).set(new Uint8Array(header.buffer, 4));
    record.setUint32(42, offset, true);
    local.push(header.buffer, name, bytes);
    central.push(record.buffer, name);
    directorySize += 46 + name.length;
    offset += 30 + name.length + bytes.length;
  }
  const footer = new DataView(new ArrayBuffer(22));
  footer.setUint32(0, 0x06054b50, true);
  footer.setUint16(8, 2, true);
  footer.setUint16(10, 2, true);
  footer.setUint32(12, directorySize, true);
  footer.setUint32(16, offset, true);
  headers.set("Content-Type", "application/zip");
  headers.set("Content-Length", String(offset + directorySize + 22));
  headers.set("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(base + ".zip"));
  headers.set("Cache-Control", "private, no-store");
  return new Response(new Blob([...local, ...central, footer.buffer]), { headers });
}
