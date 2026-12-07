/**
 * 火山引擎 Billing OpenAPI —— QueryBalanceAcct（查询账户余额）。
 *
 * 仅供服务端使用（Supabase Edge Function），**严禁把 AK/SK 传入浏览器或写入数据库**。
 * 环境变量约定：VOLC_ACCESS_KEY_ID / VOLC_SECRET_ACCESS_KEY（可选 VOLC_REGION，默认 cn-beijing）。
 *
 * 为什么需要它：火山方舟的推理 API Key（ark-...）只有调用 /api/v3 的权限，
 * 实测用它请求 QueryBalanceAcct 会返回 InvalidAuthorization；查账户余额必须用
 * 火山引擎 IAM 的 AccessKey ID / SecretAccessKey 做 HMAC-SHA256 签名。
 *
 * 该模块目前是「接入就绪」状态：签名与解析均已实现并有单测覆盖，
 * 待配置好 IAM 只读密钥后，由 Edge Function 定时/按需调用并把结果写入 quota_snapshot，
 * 前端 /api/ai-quota 就会自动优先展示服务端同步的真实余额（source = "volc-api"）。
 *
 * 参考：https://www.volcengine.com/docs/BillingCenter/QueryBalanceAcct-Queryuseraccountbalanceinformation
 */

const SERVICE = "billing";
const VERSION = "2022-01-01";
const ACTION = "QueryBalanceAcct";
const DEFAULT_HOST = "billing.volcengineapi.com";
const DEFAULT_REGION = "cn-beijing";

export interface VolcCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  endpoint?: string;
}

export interface VolcBalance {
  currency: string;
  availableAmount: number;
  cashAmount: number;
  creditLimit: number;
  arrearsAmount: number;
  frozenAmount: number;
}

export interface SignedBalanceRequest {
  url: string;
  /** 只需这两个头；Host 由 URL 决定，签名时按 canonical headers 计算即可 */
  headers: { "X-Date": string; Authorization: string };
  host: string;
}

const encoder = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(data));
  return hex(new Uint8Array(digest));
}

async function hmac(key: Uint8Array | string, message: string): Promise<Uint8Array> {
  const raw = typeof key === "string" ? encoder.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    raw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
  return new Uint8Array(signature);
}

/** 生成火山引擎 OpenAPI V4 签名请求（不发起网络调用，便于单测）。 */
export async function buildBalanceRequest(
  creds: VolcCredentials,
  now: Date = new Date(),
): Promise<SignedBalanceRequest> {
  const region = creds.region || DEFAULT_REGION;
  const host = creds.endpoint || DEFAULT_HOST;
  const xDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  const shortDate = xDate.slice(0, 8);
  const query = `Action=${ACTION}&Version=${VERSION}`;

  const canonicalRequest = [
    "GET",
    "/",
    query,
    `host:${host}\n`,
    "host",
    await sha256Hex(""),
  ].join("\n");

  const credentialScope = `${shortDate}/${region}/${SERVICE}/request`;
  const stringToSign = [
    "HMAC-SHA256",
    xDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmac(creds.secretAccessKey, shortDate);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, SERVICE);
  const kSigning = await hmac(kService, "request");
  const signature = hex(await hmac(kSigning, stringToSign));

  return {
    url: `https://${host}/?${query}`,
    host,
    headers: {
      "X-Date": xDate,
      Authorization: `HMAC-SHA256 Credential=${creds.accessKeyId}/${credentialScope}, SignedHeaders=host, Signature=${signature}`,
    },
  };
}

/** 解析 QueryBalanceAcct 的 Result；缺少 AvailableBalance 视为无效响应。 */
export function parseBalanceResponse(payload: unknown): VolcBalance | null {
  const body = payload as Record<string, any> | null;
  const result = body?.Result ?? body?.result;
  if (!result || typeof result !== "object") return null;
  const raw = result.AvailableBalance ?? result.availableBalance;
  if (raw === undefined || raw === null) return null;
  const num = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    currency: String(result.Currency || result.currency || "CNY"),
    availableAmount: num(raw),
    cashAmount: num(result.CashBalance ?? result.cashBalance ?? 0),
    creditLimit: num(result.CreditLimit ?? result.creditLimit ?? 0),
    arrearsAmount: num(result.ArrearsBalance ?? result.arrearsBalance ?? 0),
    frozenAmount: num(result.FreezeAmount ?? result.freezeAmount ?? 0),
  };
}

