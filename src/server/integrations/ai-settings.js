import { readJson } from "../http/request.js";
import { HttpError, json } from "../http/responses.js";
import { decodeBase64Url, encodeBase64Url, hmac } from "../shared/crypto.js";
import { consumeRateLimit } from "../shared/rate-limits.js";
import { testAiConnection } from "./ai.js";

// 服务地址由服务端固定，切换服务商时必须重新提供密钥。
const providers = [
  { id: "deepseek", name: "DeepSeek", base: "https://api.deepseek.com", model: "deepseek-v4-flash" },
  { id: "qwen", name: "通义千问（中国内地）", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "openai", name: "OpenAI", base: "https://api.openai.com/v1", model: "" },
];

function providerFor(id) {
  const provider = providers.find(item => item.id === id);
  if (!provider) throw new HttpError(400, "请选择支持的服务商");
  return provider;
}

async function current(env) {
  return await env.DB.prepare("SELECT * FROM assistant_config WHERE id = 1").first()
    || { revision: 0, enabled: 1, provider: "default", model: "", encrypted_key: "" };
}

function secret(env) {
  return env.AI_CONFIG_SECRET || env.SESSION_SECRET || "";
}

async function cipher(env, provider, iv) {
  if (!secret(env)) throw new HttpError(503, "请先在 Worker 中设置 AI_CONFIG_SECRET 密钥");
  const material = await hmac("xingyueji/assistant-credentials/v1", secret(env));
  const key = await crypto.subtle.importKey("raw", decodeBase64Url(material), "AES-GCM", false, ["encrypt", "decrypt"]);
  const additionalData = new TextEncoder().encode(providerFor(provider).base);
  return { key, algorithm: { name: "AES-GCM", iv, additionalData } };
}

async function seal(env, provider, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { key, algorithm } = await cipher(env, provider, iv);
  const sealed = await crypto.subtle.encrypt(algorithm, key, new TextEncoder().encode(value));
  return encodeBase64Url(iv) + "." + encodeBase64Url(new Uint8Array(sealed));
}

async function runtime(env, config) {
  if (config.provider === "default") return env;
  const provider = providerFor(config.provider);
  try {
    const [nonce, sealed] = config.encrypted_key.split(".");
    const { key, algorithm } = await cipher(env, provider.id, decodeBase64Url(nonce));
    const value = await crypto.subtle.decrypt(algorithm, key, decodeBase64Url(sealed));
    return { ...env, DEEPSEEK_API_BASE: provider.base, DEEPSEEK_MODEL: config.model,
      DEEPSEEK_API_KEY: new TextDecoder().decode(value) };
  } catch {
    throw new HttpError(503, "AI 密钥不可用，请联系站长重新配置");
  }
}

export async function aiRuntime(env) {
  const saved = await current(env);
  if (!saved.enabled) throw new HttpError(503, "AI 助手已暂停服务");
  return runtime(env, saved);
}

export async function aiStatus(env) {
  const saved = await current(env);
  const fallback = env.DEEPSEEK_API_KEY ? "deepseek-direct" : "worker-upstream";
  return { provider: saved.provider === "default" ? fallback : saved.provider,
    enabled: Boolean(saved.enabled), streaming: true };
}

function describe(env, row) {
  const fallback = { id: "default", name: "沿用云端配置",
    model: env.DEEPSEEK_API_KEY ? env.DEEPSEEK_MODEL || "deepseek-v4-flash" : "由云端服务指定",
    base: env.DEEPSEEK_API_KEY ? "云端直连" : "云端代理" };
  return json({ enabled: Boolean(row.enabled), provider: row.provider, model: row.model,
    revision: row.revision, hasKey: Boolean(row.encrypted_key), canStoreKey: Boolean(secret(env)),
    providers: [fallback, ...providers] }, 200, { "Cache-Control": "no-store" });
}

function conflict() {
  return new HttpError(409, "配置已在其他地方更改，请重新读取后再操作");
}

async function prepare(env, saved, input) {
  if (!input || typeof input.enabled !== "boolean" || !Number.isSafeInteger(input.revision)) {
    throw new HttpError(400, "配置参数不完整");
  }
  if (input.revision !== saved.revision) throw conflict();
  const next = { enabled: Number(input.enabled), provider: input.provider, model: "", encrypted_key: "" };
  if (next.provider === "default") return next;
  providerFor(next.provider);
  if (typeof input.model !== "string" || !/^[\w][\w./:-]{0,127}$/.test(input.model)) {
    throw new HttpError(400, "请填写有效的模型 ID");
  }
  next.model = input.model;
  if (!input.key && next.provider === saved.provider && saved.encrypted_key) {
    next.encrypted_key = saved.encrypted_key;
  } else {
    if (typeof input.key !== "string" || !/^[!-~]{8,1024}$/.test(input.key)) {
      throw new HttpError(400, "请填写当前服务商的 API 密钥");
    }
    next.encrypted_key = await seal(env, next.provider, input.key);
  }
  return next;
}

export async function adminAiSettings(request, env, action) {
  const testing = action === "test" && request.method === "POST";
  if (!action && request.method === "GET") return describe(env, await current(env));
  if (!testing && (action || request.method !== "PUT")) throw new HttpError(405, "不支持该操作");
  const saved = await current(env);
  const next = await prepare(env, saved, await readJson(request));
  if (testing) {
    await consumeRateLimit(env, "studio-ai-test", 10, 60);
    await testAiConnection(await runtime(env, next));
    return json({ ok: true });
  }
  const values = [next.enabled, next.provider, next.model, next.encrypted_key, new Date().toISOString()];
  const result = saved.revision
    ? await env.DB.prepare(`UPDATE assistant_config SET enabled=?, provider=?, model=?, encrypted_key=?,
        updated_at=?, revision=revision+1 WHERE id=1 AND revision=? RETURNING revision`)
        .bind(...values, saved.revision).first()
    : await env.DB.prepare(`INSERT INTO assistant_config
        (id,revision,enabled,provider,model,encrypted_key,updated_at)
        VALUES(1,1,?,?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING revision`).bind(...values).first();
  if (!result) throw conflict();
  return describe(env, { ...next, revision: result.revision });
}
