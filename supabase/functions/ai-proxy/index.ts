/**
 * Supabase Edge Function：静态版 AI 代理。
 * AI 服务的 API Key 只存在 EF secrets，浏览器永远拿不到。
 * 提示词、输出清洗与错因判定由本函数的 lib/ 模块独立实现。
 */
import { generateAnalyzePrompt, generateSimilarQuestionPrompt, generateGeogebraPrompt, generateReanswerPrompt, generateVerifyPrompt, generateKnowledgeDetailPrompt } from "./lib/prompts.ts";
import {
  sanitizeBodyText, extractTagSafe, parseMistakeFieldsFromResponse,
  withoutMistakeAnalysis, shouldStopGeneration,
} from "./lib/response-guard.ts";
import { deriveAnswerFromAnalysis, findConclusionExpr, answersEquivalent, intervals } from "./lib/answer-consistency.ts";
import { resolveSubject } from "./lib/subject-resolve.ts";
import {
    FIRST_TOKEN_TIMEOUT_MS, ANALYZE_HARD_DEADLINE_MS,
    PRIMARY_DEEP_BUDGET_MS, FALLBACK_FAST_BUDGET_MS,
    canDegradeToFast, primaryBudgetMs, remainingBudget,
} from "./analyze-timeout.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const API_KEY = Deno.env.get("OPENAI_API_KEY") || "";
// 主模型：火山引擎方舟（豆包），OpenAI 兼容端点。可用 OPENAI_* 秘密覆盖。
const BASE_URL = Deno.env.get("OPENAI_BASE_URL") || "https://ark.cn-beijing.volces.com/api/v3";
const MODEL = Deno.env.get("OPENAI_MODEL") || "doubao-seed-2-1-lite-260915";

/**
 * 重新解题里「深度思考」的时间预算（毫秒）。
 * Edge Function 单次请求墙钟上限 150s，超时会被平台直接杀掉（546 WORKER_RESOURCE_LIMIT），
 * 前端只能看到一句「重新解题失败」。留 95s 给 deep，剩余 ~50s 给快速模式兜底。
 */
const REANSWER_DEEP_BUDGET_MS = 95_000;

function extractTag(text: string, tag: string) { return extractTagSafe(text, tag, tag === "analysis"); }

/** data URL 或裸 base64 → 可直接喂给 chat() 的 { imageBase64, mimeType } */
function parseImagePayload(raw: unknown): { imageBase64?: string; mimeType?: string } {
  const value = String(raw || "");
  if (!value) return {};
  const m = value.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (m) return { imageBase64: m[2].trim(), mimeType: m[1] || "image/jpeg" };
  return { imageBase64: value.trim(), mimeType: "image/jpeg" };
}

/** 把模型输出解析为结构化题目：缺少关键标签时直接判为无效 */
function parseResponse(text: string, fallbackQuestionText?: string) {
  // 文字解题时调用方已经持有题干，模型漏写 <question_text> 不该整单失败
  const rawQuestion = extractTag(text, "question_text") || (fallbackQuestionText || "").trim();
  const rawAnalysis = extractTag(text, "analysis");
  // <answer_text> 是首选来源；只有当模型整段漏掉这个标签时才回退到正文里的 <final_answer>
  // （关闭思考的「快速」模式更容易漏标签）。绝不反向：标签存在时绝不会被正文结论覆盖。
  const finalTag = rawAnalysis.match(/<final_answer>\s*([\s\S]*?)\s*<\/final_answer>/i);
  const finalAnswer = finalTag ? finalTag[1].trim() : "";
  const tagAnswer = extractTag(text, "answer_text");
  const rawAnswer = tagAnswer || finalAnswer;
  if (!rawQuestion || !rawAnswer || !rawAnalysis) {
    throw new Error("Invalid AI response: Missing critical XML tags");
  }
  if (!tagAnswer) {
    console.log("[ai-proxy] <answer_text> missing, fallback to <final_answer>");
  }
  // 单一真相源 = 模型提交的答案（<final_answer> 或 answer_text），全篇只此一份。
  // 解析正文里的「结论区间」仅用于冲突检测，绝不反向覆盖已提交答案：
  // 覆盖会在两种情况下翻车——提交答案对但解析末尾改口成错（本次事故），或反之（旧问题）。
  // 故 deriveAnswerFromAnalysis 永不自动覆盖，冲突只上报告警交人工裁决。
  // <final_answer> 标签由 sanitizeBodyText 的 stripLeakedTags 剥离。
  const derived = deriveAnswerFromAnalysis(rawAnalysis, rawAnswer, finalAnswer);
  const questionText = sanitizeBodyText(rawQuestion);
  const answerText = sanitizeBodyText(derived.answerText);
  const analysis = sanitizeBodyText(rawAnalysis);
  const mistake = parseMistakeFieldsFromResponse(text, (t) => extractTag(text, t), answerText);
  const subjectRaw = extractTag(text, "subject");
  const pointsRaw = extractTag(text, "knowledge_points");
  const requiresImageRaw = extractTag(text, "requires_image");
  const knowledgePoints = pointsRaw
    ? pointsRaw.split(/[,，\n]/).map(k => k.trim()).filter(Boolean).slice(0, 5)
    : [];
  // 必备知识点精讲：独立栏目，正文同样过一遍清洗，剥掉可能泄漏的标签/自我纠错
  const detailRaw = extractTag(text, "knowledge_detail");
  const knowledgeDetail = detailRaw ? sanitizeBodyText(detailRaw) : "";
  // 学科：模型自报值只作弱提示，用题干+解析+知识点全文证据校正（避免「其他」误归档）
  const subjectInfo = resolveSubject(subjectRaw || "", questionText, analysis, knowledgePoints);
  if (subjectInfo.changed) {
    console.log(
      `[ai-proxy] subject corrected: tag="${subjectInfo.tag}" -> "${subjectInfo.subject}"`,
      JSON.stringify(subjectInfo.scores),
    );
  }
  return withoutMistakeAnalysis({
    questionText, answerText, analysis,
    wrongAnswerText: mistake.wrongAnswerText,
    mistakeAnalysis: mistake.mistakeAnalysis,
    mistakeStatus: mistake.mistakeStatus,
    subject: subjectInfo.subject,
    knowledgePoints,
    knowledgeDetail,
    requiresImage: requiresImageRaw?.toLowerCase().trim() === "true",
    answerSource: derived.source,
    answerConflict: derived.conflict,
    originalAnswerText: derived.originalAnswerText || '',
  }, true);
}