/** 查询真实账户余额；未配置凭证返回 null（不做任何网络请求）。 */
export async function queryVolcBalance(
  creds: Partial<VolcCredentials> | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<VolcBalance | null> {
  if (!creds?.accessKeyId || !creds?.secretAccessKey) return null;
  const signed = await buildBalanceRequest(creds as VolcCredentials);
  const response = await fetchImpl(signed.url, { method: "GET", headers: signed.headers });
  if (!response.ok) throw new Error(`VOLC_BILLING_HTTP_${response.status}`);
  const balance = parseBalanceResponse(await response.json());
  if (!balance) throw new Error("VOLC_BILLING_EMPTY_RESULT");
  return balance;
}

/* -------------------------------------------------------------------------- */
/*                                                                            */
/*  免费推理额度：方舟 GetModelActivation（WithFreeUsage=true）                */
/*  文档：https://console.volcengine.com/ark/region:cn-beijing/docs/get-model-activation-api
/*  与费用中心 QueryBalanceAcct 不同，这是方舟 ark 服务、POST + JSON body，      */
/*  签名需把 body 计入 payload hash，并把 content-type 加入 signed headers。    */
/*                                                                            */
/* -------------------------------------------------------------------------- */

const ARK_SERVICE = "ark";
const ARK_VERSION = "2024-01-01";
const ARK_ACTION = "GetModelActivation";
const ARK_HOST = "ark.cn-beijing.volcengineapi.com";

export interface FreeUsage {
  /** 免费推理额度总量（token） */
  total: number;
  /** 已消耗（token） */
  consumed: number;
  /** 剩余（token），= total - consumed，下限 0 */
  remaining: number;
  /** 数据最近同步时间（RFC3339），可能为空 */
  syncTime: string | null;
  /** 额度来源类型：FreeInference / DataPermission / InitialInference */
  type: string;
}

export interface SignedArkRequest {
  url: string;
  headers: { "X-Date": string; "Content-Type": string; Authorization: string };
  body: string;
}

/**
 * 生成方舟 GetModelActivation 的 V4 签名 POST 请求（不发起网络调用，便于单测）。
 * 查询参数放 URL（Action/Version），业务参数放 JSON body。
 */
export async function buildFreeUsageRequest(
  creds: VolcCredentials,
  foundationModelName: string,
  now: Date = new Date(),
): Promise<SignedArkRequest> {
  const region = creds.region || DEFAULT_REGION;
  const host = ARK_HOST;
  const xDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  const shortDate = xDate.slice(0, 8);
  const query = `Action=${ARK_ACTION}&Version=${ARK_VERSION}`;
  const body = JSON.stringify({ FoundationModelName: foundationModelName, WithFreeUsage: true });

  const canonicalRequest = [
    "POST",
    "/",
    query,
    `content-type:application/json\nhost:${host}\n`,
    "content-type;host",
    await sha256Hex(body),
  ].join("\n");

  const credentialScope = `${shortDate}/${region}/${ARK_SERVICE}/request`;
  const stringToSign = [
    "HMAC-SHA256",
    xDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmac(creds.secretAccessKey, shortDate);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, ARK_SERVICE);
  const kSigning = await hmac(kService, "request");
  const signature = hex(await hmac(kSigning, stringToSign));

  return {
    url: `https://${host}/?${query}`,
    body,
    headers: {
      "X-Date": xDate,
      "Content-Type": "application/json",
      Authorization: `HMAC-SHA256 Credential=${creds.accessKeyId}/${credentialScope}, SignedHeaders=content-type;host, Signature=${signature}`,
    },
  };
}

/**
 * 解析 GetModelActivation 返回的免费推理额度。
 * 优先取 FreeResourcePackItems 中 Type=FreeInference 的项（平台赠送的 50 万 token），
 * 其次取 InitialInferenceFreeUsage（首次开通额度）。多个资源包时累加。
 */
export function parseFreeUsageResponse(payload: unknown): FreeUsage | null {
  const body = payload as Record<string, any> | null;
  const item = body?.Result?.Item ?? body?.Result?.item ?? body?.result?.Item;
  if (!item || typeof item !== "object") return null;

  const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  let total = 0;
  let consumed = 0;
  let syncTime: string | null = null;
  let type = "FreeInference";

  const packs = Array.isArray(item.FreeResourcePackItems) ? item.FreeResourcePackItems : [];
  for (const p of packs) {
    // DataPermission（数据权限）不是推理 token，跳过
    if (p?.Type && p.Type !== "FreeInference") continue;
    total += num(p.Total);
    consumed += num(p.Consumed);
    if (!syncTime && p.SyncTime) syncTime = String(p.SyncTime);
    if (p?.Type) type = String(p.Type);
  }

  // 没有 FreeResourcePackItems 时，回落到 InitialInferenceFreeUsage
  if (total === 0) {
    const init = item.InitialInferenceFreeUsage ?? item.initialInferenceFreeUsage;
    if (init && typeof init === "object") {
      total = num(init.Total);
      consumed = num(init.Consumed);
      type = "InitialInferenceFreeUsage";
    }
  }

  if (total === 0) return null;
  return {
    total,
    consumed,
    remaining: Math.max(0, total - consumed),
    syncTime,
    type,
  };
}

/** 查询当前模型免费推理额度；未配置凭证返回 null（不做任何网络请求）。 */
export async function queryFreeUsage(
  creds: Partial<VolcCredentials> | undefined,
  foundationModelName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FreeUsage | null> {
  if (!creds?.accessKeyId || !creds?.secretAccessKey) return null;
  const signed = await buildFreeUsageRequest(creds as VolcCredentials, foundationModelName);
  const response = await fetchImpl(signed.url, {
    method: "POST",
    headers: signed.headers,
    body: signed.body,
  });
  if (!response.ok) throw new Error(`VOLC_FREE_USAGE_HTTP_${response.status}`);
  const usage = parseFreeUsageResponse(await response.json());
  if (!usage) throw new Error("VOLC_FREE_USAGE_EMPTY_RESULT");
  return usage;
}
