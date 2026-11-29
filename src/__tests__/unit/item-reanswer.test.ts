/**
 * 题目详情页「重新解题」按钮契约测试。
 *
 * 背景：详情页此前只有「AI 生成精讲」（只写精讲），没有按当前题干重算
 * 答案/解析/精讲/知识点的入口；校对页有 /api/reanswer 但用户在详情页够不到。
 * 本次在详情页复用 /api/reanswer 增加「重新解题」按钮。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");

describe("详情页重新解题 - 依赖与调用", () => {
    const page = read("src/app/item/page.tsx");

    it("复用 buildReanswerRequestBody 与 ReanswerQuestionResult 类型", () => {
        expect(page).toContain('import { buildReanswerRequestBody } from "@/lib/reanswer-request"');
        expect(page).toContain('import type { ReanswerQuestionResult } from "@/lib/ai/types"');
    });

    it("调用 /api/reanswer 并带超时", () => {
        expect(page).toContain('apiClient.post<ReanswerQuestionResult>("/api/reanswer", requestBody, { timeout: 180000 })');
    });

    it("用 reconcileMistakeFields 归并错因字段，覆盖答案/解析/精讲/知识点", () => {
        expect(page).toContain("const mistake = reconcileMistakeFields({");
        expect(page).toContain("answerText: result.answerText");
        expect(page).toContain("analysis: result.analysis");
        expect(page).toContain("knowledgeDetail: result.knowledgeDetail ?? item.knowledgeDetail");
        expect(page).toContain("knowledgePoints: JSON.stringify(result.knowledgePoints || [])");
    });

    it("覆盖前先确认，避免丢掉人工修改；原图不变", () => {
        expect(page).toContain("window.confirm(\"重新解题会用 AI 重算并覆盖");
        expect(page).toContain("原图不变");
    });

    it("重解结果真正写库（PATCH），否则退出重进丢失（回归）", () => {
        expect(page).toContain('await apiClient.put(`/api/error-items/${item.id}`, {');
        // 六个字段都要持久化，且 knowledgePoints 按库里的 JSON 字符串格式写
        expect(page).toContain("answerText: next.answerText");
        expect(page).toContain("analysis: next.analysis");
        expect(page).toContain("knowledgeDetail: next.knowledgeDetail");
        expect(page).toContain("knowledgePoints: next.knowledgePoints");
        expect(page).toContain("wrongAnswerText: next.wrongAnswerText");
        expect(page).toContain("mistakeAnalysis: next.mistakeAnalysis");
        expect(page).toContain("mistakeStatus: next.mistakeStatus");
        // 写库在 setItem 之前，保证失败不会误报成功
        expect(page.indexOf("await apiClient.put(`/api/error-items/${item.id}`")).toBeLessThan(
            page.indexOf("setItem(next)")
        );
    });

    it("成功/失败更新本地状态与列表缓存", () => {
        expect(page).toContain("setItem(next)");
        expect(page).toContain("patchListSnapshots(item.id, {");
        expect(page).toContain("setReanswering(false)");
    });

    it("错误码分类提示（额度/超时/认证/连接/格式）", () => {
        expect(page).toContain('msg.includes("AI_QUOTA_BLOCKED")');
        expect(page).toContain('msg.includes("AI_TIMEOUT_ERROR")');
        expect(page).toContain('msg.includes("AI_AUTH_ERROR")');
        expect(page).toContain('msg.includes("AI_CONNECTION")');
        expect(page).toContain('msg.includes("AI_RESPONSE_ERROR")');
    });
});

describe("详情页重新解题 - 按钮位置", () => {
    const page = read("src/app/item/page.tsx");

    it("按钮位于顶部操作区，与举一反三相邻", () => {
        const practiceIdx = page.indexOf("href={`/practice?id=${item.id}`}");
        const reanswerIdx = page.indexOf("onClick={handleReanswer}");
        expect(practiceIdx).toBeGreaterThan(-1);
        expect(reanswerIdx).toBeGreaterThan(-1);
        // 同在顶部操作区（都在 900 行之前的渲染段），且紧随举一反三之后
        expect(reanswerIdx).toBeGreaterThan(practiceIdx);
        expect(reanswerIdx - practiceIdx).toBeLessThan(1500);
    });

    it("解题中禁用并显示 spinner", () => {
        expect(page).toContain("disabled={reanswering}");
        expect(page).toContain('reanswering ? "解题中…"');
    });

    it("按钮文案简洁无括号备注（中英文）", () => {
        const zh = read("src/lib/translations.ts");
        expect(zh).toContain('reanswer: "重新解题"');
        expect(zh).not.toContain('reanswer: "重新解题（根据校正后的题目）"');
        expect(zh).toContain('reanswer: "Re-solve"');
        expect(zh).not.toContain('reanswer: "Reanswer (based on corrected question)"');
    });
});
