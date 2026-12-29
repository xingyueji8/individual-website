import uiUpdate from "./ui-update.js";
import { readJson } from "../http/request.js";
import { HttpError, json, SECURITY_HEADERS } from "../http/responses.js";

const repo = "xingyueji8/individual-website";
const repoId = "1178661572";
const issuer = "https://token.actions.githubusercontent.com";
const workerPath = "/api/android/release-worker";
const assetPath = "/api/android/releases";
const maxBytes = 64 * 1024 * 1024;
const packageName = "cn.com.xingyueji.reader";
const signingCert = "960032de5e64bd63197ef49af76d617b5e6b1e7f8cfb190f962c9e81608f70f5";
const initialVersion = 9; // 1.5.2 is the first release signed for the reader package.
const mime = "application/vnd.android.package-archive";
let keys;

function decode(part) {
  return Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
}

async function signingKeys() {
  if (!keys || keys.expires <= Date.now()) {
    const value = fetch(issuer + "/.well-known/jwks", { signal: AbortSignal.timeout(7000) }).then(async (response) => {
      if (!response.ok) throw new Error();
      return (await response.json()).keys;
    }).catch((error) => {
      keys = null;
      throw error;
    });
    keys = { value, expires: Date.now() + 5 * 60_000 };
  }
  return keys.value;
}

async function requireReleaseWorker(request) {
  const token = request.headers.get("Authorization") || "";
  try {
    const parts = token.length <= 8192 && /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(token);
    if (!parts) throw new Error();
    const decoder = new TextDecoder();
    const [, headerPart, claimsPart, signature] = parts;
    const header = JSON.parse(decoder.decode(decode(headerPart)));
    const claims = JSON.parse(decoder.decode(decode(claimsPart)));
    const now = Math.floor(Date.now() / 1000);
    if (header.alg !== "RS256" || typeof header.kid !== "string" || claims.iss !== issuer
        || claims.aud !== "https://xingyueji.com.cn" + workerPath
        || claims.repository_id !== repoId || claims.repository !== repo || claims.ref !== "refs/heads/main"
        || claims.workflow_ref !== repo + "/.github/workflows/android-release.yml@refs/heads/main"
        || !["schedule", "workflow_dispatch", "push"].includes(claims.event_name)
        || !Number.isSafeInteger(claims.exp) || claims.exp <= now
        || !Number.isSafeInteger(claims.nbf) || claims.nbf > now + 30) throw new Error();
    const jwk = (await signingKeys()).find((item) => item.kid === header.kid && item.kty === "RSA");
    if (!jwk) throw new Error();
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
    if (await crypto.subtle.verify(algorithm.name, key, decode(signature),
      new TextEncoder().encode(headerPart + "." + claimsPart))) return;
  } catch {
    // Reject unavailable signing keys and invalid job identities.
  }
  throw new HttpError(401, "发布服务凭据无效");
}

const latest = (db) => db.prepare("SELECT * FROM android_releases WHERE status='published' AND version_code>? ORDER BY version_code DESC LIMIT 1").bind(initialVersion).first();
const pending = (db) => db.prepare("SELECT id,bytes,notes FROM android_releases WHERE status='queued' LIMIT 1").first();
const apkKey = (id) => "android-releases/" + id + ".apk";

function releaseInfo(row) {
  return row ? {
    id: row.id, packageName, versionCode: row.version_code, versionName: row.version_name,
    bytes: row.bytes, notes: row.notes, sha256: row.sha256, publishedAt: row.updated_at,
    downloadUrl: assetPath + "/" + row.id + "/apk",
    githubUrl: "https://github.com/" + repo + "/releases/tag/android-v" + row.version_code,
  } : null;
}

export async function studioAndroidRelease(request, env) {
  if (!env.BUCKET) throw new HttpError(503, "安装包存储未配置");
  if (request.method === "GET") {
    const status = await env.DB.prepare("SELECT status,error FROM android_releases ORDER BY created_at DESC LIMIT 1").first();
    return { status, release: releaseInfo(await latest(env.DB)) };
  }
  if (request.method !== "POST") throw new HttpError(405, "不支持的请求方法");
  const bytes = Number(request.headers.get("Content-Length"));
  if (!Number.isSafeInteger(bytes) || bytes < 4 || bytes > maxBytes) throw new HttpError(413, "APK 须小于或等于 64 MB");
  if (request.headers.get("Content-Type") !== mime || !request.body) throw new HttpError(415, "请选择 APK 安装包");
  let notes;
  try { notes = decodeURIComponent(request.headers.get("X-Release-Notes") || "").trim(); }
  catch { throw new HttpError(400, "更新说明格式无效"); }
  if (notes.length > 2000) throw new HttpError(400, "更新说明不能超过 2000 字");
  if (await pending(env.DB)) throw new HttpError(409, "已有安装包等待发布");
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const stored = await env.BUCKET.put(apkKey(id), request.body);
  try {
    if (stored.size !== bytes) throw new HttpError(400, "接收的安装包不完整");
    const result = await env.DB.prepare(
      "INSERT OR IGNORE INTO android_releases(id,bytes,notes,status,created_at,updated_at) VALUES(?,?,?,'queued',?,?)",
    ).bind(id, bytes, notes, now, now).run();
    if (!result.meta.changes) throw new HttpError(409, "已有安装包等待发布");
  } catch (error) {
    const saved = await env.DB.prepare("SELECT id FROM android_releases WHERE id=?").bind(id).first();
    if (!saved) await env.BUCKET.delete(apkKey(id));
    throw error;
  }
  return { id, status: "queued" };
}