async function verifyUser(req: Request): Promise<{ token: string; uid: string } | null> {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token || token === ANON_KEY) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const u = await res.json();
  return { token, uid: u.id };
}

/** 从数据库读系统知识点标签，注入提示词（保持与全栈版一致的标签推荐能力） */
async function prefetchedTags(token: string) {
  const out: Record<string, string[]> = {
    math: [], physics: [], chemistry: [], biology: [], english: [],
  };
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/KnowledgeTag?select=name,subject&isSystem=eq.true&limit=3000`,
      { headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return out;
    const rows: { name: string; subject: string }[] = await res.json();
    for (const r of rows) {
      const key = String(r.subject || "").toLowerCase();
      if (key in out && out[key].length < 400) out[key].push(r.name);
    }
  } catch { /* 标签获取失败不阻断解析 */ }
  return out;
}

/**
 * 解析思考模式：deep（默认，开思考）/ fast（关闭思考）。
 * 存于 AppSetting.app_config_public.reasoningMode，设置页可改，无需重新部署。
 * 匿名 key 即可读取（RLS 只放行 app_config_public），60 秒缓存避免每次请求多打一次库。
 */
let reasoningModeCache: { mode: "deep" | "fast"; at: number } | null = null;

async function readReasoningMode(): Promise<"deep" | "fast"> {
  if (reasoningModeCache && Date.now() - reasoningModeCache.at < 60_000) {
    return reasoningModeCache.mode;
  }
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/AppSetting?key=eq.app_config_public&select=value`,
      { headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` } },
    );
    const rows = await res.json();
    const cfg = JSON.parse(rows?.[0]?.value || "{}");
    const mode = cfg?.reasoningMode === "fast" ? "fast" : "deep";
    reasoningModeCache = { mode, at: Date.now() };
    return mode;
  } catch {
    return "deep";
  }
}

/** 服务端防欠费：quota_snapshot 最新快照标记不可用则直接阻断 */
async function quotaBlocked(token: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/quota_snapshot?select=*&order=captured_at.desc&limit=1`,
      { headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return false;
    const rows = await res.json();
    const r = rows?.[0];
    return !!r && r.free_quota_expired === true && r.stop_when_free_expired !== false;
  } catch { return false; }
}

type ChatCreds = { apiKey: string; baseUrl: string; model: string };

type ChatOptions = {
  systemPrompt: string;
  imageBase64?: string;
  mimeType?: string;
  userText?: string;
  stream: boolean;
  maxTokens?: number;
  enableThinking?: boolean;
  thinkingBudget?: number;
  /** 豆包思考强度：deep=默认开思考，fast=关闭思考（设置页可配） */
  reasoningMode?: "deep" | "fast";
  onDelta?: (s: string) => void;
  signal?: AbortSignal;
  /**
   * 整体超时（毫秒）：从发起调用到流正常结束的总预算。到点仍未结束则 abort，
   * 抛 <message>STREAM_TIMEOUT</message> 结构化错误，杜绝无限等待撞平台 150s。
   */
  overallTimeoutMs?: number;
  /**
   * 首字节超时（毫秒）：连一个有效 delta 都没吐就 abort，
   * 抛 FIRST_TOKEN_TIMEOUT。用于识别「连上却不吐数据」的挂死上游。
   */
  firstTokenTimeoutMs?: number;
  /** 指定调用哪个 provider；省略则用主模型（OPENAI_*） */
  creds?: ChatCreds;
};

/** 把结构化超时错误码包装成带明确 message 的 Error，便于上层判定降级/兜底 */
function timeoutError(code: "FIRST_TOKEN_TIMEOUT" | "STREAM_TIMEOUT"): Error {
    return new Error(code);
}

async function chat(opts: ChatOptions): Promise<string> {
  const creds = opts.creds ?? { apiKey: API_KEY, baseUrl: BASE_URL, model: MODEL };
  if (!creds.apiKey) throw new Error("AI_NOT_CONFIGURED");
  const messages: any[] = [{ role: "system", content: opts.systemPrompt }];
  if (opts.imageBase64) {
    messages.push({
      role: "user",
      content: [{ type: "image_url", image_url: { url: `data:${opts.mimeType || "image/jpeg"};base64,${opts.imageBase64}` } }],
    });
  } else {
    messages.push({ role: "user", content: opts.userText || "" });
  }
  const body: any = {
    model: creds.model,
    messages,
    max_tokens: opts.maxTokens ?? 8192,
    stream: opts.stream,
  };
  // enable_thinking 仅 Qwen/DashScope 支持；其它模型（如 Gemini）忽略该参数。
  if (creds.baseUrl.includes("dashscope") || creds.model.toLowerCase().includes("qwen3")) {
    body.enable_thinking = opts.enableThinking ?? false;
    if (body.enable_thinking) body.thinking_budget = opts.thinkingBudget ?? 4096;
  }
  // 豆包（方舟）：默认自带深度思考（reasoning_effort=high），显式关闭需要 thinking.type
  const isDoubao = /doubao|seed/i.test(creds.model) || creds.baseUrl.includes("ark.cn-beijing");
  if (isDoubao && opts.reasoningMode === "fast") {
    body.thinking = { type: "disabled" };
  }
  if (opts.stream) body.stream_options = { include_usage: true };

  // —— 超时护栏：组合「外部取消 + 首字节超时 + 整体超时」到一个 signal ——
  // 任何一路触发都 abort fetch/reader，把「无限挂起」变成可控的结构化错误。
  // 这是 11-21 必现 150s 崩溃的核心修复：过去这里没护栏，上游一挂就等平台杀。
  const guard = new AbortController();
  let guardReason: "FIRST_TOKEN_TIMEOUT" | "STREAM_TIMEOUT" | "EXTERNAL" | "" = "";
  const abortWith = (reason: typeof guardReason) => {
    if (guard.signal.aborted) return;
    guardReason = reason;
    guard.abort();
  };
  const onExternal = () => abortWith("EXTERNAL");
  if (opts.signal) {
    if (opts.signal.aborted) onExternal();
    else opts.signal.addEventListener("abort", onExternal, { once: true });
  }
  let firstTokenTimer: ReturnType<typeof setTimeout> | undefined;
  let overallTimer: ReturnType<typeof setTimeout> | undefined;
  let sawFirstToken = false;
  if (opts.stream && opts.firstTokenTimeoutMs) {
    firstTokenTimer = setTimeout(() => {
      if (!sawFirstToken) abortWith("FIRST_TOKEN_TIMEOUT");
    }, opts.firstTokenTimeoutMs);
  }
  if (opts.overallTimeoutMs) {
    overallTimer = setTimeout(() => abortWith("STREAM_TIMEOUT"), opts.overallTimeoutMs);
  }

  const clearTimers = () => {
    if (firstTokenTimer) clearTimeout(firstTokenTimer);
    if (overallTimer) clearTimeout(overallTimer);
    opts.signal?.removeEventListener("abort", onExternal);
  };

  try {
    const res = await fetch(`${creds.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${creds.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: guard.signal,
    });
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`AI_HTTP_${res.status}: ${t.slice(0, 300)}`);
    }
    if (!opts.stream) {
      const j = await res.json();
      return j.choices?.[0]?.message?.content || "";
    }
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "", full = "";
    const stopper = new AbortController(); // 仅用于 shouldStopGeneration 提前收束
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const j = JSON.parse(payload);
          const delta = j.choices?.[0]?.delta?.content || "";
          if (delta) {
            if (!sawFirstToken) {
              sawFirstToken = true;
              if (firstTokenTimer) clearTimeout(firstTokenTimer); // 首字节到达，取消首字节计时
            }
            full += delta;
            opts.onDelta?.(delta);
            if (shouldStopGeneration(full)) { stopper.abort(); await reader.cancel(); break; }
          }
        } catch { /* 忽略非 JSON 心跳 */ }
      }
      if (stopper.signal.aborted || guard.signal.aborted) break;
    }
    return full;
  } catch (e) {
    // guard 因超时触发 → 转成明确错误码；外部取消则原样抛（保留 abort 语义）
    if (guardReason === "FIRST_TOKEN_TIMEOUT" || guardReason === "STREAM_TIMEOUT") {
      throw timeoutError(guardReason);
    }
    throw e;
  } finally {
    clearTimers();
  }
}

/**
 * 从模型原始输出抽取「参考答案」的两个候选：
 *  - tagAnswer：模型标签 <answer_text> / <analysis> 末尾 <final_answer> 里写的值
 *    （历史事故正是它常与正文不一致、且被旧代码「冒昧」直接当作答案）
 *  - bodyConclusion：解析正文推理得出的结论（findConclusionExpr 从全文确定性提取，
 *    刻意排除 <final_answer> 标签，只认推理正文）
 */
function extractAnswerCandidates(primaryText: string): { tagAnswer: string; bodyConclusion: string } {
  const rawAnalysis = extractTag(primaryText, "analysis") || "";
  const tagAnswerRaw = extractTag(primaryText, "answer_text") || "";
  const finalMatch = rawAnalysis.match(/<final_answer>\s*([\s\S]*?)\s*<\/final_answer>/i);
  const tagAnswer = sanitizeBodyText(((finalMatch && finalMatch[1]) || tagAnswerRaw || "").trim());
  const bodyConclusion = findConclusionExpr(rawAnalysis);
  return { tagAnswer, bodyConclusion };
}

/**
 * 反向代入验算：给定原题与两个候选答案，让模型只做「代入检验」不做解题，
 * 通过边界点/内部点/外部反例点逐一代入原条件，判断哪个候选正确。
 * 输入不含任何「哪个更可信」的引导，避免模型迁就标签。返回验算后的正确值（空串=无结论）。
 */
async function verifyAnswerViaSubstitution(
  questionText: string,
  bodyConclusion: string,
  tagAnswer: string,
  language: string,
  reasoningMode: "deep" | "fast" = "deep",
): Promise<string> {
  const prompt = generateVerifyPrompt(questionText, bodyConclusion, tagAnswer, language);
  const text = await chat({
    systemPrompt: prompt,
    userText: "请完成反向代入验算，并只输出 <verified> 与 <reason> 两个标签。",
    stream: false,
    enableThinking: false,
    reasoningMode,
    // 二次验算只是「取数可信度」增强，绝不能拖垮整条流：20s 没结果就由上层 fallback。
    overallTimeoutMs: 20_000,
  });
  const m = text.match(/<verified>\s*([\s\S]*?)\s*<\/verified>/i);
  if (!m) return "";
  let verified = m[1].trim();
  // 模型常把「候选 A / 候选 B：」前缀写进 <verified>，必须剥离，否则会泄漏进参考答案。
  verified = verified.replace(/^候选\s*[AB]\s*[:：]\s*/i, "").trim();
  // 归一到两个候选原文之一：若与某个候选等价，返回该候选的规范文本，杜绝脏格式。
  // 顺序：优先正文推理结论，再回退标签值。
  const candidates = [bodyConclusion, tagAnswer].filter(Boolean);
  for (const c of candidates) {
    if (answersEquivalent(verified, c)) return sanitizeBodyText(c);
  }
  // 次生兜底：verified 可能只含区间片段，按「最后一个区间等价」匹配候选。
  const vi = intervals(verified);
  if (vi.length) {
    for (const c of candidates) {
      const ci = intervals(c);
      if (ci.length && ci[ci.length - 1] === vi[vi.length - 1]) return sanitizeBodyText(c);
    }
  }
  // 验算结果无法归一到任一候选（模型自创第三值）→ 返回空，
  // 由上层回退到「正文推理结论」，绝不把来源不明的值写进参考答案。
  return "";
}

/**
 * 决定「参考答案」最终填入的值（取数可信度核心逻辑）。
 * 决策顺序：
 *  1. 标签答案与正文推理结论一致 → 直接采用（无需额外验算）；
 *  2. 不一致 → 发起独立「反向代入验算」，由验算结果定夺；
 *  3. 验算无结论/失败 → 优先信任「正文推理结论」而非标签
 *     （修复此前冒昧采信错误标签值、正文结论被闲置的问题）；
 *  4. 纯文字论述题等无区间答案 → 优先采用正文结论（或标签）。
 */
async function decideReferenceAnswer(
  primaryText: string,
  parsed: ReturnType<typeof parseResponse>,
  payload: any,
  language: string,
  reasoningMode: "deep" | "fast" = "deep",
): Promise<{ answerText: string; verified: boolean; reason: string }> {
  const { tagAnswer, bodyConclusion } = extractAnswerCandidates(primaryText);
  const fallback = () => {
    const text = bodyConclusion || tagAnswer || parsed.answerText;
    return { answerText: sanitizeBodyText(text), verified: false, reason: bodyConclusion ? "fallback_to_analysis" : "" };
  };
  // 仅区间类答案才需要验算；两者等价直接采用正文结论（与标签一致）。
  if (!bodyConclusion || !tagAnswer || answersEquivalent(bodyConclusion, tagAnswer)) {
    return fallback();
  }
  // 不一致 → 反向代入验算（同模型独立一次调用，只看原题、不泄露答案归属）
  try {
    const verified = await verifyAnswerViaSubstitution(
      parsed.questionText, bodyConclusion, tagAnswer, language, reasoningMode,
    );
    if (verified) {
      return { answerText: sanitizeBodyText(verified), verified: true, reason: "reverse_substitution" };
    }
  } catch (e) {
    console.error("[ai-proxy] verify (reverse substitution) failed:", e);
  }
  // 验算无结论时，优先信任正文推理结论（不再冒昧采信标签错误值）
  return fallback();
}

function sseHeaders() {
  return { ...CORS, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" };
}
function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

/** 两串等长数字的差异位数；长度不等直接判为大差异 */
function hamming(a: string, b: string): number {
  if (a.length !== b.length) return 99;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/**
 * 批改结果解析：模型偶尔会包一层 markdown 或加解释，这里只取最外层 JSON 数组。
 *
 * 关键一步是「候选纠错」：手写笔迹压住编号、或 0/O、1/7 混淆时，模型读出的编号
 * 可能差一位。只要与某个候选编号仅差 1 位，就纠正为那个候选——因为这一批题目是
 * 确定的，编号不会凭空冒出来。差 2 位以上不纠，宁可让它进人工复核，也不猜。
 */
function parseGradeResults(text: string, candidates: Array<{ code: string; answer: string }>) {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  let rows: any[] = [];
  if (start >= 0 && end > start) {
    try { rows = JSON.parse(text.slice(start, end + 1)); } catch { rows = []; }
  }
  const known = new Set(candidates.map((c) => c.code));
  const out: any[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const raw = String(row?.code || "").replace(/\D/g, "");
    if (raw.length < 6) continue;
    let code = raw;
    if (!known.has(code) && candidates.length) {
      let best = "", bestDist = 99;
      for (const c of candidates) {
        const d = hamming(raw, c.code);
        if (d < bestDist) { bestDist = d; best = c.code; }
      }
      if (bestDist <= 1) code = best;
    }
    const v = String(row?.verdict || "").toLowerCase();
    const verdict = v === "correct" ? "correct" : v === "blank" || v === "skip" ? "skip" : "wrong";
    const conf = Number(row?.confidence);
    out.push({
      code,
      matched: known.has(code),
      verdict,
      studentAnswer: String(row?.answer || "").slice(0, 300),
      confidence: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0.5,
    });
  }
  return out;
}


Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const user = await verifyUser(req);
  if (!user) return json({ error: "Unauthorized" }, 401);

  let action = "", payload: any = {};
  try {
    const body = await req.json();
    action = body.action || "";
    payload = body.payload || {};
  } catch { return json({ error: "Invalid JSON" }, 400); }

  if (action === "test") return json({ ok: true, model: MODEL, configured: !!API_KEY });
  if (!API_KEY) return json({ error: "AI_NOT_CONFIGURED", message: "Edge Function 尚未配置 OPENAI_API_KEY" }, 503);

  if (await quotaBlocked(user.token)) {
    return json({ error: "AI_QUOTA_BLOCKED", message: "AI 额度已用尽或欠费，已自动阻断调用" }, 429);
  }

  const tags = await prefetchedTags(user.token);
  const options = {
    prefetchedMathTags: tags.math,
    prefetchedPhysicsTags: tags.physics,
    prefetchedChemistryTags: tags.chemistry,
    prefetchedBiologyTags: tags.biology,
    prefetchedEnglishTags: tags.english,
  };
  const language = payload.language === "en" ? "en" : "zh";
  // 思考深度由前端逐题下发（设置页已不再提供全局开关）；
  // 没带时回落到 AppSetting 里的全局值，最后兜底 deep。
  const requestedMode =
    payload.reasoningMode === "fast" || payload.reasoningMode === "deep"
      ? (payload.reasoningMode as "deep" | "fast")
      : null;
  const reasoningMode = requestedMode ?? (await readReasoningMode());

  // ---------------------------------------------------------------- 拍照识题（SSE）
  if (action === "analyze") {
    let imageBase64 = String(payload.imageBase64 || "");
    let mimeType = "image/jpeg";
    const m = imageBase64.match(/^data:([^;]+);base64,(.+)$/);
    if (m) { mimeType = m[1]; imageBase64 = m[2]; }
    if (!imageBase64) return json({ error: "Missing imageBase64" }, 400);

    const subject = payload.subjectName || null;
    const isMath = !!subject && String(subject).includes("数学");
    const systemPrompt = generateAnalyzePrompt(
      language, payload.grade ?? null, subject, options, payload.gradeSemester ?? null,
    );
    const encoder = new TextEncoder();
    // 请求级硬截止：抢在平台 150s 之前收尾（解析 + 二次验算 + 发 done 都要在里面）。
    const requestDeadlineAt = Date.now() + ANALYZE_HARD_DEADLINE_MS;
    const stream = new ReadableStream({
      async start(controller) {
        let closed = false;
        const send = (obj: unknown) => {
          if (closed) return;
          try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { /* closed */ }
        };
        const close = () => {
          if (closed) return;
          closed = true;
          try { controller.close(); } catch { /* noop */ }
        };
        const fail = (e: unknown) => {
          send({ type: "error", message: e instanceof Error ? e.message : String(e) });
          close();
        };

        /** 跑一次主模型；首字节超时 + 整体超时双护栏，确保不会无限挂起 */
        const runPrimary = (mode: "deep" | "fast", budgetMs: number) => chat({
          systemPrompt, imageBase64, mimeType, stream: true,
          enableThinking: isMath,
          // 豆包/推理模型会把「思考」也计入 completion tokens；给足空间，
          // 避免思考+作答被 8192 截断导致 <analysis>/<final_answer> 标签缺失而报错。
          maxTokens: 16000,
          reasoningMode: mode,
          firstTokenTimeoutMs: Math.min(FIRST_TOKEN_TIMEOUT_MS, budgetMs),
          overallTimeoutMs: budgetMs,
          onDelta: (d) => send({ type: "delta", content: d }),
        });

        let primaryText: string;
        let usedMode: "deep" | "fast" = reasoningMode;
        let degraded = false;
        try {
          primaryText = await runPrimary(
            reasoningMode,
            primaryBudgetMs(reasoningMode, remainingBudget(requestDeadlineAt, Date.now())),
          );
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          const remaining = remainingBudget(requestDeadlineAt, Date.now());
          // 深度失败且可重试、预算够 → 同请求内降级快速模式重试一次。
          // 若深度阶段已经吐过 delta，先发 reset 让前端清空，避免两段内容拼接。
          if (canDegradeToFast(reasoningMode, msg, remaining)) {
            console.warn(`[ai-proxy] analyze ${reasoningMode} failed (${msg}), degrade to fast, remaining=${remaining}ms`);
            send({ type: "reset" });
            degraded = true;
            usedMode = "fast";
            try {
              primaryText = await runPrimary(
                "fast",
                primaryBudgetMs("fast", remainingBudget(requestDeadlineAt, Date.now())),
              );
            } catch (e2) {
              fail(e2); // 兜底也失败：明确报错并关流，绝不等平台杀
              return;
            }
          } else {
            fail(e); // 不可重试 / 预算不足：立即明确失败，不拖到 150s
            return;
          }
        }

        try {
          const result = parseResponse(primaryText);
          // —— 参考答案取数可信度：反向代入验算后再决定填入哪个值 ——
          // 不再默认直接采信 <answer_text> 标签；以「正文推理结论」为第一候选，
          // 当其与标签答案不一致时发起独立反向代入验算，由验算结果定夺。
          const decided = await decideReferenceAnswer(primaryText, result, payload, language, usedMode);
          send({
            type: "done",
            result: {
              ...result,
              answerText: decided.answerText,
              answerVerified: decided.verified,
              answerReason: decided.reason,
              usedMode,
              degraded,
            },
          });
        } catch (e) {
          fail(e);
        } finally {
          close();
        }
      },
    });
    return new Response(stream, { headers: sseHeaders() });
  }

  // ---------------------------------------------------------------- 其它 AI 动作
  try {
    if (action === "reanswer") {
      const userGuidance = String(payload.guidance || "").trim();
      const lockedAnswer = String(payload.lockedAnswerText || "").trim();
      const p = generateReanswerPrompt(
        language, payload.questionText || "", payload.subject || null, options,
        payload.gradeSemester ?? null, userGuidance, lockedAnswer,
      );
      const image = parseImagePayload(payload.imageBase64);
      const startedAt = Date.now();
      const base = {
        systemPrompt: p,
        ...image,
        userText: image.imageBase64 ? undefined : "请重新解答",
        stream: false,
        // 与 analyze 对齐：思考 + 作答都算 completion tokens，给足空间避免被截断
        maxTokens: 16000,
      };

      // 平台硬限制：单次请求 150s 墙钟（Free plan），超过直接被 worker 杀掉返回 546。
      // 深度思考遇到长题很容易突破 150s，所以给 deep 留一条明确的预算线，
      // 超预算立刻降级为快速模式，保证用户一定能拿到结果，并如实告知降级。
      let text = "";
      let usedMode: "deep" | "fast" = reasoningMode;
      let degraded = false;
      if (reasoningMode === "deep") {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REANSWER_DEEP_BUDGET_MS);
        try {
          text = await chat({ ...base, reasoningMode: "deep", signal: controller.signal });
          console.log(`[ai-proxy] reanswer deep ok in ${Date.now() - startedAt}ms`);
        } catch (e) {
          if (!controller.signal.aborted) throw e;
          console.warn(`[ai-proxy] reanswer deep aborted at ${REANSWER_DEEP_BUDGET_MS}ms, fallback to fast`);
        } finally {
          clearTimeout(timer);
        }
      }
      if (!text) {
        if (reasoningMode === "deep") degraded = true;
        usedMode = "fast";
        text = await chat({ ...base, reasoningMode: "fast" });
        console.log(`[ai-proxy] reanswer fast done in ${Date.now() - startedAt}ms`);
      }
      const parsed = parseResponse(text, payload.questionText || "");
      // 用户锁定答案时，答案以用户为准，模型只贡献解析（防止它又把答案改回去）
      if (lockedAnswer) parsed.answerText = lockedAnswer;
      return json({ ...parsed, finalResult: parsed, usedMode, degraded, answerLocked: !!lockedAnswer });
    }
    // ---------------------------------------------------------------- 扫描批改
    if (action === "grade_page") {
      let imageBase64 = String(payload.imageBase64 || "");
      let mimeType = "image/jpeg";
      const gm = imageBase64.match(/^data:([^;]+);base64,(.+)$/);
      if (gm) { mimeType = gm[1]; imageBase64 = gm[2]; }
      if (!imageBase64) return json({ error: "Missing imageBase64" }, 400);

      const candidates: Array<{ code: string; answer: string }> = Array.isArray(payload.candidates)
        ? payload.candidates.slice(0, 40).map((c: any) => ({
            code: String(c?.code || "").replace(/\D/g, ""),
            answer: String(c?.answer || "").slice(0, 500),
          })).filter((c: any) => c.code)
        : [];

      const list = candidates.length
        ? candidates.map((c) => `#${c.code} 标准答案：${c.answer || "（未存答案）"}`).join("\n")
        : "（未提供候选题目）";

      /**
       * 复核模式：首轮对个别题把握不足（置信度低，或两段给出相反判定），
       * 前端把那一块放大重裁后再送来一次，并指定只判这几道。
       * 此时 prompt 完全换掉——不再要求「找出所有编号」，
       * 只要求对着编号逐个转写 + 判定，避免模型又把注意力摊到整段上。
       */
      const focusCodes: string[] = Array.isArray(payload.focusCodes)
        ? payload.focusCodes.map((c: any) => String(c || "").replace(/\D/g, "")).filter((c: string) => c.length >= 6).slice(0, 8)
        : [];

      const focusList = focusCodes.length
        ? focusCodes.map((code) => {
            const hit = candidates.find((c) => c.code === code);
            return `#${code} 标准答案：${hit?.answer || "（未存答案）"}`;
          }).join("\n")
        : "";

      const systemPrompt = focusCodes.length
        ? `你是一名阅卷老师，正在**复核**试卷局部放大图上少数几道题的判定。上一轮自动识别对这几道题把握不足，请你重新仔细看一遍。

卷面结构：
- 每道题上方有一行小字编号，格式为 # 加 10 位数字，例如 #2611120174。
- 编号下方是题目，题目下方有一个虚线方框，学生手写作答写在框里。

本次只需判定下列编号，**每个编号必须输出一条记录，一条不能少**：
${focusList}

复核要求：
1. 先用 answer 字段逐字转写虚线框里的手写内容，看不清的单个字符写 "?"，不要凭题意脑补成"应该是的答案"。
2. 框内确实是空的才用 verdict "blank"；只要看到笔迹就必须给出 correct 或 wrong。
3. 转写完成后再与标准答案比对：
   - 选择题选项集合必须完全一致，漏选或多选都判 wrong；只忽略顺序与分隔符。
   - 数值/表达式化简后等价即算对；解答题结论正确即算对。
4. 看不清、被笔迹遮挡、或图片模糊 → verdict "wrong"，confidence 不高于 0.3，并在 answer 里写出你实际看到的字符（哪怕是 "?"）。
5. 不要输出任何解释文字，只输出一个 JSON 数组。

输出格式（严格遵守）：
[{"code":"2611120174","verdict":"correct","answer":"逐字转写的手写内容","confidence":0.9}]`
        : `你是一名严谨的阅卷老师。输入是学生做完的试卷照片，可能只是整页中的一段（上下被裁切）。

卷面结构：
- 每道题上方有一行小字编号，格式为 # 加 10 位数字，例如 #2611120174（前 6 位日期，中间 3 位序号，最后 1 位校验）。
- 编号下方是题目本身（印刷体文字或图片）。
- 题目下方有一个虚线方框，框内是学生手写的作答内容。

任务：找出照片中**可见的**所有编号（作答框是空白的题也要找出来，不能跳过），逐个读取该编号正下方虚线框里的作答，再与标准答案比对。

判定标准：
- 框内完全空白 → verdict 为 "blank"（这类题同样必须输出一条记录）
- 作答与标准答案等价 → verdict 为 "correct"
  · 选择题：选项集合必须与标准答案**完全一致**。多选题漏选（标准 "ACD"，学生写 "AC"）判 wrong；多选一个也判 wrong。只忽略顺序（"AB" 与 "BA" 等价）和分隔符（"A、B" 与 "AB" 等价）。
  · 数值或表达式：化简后等价即算对（"1/2" 与 "0.5"、"x>1" 与 "x∈(1,+∞)"）
  · 解答题：最终结论正确即算对，不要求步骤与标准答案一致
- 明显不同、只写了一半、或结论错误 → verdict 为 "wrong"
- 字迹无法辨认或照片模糊 → verdict 为 "wrong"，且 confidence 不高于 0.3

注意事项：
1. 编号可能被笔迹遮挡或有个别字符误读，请优先在候选编号列表里找最接近的一个。
2. 绝不要把题干里的印刷文字当成学生作答。
3. 图片被裁切时，边缘的题目可能只剩半截：编号看得清就判，看不清就跳过，**绝不要凭空编造**图中没有的编号。
4. 一道题都没看到时输出 []。
5. 不要输出任何解释文字，只输出一个 JSON 数组。

输出格式（严格遵守）：
[{"code":"2611120174","verdict":"correct","answer":"学生写的答案","confidence":0.9}]`;

      const userText = focusCodes.length
        ? `请只复核这几道题：\n${focusList}\n\n逐个转写作答框内容并给出判定。`
        : `本批候选题目及标准答案：\n${list}\n\n请批改照片中可见的题目。`;

      const text = await chat({
        systemPrompt,
        userText,
        imageBase64,
        mimeType,
        maxTokens: focusCodes.length ? 700 : 900,
        reasoningMode: "fast",
      });
      let results = parseGradeResults(text, candidates);
      // 复核模式只认点名的那几道，防止模型顺手把整段的题都重答一遍
      if (focusCodes.length) {
        const want = new Set(focusCodes);
        results = results.filter((r: any) => want.has(r.code));
      }
      return json({ results, model: MODEL, mode: focusCodes.length ? "review" : "scan" });
    }

    if (action === "geogebra_analyze") {
      const p = generateGeogebraPrompt(payload.questionText || "", payload.answerText || "", payload.analysis || "", payload.previousErrors);
      const text = await chat({ systemPrompt: p, userText: "生成 GeoGebra 命令", stream: false });
      return json({ commands: text, result: text });
    }
    if (action === "practice_generate") {
      // 没有原题就不该硬调 AI：要么让客户端补 errorItemId，要么直接给出可读错误。
      if (!String(payload.originalQuestion || "").trim()) {
        return json({ error: "PRACTICE_NO_QUESTION", message: "缺少原题内容，无法生成同类题" }, 400);
      }
      const p = generateSimilarQuestionPrompt(
        language, payload.originalQuestion || "", payload.knowledgePoints || [],
        payload.difficulty || "medium", options, payload.gradeSemester ?? null,
      );
      // 生成同类变式题是轻量改写任务，不能跟随全局「深度思考」：
      // 豆包 lite 在 deep 模式下会先长链思考，120s 内出不完正文 → 撞护栏 → 前端「请求超时」。
      // 与 grade_scan / geogebra 等轻量 action 一致，强制 fast（关闭 thinking），
      // 通常十几秒即可返回；保留超时护栏只是兜底网络异常。
      const text = await chat({
        systemPrompt: p,
        userText: "生成同类题",
        stream: false,
        reasoningMode: "fast",
        overallTimeoutMs: 120_000,
      });
      try {
        return json(parseResponse(text));
      } catch {
        return json({ error: "AI_RESPONSE_ERROR", message: "AI 返回格式异常，请重试" }, 502);
      }
    }
    // ---------------------------------------------------------------- 旧题补生成精讲
    // 只产出 <knowledge_detail>，不重写题干/答案/解析；给定它们只为让讲解贴合本题。
    if (action === "knowledge_detail") {
      const kp = Array.isArray(payload.knowledgePoints)
        ? payload.knowledgePoints.map((x: any) => String(x)).slice(0, 8)
        : [];
      const p = generateKnowledgeDetailPrompt(
        String(payload.questionText || ""),
        String(payload.answerText || ""),
        String(payload.analysis || ""),
        kp,
        payload.gradeSemester ?? null,
      );
      const text = await chat({ systemPrompt: p, userText: "撰写必备知识点精讲", stream: false });
      const raw = extractTagSafe(text, "knowledge_detail");
      const knowledgeDetail = raw ? sanitizeBodyText(raw).trim() : "";
      if (!knowledgeDetail) return json({ error: "AI_RESPONSE_ERROR" }, 502);
      return json({ knowledgeDetail });
    }
    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
