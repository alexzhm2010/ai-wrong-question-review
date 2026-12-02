/**
 * Supabase 访问内核：会话、PostgREST、RPC、Edge Functions。
 *
 * 静态版没有 Node 服务端，所有「后端」能力都落在这里：
 * - 会话：Supabase Auth 的 password / refresh_token 流程，存 localStorage
 * - 数据：PostgREST（rest/v1），由 RLS 保证用户只能读写自己的数据
 * - AI：Edge Function ai-proxy（服务端持有各家 AI 厂商密钥）
 * - 特权操作：Postgres RPC（注册用户、管理员增删用户、重置数据）
 */
import { SUPABASE_URL, SUPABASE_ANON_KEY, AI_EDGE, UPLOAD_EDGE, QUOTA_EDGE } from "./config";

const SESSION_KEY = "sb-static-session";

export interface SessionUser {
  id: string;
  email: string;
  name?: string;
  username?: string;
  role: string;
}

export interface StaticSession {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  token_type: string;
  user: SessionUser;
  /** 是否已从 User 表确认过真实角色；未确认时下次启动会补一次校正 */
  roleVerified?: boolean;
}

/** 带 HTTP 状态码的错误，供 fetch 桥接层转换成 Response */
export class ApiBridgeError extends Error {
  constructor(
    public status: number,
    message: string,
    public data?: unknown,
  ) {
    super(message);
    this.name = "ApiBridgeError";
  }
}

/* ---------------------------------- 会话 ---------------------------------- */

export function getSession(): StaticSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as StaticSession) : null;
  } catch {
    return null;
  }
}

export function setSession(session: StaticSession | null, options?: { silent?: boolean }): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* 隐私模式下 localStorage 可能不可写，降级为内存态由调用方处理 */
  }
  if (!options?.silent) {
    window.dispatchEvent(new CustomEvent("sb-session-change", { detail: session }));
  }
}

export function clearSession(): void {
  invalidateAppUser();
  setSession(null);
}

/** 从 JWT payload 解出 Supabase auth uid（仅用于日志，不用于鉴权） */
export function authUid(): string | null {
  const session = getSession();
  if (!session) return null;
  try {
    const payload = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(decodeURIComponent(escape(atob(payload)))).sub || null;
  } catch {
    return null;
  }
}

/**
 * refresh 请求硬超时（毫秒）。
 *
 * 华为 ArkWeb 上偶发 refresh_token 请求既不返回也不报错（fetch 永久 pending）。
 * 之前这里没有超时：ensureFreshToken 的单例锁被永久占用，SessionProvider 的
 * status 永远停在 loading，所有列表页卡在「正在加载中」；同时每个 API 请求
 * 都在 await accessToken()，整个 App 数据层全部卡死。加超时后失败按弱网处理，
 * 保留本地会话继续用旧 token 跑，页面能正常出内容。
 */
const REFRESH_TIMEOUT_MS = 8000;