async function downloadApk(env, row, head) {
  const key = apkKey(row.id);
  const object = head ? await env.BUCKET.head(key) : await env.BUCKET.get(key);
  if (!object || object.size !== row.bytes) throw new HttpError(404, "安装包暂时不可用");
  return new Response(head ? null : object.body, { headers: {
    ...SECURITY_HEADERS, "Content-Type": mime, "Content-Length": String(row.bytes),
    "Content-Disposition": 'attachment; filename="Xingyueji-Android.apk"',
    "Cache-Control": row.status === "published" ? "public, max-age=86400, immutable" : "private, no-store",
    "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
  } });
}

async function finishRelease(request, env, row) {
  const data = await readJson(request);
  const now = new Date().toISOString();
  if (data.status === "rejected") {
    const rejected = await env.DB.prepare("UPDATE android_releases SET status='rejected',error=?,updated_at=? WHERE id=? AND status='queued'")
      .bind(String(data.error || "APK 验证失败").slice(0, 400), now, row.id).run();
    if (rejected.meta.changes) await env.BUCKET.delete(apkKey(row.id));
    return json({ ok: true });
  }
  const code = data.versionCode;
  if (data.status !== "published" || data.packageName !== packageName || data.certSha256 !== signingCert
      || !Number.isSafeInteger(code) || code <= initialVersion || code > 2_100_000_000
      || typeof data.versionName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(data.versionName)
      || typeof data.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(data.sha256) || data.bytes !== row.bytes) {
    throw new HttpError(400, "发布结果无效");
  }
  const result = await env.DB.prepare(`
    UPDATE android_releases SET status='published',version_code=?,version_name=?,sha256=?,updated_at=?
    WHERE id=? AND status='queued'
      AND NOT EXISTS(SELECT 1 FROM android_releases WHERE status='published' AND version_code>=?)
  `).bind(code, data.versionName, data.sha256, now, row.id, code).run();
  if (!result.meta.changes) throw new HttpError(409, "版本号必须高于已发布版本");
  return json({ release: releaseInfo(await latest(env.DB)) });
}

export async function androidReleaseApi(request, env, url) {
  const { pathname } = url;
  const { method } = request;
  if (pathname === "/api/android/ui" && method === "GET") {
    const base = Number(url.searchParams.get("base"));
    const since = Number(url.searchParams.get("since") || 0);
    const available = uiUpdate && base === uiUpdate.base && since < uiUpdate.revision;
    if (url.searchParams.get("meta") === "1") {
      return json({ revision: available ? uiUpdate.revision : null });
    }
    return json({ update: available ? uiUpdate.envelope : null });
  }
  if (pathname === "/api/android/update" && method === "GET") {
    const client = url.searchParams.get("package");
    if (client && client !== packageName) return json({ release: null });
    const release = releaseInfo(await latest(env.DB));
    // The old offline app and the first reader builds send identical requests.
    if (release && !client) {
      const notice = "适用于 1.5.2 及以上版本。1.5.1 及更早版本请忽略此提示，首次需手动安装新版星月集。";
      release.notes = (notice + "\n\n" + release.notes).slice(0, 2000);
    }
    return json({ release });
  }
  const workerRequest = pathname === workerPath || pathname.startsWith(workerPath + "/");
  if (workerRequest) await requireReleaseWorker(request);
  if (pathname === workerPath && method === "GET") {
    return json({ packageName, pending: await pending(env.DB), latestCode: (await latest(env.DB))?.version_code || initialVersion });
  }
  if (pathname === workerPath && method === "POST") {
    return json(await studioAndroidRelease(request, env), 201);
  }
  const route = /^\/api\/android\/(releases|release-worker)\/([a-f0-9-]{36})\/(apk|result)$/.exec(pathname);
  if (route && env.BUCKET) {
    const [, , id, action] = route;
    const state = workerRequest ? "queued" : "published";
    const row = await env.DB.prepare("SELECT * FROM android_releases WHERE id=? AND status=?").bind(id, state).first();
    if (!row) throw new HttpError(404, "安装包不存在");
    if (action === "apk" && (method === "GET" || method === "HEAD")) return downloadApk(env, row, method === "HEAD");
    if (workerRequest && action === "result" && method === "POST") return finishRelease(request, env, row);
  }
  throw new HttpError(404, "App 更新接口不存在");
}
