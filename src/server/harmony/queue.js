/** Harmony's system worker may create private library uploads, not manage Studio. */
import { getUserSession, STUDIO_USERNAME, USER_SESSION_COOKIE } from "../accounts/member-session.js";
import { requireStudioSession } from "../accounts/studio-session.js";
import { readJson } from "../http/request.js";
import { HttpError, json } from "../http/responses.js";
import { adminAssetUploads, createPrivateQueueUpload } from "../media/file-upload.js";
import { safeAssetFilename } from "../media/formats.js";
import { hmac, sha256 } from "../shared/crypto.js";
import { getCookie } from "../shared/request-meta.js";
import { nowIso } from "../shared/values.js";

export async function issueQueueGrant(request, env) {
  const session = await requireStudioSession(request, env);
  const member = session.viaMember && await getUserSession(request, env, false);
  if (!member || member.username_normalized !== STUDIO_USERNAME || member.status !== "approved") {
    throw new HttpError(403, "请使用站长账号登录");
  }
  // Reopening Studio with the same session must not invalidate in-flight parts.
  const secret = await hmac("xyj.harmony.private-upload.v1", getCookie(request, USER_SESSION_COOKIE));
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS harmony_queue_grants (
      grant_hash TEXT PRIMARY KEY, session_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL
    )
  `).run();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM harmony_queue_grants WHERE expires_at <= ?").bind(nowIso()),
    env.DB.prepare("INSERT OR IGNORE INTO harmony_queue_grants(grant_hash,session_hash,expires_at) VALUES(?,?,?)")
      .bind(await sha256(secret), member.token_hash, member.expires_at),
  ]);
  return json({ owner: member.id, secret, expires: Date.parse(member.expires_at) }, 200,
    { "Cache-Control": "private, no-store" });
}

async function authorize(request, env) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization") || "");
  if (!match) throw new HttpError(401, "需要重新登录");
  const member = await env.DB.prepare(`
    SELECT u.id FROM harmony_queue_grants q
      JOIN user_sessions s ON s.token_hash=q.session_hash
      JOIN users u ON u.id=s.user_id
    WHERE q.grant_hash=? AND q.expires_at>? AND s.revoked_at IS NULL AND s.expires_at>?
      AND u.status='approved' AND u.username_normalized=?
      AND NOT EXISTS (SELECT 1 FROM settings WHERE key='owner_user_id' AND value<>'' AND value<>u.id)
  `).bind(await sha256(match[1]), nowIso(), nowIso(), STUDIO_USERNAME).first();
  if (!member || request.headers.get("X-XYJ-Owner") !== member.id) throw new HttpError(401, "上传权限已失效，请重新登录");
  return member.id;
}

// A stable, account-scoped ID covers retries after a lost create or complete response.
export async function harmonyQueue(request, env, url) {
  const route = /^\/api\/harmony\/queue\/([a-f0-9]{32})(?:\/(complete|part\/([1-9][0-9]{0,4})))?$/.exec(url.pathname);
  if (!route) throw new HttpError(404, "任务路径无效");
  const owner = await authorize(request, env);
  const id = "hq_" + (await sha256(owner + "/" + route[1])).slice(0, 40);
  const row = await env.DB.prepare(`
    SELECT a.status,a.filename,a.size_bytes,a.updated_at,up.id AS session,up.expires_at
    FROM assets a LEFT JOIN asset_uploads up ON up.asset_id=a.id AND up.variant_label=''
    WHERE a.id=?
  `).bind(id).first();
  if (request.method === "POST" && !route[2]) {
    const data = await readJson(request);
    const filename = safeAssetFilename(data.filename);
    const size = Number(data.sizeBytes);
    if (row && (Number(row.size_bytes) !== size || row.filename !== filename)) {
      throw new HttpError(409, "任务与原始文件不匹配");
    }
    if (row?.status === "ready") return { ok: true, sizeBytes: size, assetId: id };
    if (row?.session && row.expires_at > nowIso()) {
      return adminAssetUploads(new Request(request.url), env, row.session);
    }
    if (row && (row.status !== "uploading" || (!row.session && Date.now() - Date.parse(row.updated_at) < 120000))) {
      throw new HttpError(503, "上传会话正在创建，请稍后再试");
    }
    return createPrivateQueueUpload(env, id, filename, size, row);
  }
  if (!row?.session || row.status !== "uploading") throw new HttpError(409, "请同步上传进度");
  if (route[3] && request.method === "PUT") {
    return adminAssetUploads(request, env, row.session, "part", route[3]);
  }
  if (route[2] === "complete" && request.method === "POST") {
    return adminAssetUploads(request, env, row.session, "complete");
  }
  throw new HttpError(405, "不支持的任务操作");
}
