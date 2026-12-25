import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { localWorker } from "../support/local-worker.mjs";

const base = "https://localhost";
const issuer = "https://token.actions.githubusercontent.com";
const audience = "https://xingyueji.com.cn/api/android/release-worker";
const repo = "xingyueji8/individual-website";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const outboundService = (request) => {
  assert.equal(request.url, issuer + "/.well-known/jwks");
  return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "local-release" }] });
};

function identity(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (object) => Buffer.from(JSON.stringify(object)).toString("base64url");
  const claims = { iss: issuer, aud: audience, repository: repo, repository_id: "1178661572",
    workflow_ref: repo + "/.github/workflows/android-release.yml@refs/heads/main", ref: "refs/heads/main",
    event_name: "workflow_dispatch", nbf: now, exp: now + 300, ...overrides };
  const message = encode({ alg: "RS256", kid: "local-release" }) + "." + encode(claims);
  return "Bearer " + message + "." + sign("sha256", Buffer.from(message), privateKey).toString("base64url");
}

const mf = localWorker({ outboundService, bindings: {
  ADMIN_PASSWORD: "release-test-pass", SESSION_SECRET: "release-test-secret-at-least-32-characters",
} });
const workerPath = "/api/android/release-worker";
const studioPath = "/api/admin/android-release";
const dispatch = (path, init) => mf.dispatchFetch(base + path, init);
const post = (body, headers = {}) => ({ method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const packageName = "cn.com.xingyueji.reader";
const update = async (query = "") => (await (await dispatch("/api/android/update" + query)).json()).release;

try {
  assert.equal(await update(), null);
  assert.equal((await dispatch(studioPath)).status, 401);
  assert.deepEqual(await (await dispatch("/api/android/ui?base=1&since=0")).json(), { update: null });
  const login = await dispatch("/api/admin/login", post({ password: "release-test-pass" }));
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().find((line) => line.startsWith("xyj_admin=")).split(";")[0];
  const body = Buffer.from("isolated test bytes for the release publisher");
  const upload = { method: "POST", body, headers: {
    Cookie: cookie, "Content-Type": "application/vnd.android.package-archive",
    "X-Release-Notes": encodeURIComponent("本地发布测试"), "Content-Length": body.byteLength.toString(),
  } };
  assert.equal((await dispatch(workerPath, upload)).status, 401);
  const queued = await dispatch(studioPath, upload);
  assert.equal(queued.status, 200, queued.ok ? "" : await queued.text());
  const { id } = await queued.json();
  assert.equal((await dispatch(studioPath, upload)).status, 409);
  assert.equal(await update(), null);
  assert.equal((await dispatch("/api/android/releases/" + id + "/apk")).status, 404);
  assert.equal((await dispatch(workerPath)).status, 401);
  assert.equal((await dispatch(workerPath, { headers: { Authorization: identity({ repository_id: "42" }) } })).status, 401);
  const headers = { Authorization: identity() };
  const jobs = await dispatch(workerPath, { headers });
  assert.equal(jobs.status, 200);
  const job = await jobs.json();
  assert.equal(job.pending.id, id);
  assert.equal(job.packageName, packageName);
  assert.equal(job.latestCode, 9);
  const staged = await dispatch(workerPath + "/" + id + "/apk", { headers });
  assert.deepEqual(Buffer.from(await staged.arrayBuffer()), body);
  const result = { status: "published", packageName, versionName: "1.5.3", versionCode: 10,
    certSha256: "960032de5e64bd63197ef49af76d617b5e6b1e7f8cfb190f962c9e81608f70f5", bytes: body.byteLength,
    sha256: createHash("sha256").update(body).digest("hex") };
  for (const invalid of [{ versionCode: 9 }, { packageName: "cn.com.xingyueji.offline" }, { certSha256: "0".repeat(64) }]) {
    assert.equal((await dispatch(workerPath + "/" + id + "/result", post({ ...result, ...invalid }, headers))).status, 400);
  }
  assert.equal((await dispatch(workerPath + "/" + id + "/result", post(result, headers))).status, 200);
  const latest = await update();
  assert.equal(latest.versionCode, 10);
  assert.equal(latest.packageName, packageName);
  assert.match(latest.notes, /1\.5\.1.*手动安装[\s\S]*本地发布测试/);
  assert.equal((await update("?package=" + packageName)).notes, "本地发布测试");
  assert.equal(await update("?package=cn.com.xingyueji.offline"), null);
  assert.equal(latest.githubUrl, "https://github.com/" + repo + "/releases/tag/android-v10");
  assert.deepEqual(Buffer.from(await (await dispatch(latest.downloadUrl)).arrayBuffer()), body);
  const fromGit = await dispatch(workerPath, { ...upload, headers: { ...upload.headers, ...headers, Cookie: "" } });
  assert.equal(fromGit.status, 201);
  const next = workerPath + "/" + (await fromGit.json()).id + "/result";
  assert.equal((await dispatch(next, post(result, headers))).status, 409);
  assert.equal((await dispatch(next, post({ status: "rejected" }, headers))).status, 200);
  assert.deepEqual(await update(), latest);
  console.log("Android update queue, signed release identity, public manifest and immutable download verified");
} finally {
  await mf.dispose();
}
