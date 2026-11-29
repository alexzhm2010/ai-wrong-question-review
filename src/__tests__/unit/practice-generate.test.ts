/**
 * 智能练习「生成同类题」链路契约测试。
 *
 * 回归背景：前端只传 errorItemId，ai-proxy 却读 originalQuestion/knowledgePoints，
 * 导致原题为空 → AI 返回残缺 → parseResponse 抛错 → 前端只读 error.message
 * 读不到 edge 返回的 error 字段 → 永远显示「生成失败，请重试」，真实原因被吞。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");

describe("practice 路由 - 按 id 补全原题参数", () => {
    const route = read("src/lib/supabase/routes/practice.ts");

    it("generate 分支按 errorItemId 查库补全题干/知识点/年级", () => {
        expect(route).toContain('if (errorItemId && !body.originalQuestion)');
        expect(route).toContain("body.originalQuestion = String(item.questionText || item.ocrText || \"\")");
        expect(route).toContain("body.gradeSemester = body.gradeSemester || item.gradeSemester || null");
    });

    it("knowledgePoints 从 JSON 字符串解析成数组再转发", () => {
        expect(route).toContain("try { kp = JSON.parse(kp); } catch { kp = []; }");
        expect(route).toContain("body.knowledgePoints = kp.map(");
    });

    it("补全后再转发给 aiEdge", () => {
        expect(route).toContain('return aiEdge("practice_generate", body, ctx.signal)');
    });
});

describe("practice 前端 - 真实错误码透传", () => {
    const page = read("src/app/practice/page.tsx");

    it("同时读取 edge 的 error 字段与桥接的 message 字段", () => {
        expect(page).toContain("raw?.error, raw?.message");
        expect(page).toContain('typeof raw === "string" ? raw : ""');
    });

    it("覆盖额度/格式/超时/连接/认证等错误码", () => {
        expect(page).toContain("msg.includes('AI_QUOTA_BLOCKED')");
        expect(page).toContain("msg.includes('Missing critical XML tags')");
        expect(page).toContain("msg.includes('AI_TIMEOUT')");
        expect(page).toContain("msg.includes('Request Timeout')");
    });
});

describe("ai-proxy practice_generate - 入参与超时护栏", () => {
    const edge = read("supabase/functions/ai-proxy/index.ts");

    it("缺原题时直接给可读错误，不再空题目硬调 AI", () => {
        expect(edge).toContain('return json({ error: "PRACTICE_NO_QUESTION"');
    });

    it("轻量任务强制 fast 模式，不跟随全局深度思考（否则 120s 内出不完 → 请求超时）", () => {
        const block = edge.slice(edge.indexOf('if (action === "practice_generate")'), edge.indexOf("// ---------------------------------------------------------------- 旧题补生成精讲"));
        expect(block).toContain('reasoningMode: "fast"');
        // 回归：不能再用全局 reasoningMode 变量（线上配置为 deep，会让豆包长链思考直到撞护栏）
        expect(block).not.toContain("reasoningMode,\n");
        expect(block).toContain("overallTimeoutMs: 120_000");
    });

    it("解析失败返回 AI_RESPONSE_ERROR，前端能识别", () => {
        const block = edge.slice(edge.indexOf('if (action === "practice_generate")'), edge.indexOf("// ---------------------------------------------------------------- 旧题补生成精讲"));
        expect(block).toContain('error: "AI_RESPONSE_ERROR"');
    });
});