async function refreshSession(session: StaticSession): Promise<string> {
  // AbortController：标准浏览器上能真正中断请求；ArkWeb 若忽略 abort，
  // 还有下面 ensureFreshToken 里的 Promise.race 硬超时兜底。
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
      signal: controller.signal,
    });
    if (!res.ok) {
      // Supabase 的 refresh token 是一次性轮换的。并发刷新时，后到的请求会拿到
      // 「已使用」的 400，但此时另一个请求早已把新 token 写进 localStorage。
      // 先看盘上是不是已经换过了，换过就直接用，绝不能把好会话清掉。
      const latest = getSession();
      if (latest && latest.refresh_token !== session.refresh_token) {
        return latest.access_token;
      }
      // 只有 refresh token 明确失效（4xx）才登出；5xx 是服务端临时故障，
      // 保留会话并继续用旧 token（JWT 刚过期 Supabase 仍有宽限），别退化成 anon key 导致 401。
      if (res.status === 400 || res.status === 401) {
        clearSession();
        return "";
      }
      return session.access_token;
    }
    const data = await res.json();
    setSession({
      ...session,
      access_token: data.access_token,
      refresh_token: data.refresh_token || session.refresh_token,
      expires_at: Date.now() + 1000 * (data.expires_in || 3600),
    });
    return data.access_token as string;
  } catch {
    // 弱网 / 请求中断 / 超时都不是会话失效：保留会话，继续用旧 token。
    // 空串会让 restRequest 退化成 anon key（必然 401），旧 token 反而能让页面正常加载。
    return session.access_token;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 单例刷新锁。
 *
 * 之前 session 层和每个 API 请求各自刷新：页面一打开，SessionProvider 与首屏几个
 * 请求几乎同时发现 token 过期，一起拿同一个 refresh_token 去换，Supabase 轮换后
 * 其余请求全部失败并触发 clearSession —— 表现就是「刷新一下/发个版，人就掉成
 * 未登录的 User」。现在同一时刻只允许一个刷新在飞，其余复用同一个 Promise。
 */
let refreshInFlight: Promise<string> | null = null;

/** 返回可用的 access token，过期前 60 秒自动刷新；并发调用共享同一次刷新 */
export async function ensureFreshToken(): Promise<string> {
  const session = getSession();
  if (!session) return "";
  if (Date.now() < session.expires_at - 60_000) return session.access_token;
  if (refreshInFlight) return refreshInFlight;

  const doRefresh = (async () => {
    // 等锁期间可能已经被别的调用刷新过，再确认一次
    const latest = getSession();
    if (latest && Date.now() < latest.expires_at - 60_000) return latest.access_token;
    return refreshSession(latest || session);
  })();

  // 硬超时兜底：ArkWeb 上 fetch 可能完全忽略 AbortSignal（请求既不返回也不 reject），
  // 单靠 refreshSession 里的 controller.abort 不够。这里再 race 一个定时器，
  // 无论底层 fetch 怎样，都保证 singleton 锁在有限时间内释放——否则 status 卡在
  // loading、所有 API 请求卡在 accessToken()，整站数据层全崩。
  // 硬超时返回旧 access_token（而非空串），让 restRequest 继续带有效会话请求，
  // 不退化成 anon key 触发 401。
  const fallbackToken = session.access_token;
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((resolve) => {
    hardTimer = setTimeout(() => resolve(fallbackToken), REFRESH_TIMEOUT_MS + 1500);
  });
  refreshInFlight = Promise.race([doRefresh, timeout]).finally(() => {
    if (hardTimer) clearTimeout(hardTimer);
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/** 返回可用的 access token（保留旧签名） */
export async function accessToken(): Promise<string> {
  return ensureFreshToken();
}

/* -------------------------------- 通用工具 -------------------------------- */

export function nowIso(): string {
  return new Date().toISOString();
}

/** 与 Prisma cuid 形态兼容的本地 ID（不依赖服务端） */
export function cuid(): string {
  return "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/* ------------------------------ PostgREST -------------------------------- */

/** layout.tsx 里的 inline script 会在 JS 分片下载之前就发出关键 GET，结果存这里 */
type Prefetched = { status: number; body: string } | null;
declare global {
  interface Window {
    __aqrPrefetch?: { entries: Record<string, Promise<Prefetched>> };
  }
}

async function restRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const full = `${SUPABASE_URL}/rest/v1/${path.replace(/^\//, "")}`;
  const method = (init.method || "GET").toUpperCase();

  // 命中预取：静态导出站点 hydration 要等几十个 JS 分片，提前取数可以把这段
  // 空窗期用来跑网络请求。只复用 GET、且只复用状态为 2xx 的结果；401/过期
  // 一律忽略，交给下面正常的 ensureFreshToken 刷新流程，绝不把错误当数据。
  if (method === "GET" && !init.body && typeof window !== "undefined") {
    const hit = window.__aqrPrefetch?.entries?.[full];
    if (hit) {
      const prefetched = await hit.catch(() => null);
      if (prefetched && prefetched.status >= 200 && prefetched.status < 300) {
        // 只消费一次，避免后续带不同 header 的同一路径拿到脏数据
        delete window.__aqrPrefetch!.entries[full];
        return new Response(prefetched.body, {
          status: prefetched.status,
          headers: { "Content-Type": "application/json" },
        });
      }
    }
  }

  const token = await accessToken();
  const headers = new Headers(init.headers);
  headers.set("apikey", SUPABASE_ANON_KEY);
  headers.set("Authorization", `Bearer ${token || SUPABASE_ANON_KEY}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (!headers.has("Prefer")) headers.set("Prefer", "return=representation");
  return fetch(full, { ...init, headers });
}

/** 调用 PostgREST，返回解析后的 JSON；非 2xx 抛 ApiBridgeError */
export async function restJson<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await restRequest(path, init);
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const message = (data && (data.message || data.hint)) || `REST ${res.status}`;
    throw new ApiBridgeError(res.status, message, data);
  }
  return data as T;
}

/**
 * 分页查询：同时返回数据与满足条件的总条数。
 *
 * PostgREST 在 `Prefer: count=exact` 下会把总数放在响应头
 * `Content-Range: 0-17/80`。列表页必须拿到这个总数才能分页，
 * 但又不能像旧版那样把全表（含 7MB 原图）拉回浏览器再数。
 * 若浏览器因 CORS 暴露头缺失读不到该头，回退一次轻量计数查询。
 */
export async function restJsonPage<T = any>(
  path: string,
  init: RequestInit = {},
): Promise<{ data: T; total: number }> {
  const headers = new Headers(init.headers);
  headers.set("Prefer", "count=exact");
  const res = await restRequest(path, { ...init, headers });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const message = (data && (data.message || data.hint)) || `REST ${res.status}`;
    throw new ApiBridgeError(res.status, message, data);
  }
  const range = res.headers.get("Content-Range") || "";
  const matched = range.match(/\/(\d+)\s*$/);
  if (matched) return { data: data as T, total: Number(matched[1]) };

  // 回退：去掉分页/排序，只取 id，用返回行数兜底（最多几百行，体积可忽略）
  const countPath = path
    .replace(/([?&])select=[^&]*/, "$1select=id")
    .replace(/([?&])limit=\d+&?/, "$1")
    .replace(/([?&])offset=\d+&?/, "$1")
    .replace(/([?&])order=[^&]*&?/, "$1")
    .replace(/[?&]$/, "");
  try {
    const ids = await restJson<any[]>(countPath, { headers: { Prefer: "count=exact" } });
    return { data: data as T, total: Array.isArray(ids) ? ids.length : 0 };
  } catch {
    return { data: data as T, total: Array.isArray(data) ? data.length : 0 };
  }
}

/** 调用数据库函数（SECURITY DEFINER，用于注册/管理员操作） */
export function rpc<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  return restJson<T>(`/rpc/${name}`, { method: "POST", body: JSON.stringify(args) });
}

/**
 * 登录标识（用户名或邮箱）→ 邮箱。
 *
 * Supabase Auth 只认邮箱，所以用户名登录先在库里换成邮箱再走密码流程。
 * 函数 login_email 是 SECURITY DEFINER，未登录也可调用；查不到返回 null。
 */
export async function resolveLoginEmail(identifier: string): Promise<string> {
  const value = identifier.trim();
  if (!value) return "";
  try {
    const email = await rpc<string | null>("login_email", { p_identifier: value });
    if (typeof email === "string" && email) return email;
  } catch {
    /* RPC 未部署时回退：按邮箱直登 */
  }
  return value.includes("@") ? value : "";
}

/* ----------------------------- Edge Functions ---------------------------- */

/** AI 统一代理：analyze / reanswer / geogebra_analyze / test / practice_generate */
export async function aiEdge(
  action: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const token = await accessToken();
  return fetch(AI_EDGE, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token || SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify({ action, payload }),
    signal,
  });
}

/**
 * 触发火山账户余额同步。服务端持有 IAM 只读密钥，前端只带用户 JWT。
 * force=true 跳过 10 分钟节流；调用方应静默处理失败（快照表仍可展示上一次结果）。
 */
export async function quotaSyncEdge(force = false): Promise<Response> {
  const token = await accessToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    return await fetch(QUOTA_EDGE, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token || SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({ force }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** OpenClaw 批量导入 */
export async function uploadEdge(payload: unknown): Promise<Response> {
  const token = await accessToken();
  const res = await fetch(UPLOAD_EDGE, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token || SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify(payload || {}),
  });
  return new Response(await res.text(), {
    status: res.status,
    headers: { "Content-Type": res.headers.get("Content-Type") || "application/json" },
  });
}

/* -------------------------------- 当前用户 ------------------------------- */

let cachedUser: Record<string, any> | null = null;
/** 并发调用共享同一次查询：首屏多个组件同时 await appUser() 时只发一个 REST */
let appUserInFlight: Promise<Record<string, any> | null> | null = null;

/**
 * 当前登录用户在 User 表里的记录。RLS 会自动按 auth.uid() 过滤，
 * 所以 `select=*&limit=1` 拿到的就是自己那一行。
 */
export async function appUser(force = false): Promise<Record<string, any> | null> {
  if (cachedUser && !force) return cachedUser;
  if (appUserInFlight) return appUserInFlight;

  appUserInFlight = (async () => {
    const session = getSession();
    if (!session) return null;
    // 管理员的 RLS 允许读到所有 User 行，单靠 limit=1 可能拿到别人的记录，
    // 进而把别人的错题本当成自己的。用 auth uid 精确定位；老数据缺
    // auth_user_id 时回退原逻辑，保证兼容。
    const uid = session.user?.id;
    let rows: any[] = [];
    if (uid) {
      rows = await restJson<any[]>(
        `/User?select=*&auth_user_id=eq.${encodeURIComponent(uid)}&limit=1`,
      ).catch(() => []);
    }
    if (!rows?.length) {
      rows = await restJson<any[]>("/User?select=*&limit=1").catch(() => []);
    }
    cachedUser = rows?.[0] || null;
    return cachedUser;
  })().finally(() => {
    appUserInFlight = null;
  });
  return appUserInFlight;
}

export function invalidateAppUser(): void {
  cachedUser = null;
  appUserInFlight = null;
}

/** 要求已登录，否则 401 */
export async function requireUser(): Promise<Record<string, any>> {
  const user = await appUser();
  if (!user) throw new ApiBridgeError(401, "Unauthorized");
  return user;
}

/** 要求管理员，否则 403 */
export async function requireAdmin(): Promise<Record<string, any>> {
  const user = await requireUser();
  if (user.role !== "admin") throw new ApiBridgeError(403, "Forbidden");
  return user;
}

/** PostgREST 的单行过滤路径，例如 byId("ErrorItem", "c123") */
export function byId(table: string, id: string): string {
  return `/${table}?id=eq.${encodeURIComponent(id)}`;
}
