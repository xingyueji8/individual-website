/** 从 R2 输出图片预览、原图或锁定占位图。 */
import { motionInfo, serveMotion, pairedDownload } from "./motion-photo.js";
import { hdrInfo } from "./hdr.js";
import { entryBackgroundPhotos, readEntryBackgroundConfig } from "../content/background-selection.js";
import { contentSecurity } from "../content/permissions.js";
import { normalizedVisibility } from "../content/visibility.js";
import { HttpError, matchesETag, SECURITY_HEADERS } from "../http/responses.js";

const PROTECTED_IMAGE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><defs><pattern id="m" width="80" height="80" patternUnits="userSpaceOnUse"><path fill="#d4d5d6" d="M0 0h80v80H0z"/><path fill="#9da3a9" d="M0 0h40v40H0zm40 40h40v40H40z"/><path fill="#b7bcc1" d="M40 0h40v40H40z"/></pattern></defs><path fill="url(#m)" d="M0 0h320v240H0z"/><rect x="132" y="102" width="56" height="48" rx="8" fill="#fff"/><path d="M143 102V90a17 17 0 0134 0v12" fill="none" stroke="#fff" stroke-width="8"/></svg>';

export async function serveMedia(request, env, id, share = null) {
  if (!env.BUCKET) throw new HttpError(503, "R2 存储桶尚未绑定");
  const security = share ? { requireView: (kind, target, options) => share.require(kind, target, options), canDownload: () => share.allowDownload }
    : await contentSecurity(request, env, { targets: [{ kind: "media", id }] });
  const requestParams = new URL(request.url).searchParams;
  if (requestParams.get("background") === "1" && requestParams.get("mosaic") === "1") throw new HttpError(404, "背景图片不存在");
  security.requireView("media", id, { allowLocked: requestParams.get("mosaic") === "1" });
  if (requestParams.get("mosaic") === "1") {
    const row = await env.DB.prepare("SELECT mosaic_object_key FROM media WHERE id=?").bind(id).first();
    const mosaic = row?.mosaic_object_key ? await env.BUCKET.get(row.mosaic_object_key) : null;
    return mosaic ? new Response(mosaic.body, { headers: { ...SECURITY_HEADERS, "Content-Type": "image/webp", "Cache-Control": "private, no-store" } })
      : new Response(PROTECTED_IMAGE_SVG, { headers: { ...SECURITY_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "private, no-store" } });
  }
  const media = await env.DB.prepare(`
    SELECT m.id, m.section_id, m.subsection_id, m.album_id, m.object_key, m.preview_object_key,
           m.filename, m.mime_type, m.kind, m.visibility AS media_visibility,
           s.visibility AS section_visibility, ss.visibility AS subsection_visibility,
           a.visibility AS album_visibility
    FROM media m LEFT JOIN portfolio_sections s ON s.id = m.section_id
    LEFT JOIN portfolio_subsections ss ON ss.id = m.subsection_id
    LEFT JOIN albums a ON a.id = m.album_id
    WHERE m.id = ?
  `).bind(id).first();
  if (!media) throw new HttpError(404, "图片不存在");
  const params = new URL(request.url).searchParams;
  const wantsDownload = params.get("download") === "1";
  /*
   * 只有 ?preview=1 属于普通网站预览。去掉 preview 参数、直接访问 /media/id
   * 或使用 download=1 都是在请求原片，必须通过独立的下载权限校验。
   * 这样即使游客手工修改地址，也不能绕过前端隐藏的下载按钮。
   */
  const isPublicBackground = params.get("background") === "1";
  if (share && isPublicBackground) throw new HttpError(404, "分享入口不提供网站背景");
  const requestsOriginal = wantsDownload || (params.get("preview") !== "1" && !isPublicBackground);
  const modes = [media.section_visibility,
    ...(media.subsection_id ? [media.subsection_visibility] : []),
    ...(media.album_id ? [media.album_visibility] : []), media.media_visibility]
    .map(normalizedVisibility);
  const isProtected = modes.some((mode) => mode !== "public");
  if (isPublicBackground && isProtected) throw new HttpError(404, "图片不存在");
  if (isPublicBackground) {
    const { config } = await readEntryBackgroundConfig(env);
    // Recheck the scope and public ancestors on every image request, including
    // old carousel URLs. Admin/member sessions and redeemed locks cannot widen it.
    if (wantsDownload || !(await entryBackgroundPhotos(env, config, { id, limit: 1 })).length) {
      throw new HttpError(404, "图片不在当前背景轮播范围内");
    }
  }
  // requireView already checks the complete ancestor graph and selected users.
  // 公开查看不等于公开下载，读取原片仍须满足全部下载限制。
  if (requestsOriginal) security.requireView("media", id, { download: true });
  const live = motionInfo(media.object_key);
  if (params.get("motion") === "1") {
    if (isPublicBackground || !live) throw new HttpError(404, "没有动态照片");
    return serveMotion(request, env.BUCKET, media, live, wantsDownload);
  }
  const hdrPreview = media.preview_object_key?.endsWith(".hdr.jpg") || false;
  if (request.method === "GET" && !requestsOriginal && !isPublicBackground && params.get("hdr") === "1") {
    return hdrInfo(env.BUCKET, media.object_key, { original: security.canDownload("media", id), hdrPreview, live: live?.mode });
  }
  // 下载和有权限的原片展示始终取 object_key。
  const usePreview = !requestsOriginal && Boolean(media.preview_object_key);
  const ifMatch = request.headers.get("If-Match");
  const metadataOnly = request.method === "HEAD" || request.headers.has("If-None-Match") || Boolean(ifMatch);
  const load = (key) => metadataOnly ? env.BUCKET.head(key) : env.BUCKET.get(key);
  const preview = usePreview ? await load(media.preview_object_key) : null;
  if (!requestsOriginal && !preview && !security.canDownload("media", id)) {
    return new Response(PROTECTED_IMAGE_SVG, { headers: { ...SECURITY_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "private, no-store" } });
  }
  const objectKey = preview ? media.preview_object_key : media.object_key;
  const object = preview || await load(objectKey);
  if (!object) throw new HttpError(404, "图片文件不存在");
  if (ifMatch && ifMatch !== object.httpEtag) throw new HttpError(412, "图片版本已更新");
  const headers = new Headers(SECURITY_HEADERS);
  object.writeHttpMetadata(headers);
  headers.set("Content-Type", preview ? (hdrPreview ? "image/jpeg" : "image/webp") : media.mime_type);
  headers.set("ETag", object.httpEtag);
  const revalidatePreview = preview && !share && !isPublicBackground &&
    !security.chain("media", id).some(node => security.locks.has(`${node.targetKind}:${node.id}`));
  headers.set(
    "Cache-Control",
    revalidatePreview ? "private, no-cache, must-revalidate" : "private, no-store",
  );
  if (revalidatePreview) headers.set("Vary", "Cookie, X-Content-Grants");
  const offlinePreview = !share && !isPublicBackground && security.permitsOfflinePreview("media", id);
  if (offlinePreview) headers.set("X-XYJ-Offline-Preview", "1");
  // Only return an unchanged response after checking inherited access and locks.
  if ((revalidatePreview || (offlinePreview && request.headers.get("X-XYJ-Preview-Revalidate") === "1"))
      && matchesETag(request, object.httpEtag)) return new Response(null, { status: 304, headers });
  const previewName = media.filename.replace(/\.[^.]+$/, "") + (hdrPreview ? "-preview.jpg" : "-preview.webp");
  headers.set("Content-Length", String(object.size));
  headers.set(
    "Content-Disposition",
    `${wantsDownload ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(preview ? previewName : media.filename)}`,
  );
  if (!preview && live && live.mode !== "embedded") {
    if (wantsDownload && request.method === "HEAD") {
      headers.set("Content-Type", "application/zip");
      headers.delete("Content-Length");
      headers.set("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(media.filename.replace(/\.[^.]+$/, "") + ".zip"));
      return new Response(null, { headers });
    }
    const range = { offset: 0, length: live.start };
    if (!wantsDownload) headers.set("Content-Length", String(range.length));
    if (request.method === "HEAD") return new Response(null, { headers });
    if (wantsDownload && !metadataOnly) return pairedDownload(object, media, live, headers);
    if (!metadataOnly) await object.body.cancel();
    const result = await env.BUCKET.get(media.object_key, {
      onlyIf: { etagMatches: object.etag }, ...(wantsDownload ? {} : { range }),
    });
    if (!result?.body) throw new HttpError(412, "动态照片已更新");
    if (wantsDownload) return pairedDownload(result, media, live, headers);
    return new Response(result.body, { headers });
  }
  if (request.method === "HEAD") return new Response(null, { headers });
  if (!metadataOnly) return new Response(object.body, { headers });
  const fresh = await env.BUCKET.get(objectKey, { onlyIf: { etagMatches: object.etag } });
  if (!fresh) throw new HttpError(404, "图片文件不存在");
  if (!("body" in fresh)) throw new HttpError(412, "图片版本已更新");
  return new Response(fresh.body, { headers });
}
