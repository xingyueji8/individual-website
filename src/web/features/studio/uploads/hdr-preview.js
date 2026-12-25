// Preserve the small secondary JPEG, never the full-size primary or its EXIF.
// A new MPF index is necessary because the compressed primary changes offsets.
(() => {
  const decoder = new TextDecoder("latin1");
  const encoder = new TextEncoder();
  const limit = 4 * 1024 * 1024;

  function rotated(header, text) {
    const start = text.indexOf("Exif\0\0");
    if (start < 0) return false;
    const view = new DataView(header, start + 6);
    const little = view.getUint16(0) === 0x4949;
    const directory = view.getUint32(4, little);
    const count = view.getUint16(directory, little);
    for (let n = 0; n < count; n++) {
      const item = directory + 2 + n * 12;
      if (view.getUint16(item, little) === 0x112) return view.getUint16(item + 8, little) !== 1;
    }
    return false;
  }

  function jpegSegment(marker, bytes) {
    const length = bytes.length + 2;
    return new Blob([new Uint8Array([255, marker, length >> 8, length & 255]), bytes]);
  }

  function directory(size) {
    const xmp = 'http://ns.adobe.com/xap/1.0/\0' +
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description rdf:about="" xmlns:Container="http://ns.google.com/photos/1.0/container/" ' +
      'xmlns:Item="http://ns.google.com/photos/1.0/container/item/" xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" hdrgm:Version="1.0">' +
      '<Container:Directory><rdf:Seq><rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="Primary" Item:Mime="image/jpeg"/></rdf:li>' +
      '<rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="GainMap" Item:Mime="image/jpeg" Item:Length="' + size + '"/></rdf:li>' +
      '</rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>';
    return jpegSegment(225, encoder.encode(xmp));
  }

  function mpf(jpegSize, xmpSize, gainSize) {
    const data = new Uint8Array(86);
    data.set(encoder.encode("MPF\0MM"));
    const view = new DataView(data.buffer, 4);
    view.setUint16(2, 42);
    view.setUint32(4, 8);
    view.setUint16(8, 3);
    function entry(offset, tag, type, count, value) {
      view.setUint16(offset, tag);
      view.setUint16(offset + 2, type);
      view.setUint32(offset + 4, count);
      view.setUint32(offset + 8, value);
    }
    entry(10, 0xb000, 7, 4, 0x30313030);
    entry(22, 0xb001, 4, 1, 2);
    entry(34, 0xb002, 7, 32, 50);
    const primarySize = jpegSize + xmpSize + data.length + 4;
    const tiffStart = 2 + xmpSize + 8;
    view.setUint32(50, 0x030000);
    view.setUint32(54, primarySize);
    view.setUint32(70, gainSize);
    view.setUint32(74, primarySize - tiffStart);
    return jpegSegment(226, data);
  }

  async function preserveGain(file, preview) {
    if (!preview || !(file.type === "image/jpeg" || /\.jpe?g$/i.test(file.name))) return preview;
    let bitmap;
    try {
      const header = await file.slice(0, 131072).arrayBuffer();
      const text = decoder.decode(header);
      if (!text.includes("http://ns.adobe.com/hdr-gain-map/1.0/") || rotated(header, text)) return preview;
      const item = text.match(/<Container:Item\b[^>]*Item:Semantic=["']GainMap["'][^>]*>/)?.[0];
      const size = Number(item?.match(/Item:Length=["'](\d+)["']/)?.[1]);
      if (!size || size >= limit || size >= file.size - 4) return preview;
      const gain = file.slice(-size);
      const lead = decoder.decode(await file.slice(-size - 2, -size + Math.min(65536, size - 1)).arrayBuffer());
      if (!lead.startsWith("\xff\xd9\xff\xd8") || !lead.includes("hdrgm:GainMapMax") ||
          !lead.includes("hdrgm:HDRCapacityMax") || lead.includes("Exif\0\0") ||
          /hdrgm:BaseRenditionIsHDR=["']True/i.test(lead)) return preview;
      bitmap = await createImageBitmap(preview);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      const jpeg = await new Promise(done => canvas.toBlob(done, "image/jpeg", .91));
      canvas.width = canvas.height = 1;
      if (!jpeg || jpeg.type !== "image/jpeg") return preview;
      const xmp = directory(size);
      const result = new File([jpeg.slice(0, 2), xmp, mpf(jpeg.size, xmp.size, size), jpeg.slice(2), gain],
        "preview.hdr.jpg", { type: "image/jpeg" });
      return result.size <= limit ? result : preview;
    } catch {
      return preview;
    } finally { bitmap?.close(); }
  }
  globalThis.preservePhotoHDR = preserveGain;
})();
