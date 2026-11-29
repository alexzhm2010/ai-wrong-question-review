/**
 * 纯数值答案 vs 解析结论冲突检测（v1.31.4）。
 *
 * 真实事故：题目 h(x)=x+√(x-1) 求 n 最大值，重新解题后
 * 参考答案被写成 5，但解析结论是「综上，n 的最大值为 7」（7 才对）。
 * 旧的一致性守卫只认区间 [..]/(..)，纯整数完全抓不到，错的 5 被静默保留。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  deriveAnswerFromAnalysis,
  findNumericConclusion,
} from "@/lib/answer-consistency";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");

describe("findNumericConclusion — 纯数值结论提取", () => {
    it("抓到「n 的最大值为 7」这类整数结论", () => {
        const analysis = "第一步求值域 (1,7]；第二步推导交集；综上，$n$ 的最大值为 7。";
        expect(findNumericConclusion(analysis)).toBe("7");
    });

    it("抓到小数与最终答案语境", () => {
        expect(findNumericConclusion("最终答案为 3.5")).toBe("3.5");
        expect(findNumericConclusion("综上，最大值为 -2")).toBe("-2");
    });

    it("不把中间步骤的数字误当结论", () => {
        expect(findNumericConclusion("当 n=8 时右边为 7 个数的和，故不可能；n=9 也不行")).toBe("");
        expect(findNumericConclusion("每个 h(x)>1，所以和大于 7")).toBe("");
    });
});

describe("deriveAnswerFromAnalysis — 高置信数值覆盖", () => {
    it("真实事故：答案 5、结论 7 → 覆盖为 7 并标记来源", () => {
        const analysis = "前提 h(x)=x+√(x-1)，值域 (1,7]。n=7 可取到，n=8 不可能。综上，$n$ 的最大值为 7。";
        const r = deriveAnswerFromAnalysis(analysis, "$\\boldsymbol{5}$", "");
        expect(r.conflict).toBe(true);
        expect(r.source).toBe("analysis");
        expect(r.derived).toBe("7");
        // 保留 $ 定界符，前端 KaTeX 仍渲染
        expect(r.answerText).toBe("$7$");
        expect(r.originalAnswerText).toBe("$\\boldsymbol{5}$");
    });

    it("裸数值答案覆盖后不带 $", () => {
        const r = deriveAnswerFromAnalysis("综上，答案为 7。", "5", "");
        expect(r.answerText).toBe("7");
        expect(r.source).toBe("analysis");
    });

    it("答案与结论一致时不覆盖", () => {
        const r = deriveAnswerFromAnalysis("综上，最大值为 7。", "7", "");
        expect(r.conflict).toBe(false);
        expect(r.source).toBe("model");
        expect(r.answerText).toBe("7");
    });

    it("\boldsymbol 装饰宏不影响等价判断，正确答案不被误覆盖（线上误报回归）", () => {
        const r = deriveAnswerFromAnalysis(
            "因此 n 的最大值为 7。$\\boldsymbol{7}$",
            "$\\boldsymbol{7}$",
            "",
        );
        expect(r.conflict).toBe(false);
        expect(r.source).toBe("model");
        expect(r.answerText).toBe("$\\boldsymbol{7}$");
    });

    it("选择题/文字结论不覆盖，仅上报冲突", () => {
        // 答案是选项字母，不是纯数值 → 即便抓到数值结论也不动
        const r = deriveAnswerFromAnalysis("综上，答案为 7。", "选 B", "");
        expect(r.source).toBe("model");
        expect(r.answerText).toBe("选 B");
    });
});

describe("两份一致性实现保持同步", () => {
    it("前端与 Edge Function 副本都有数值覆盖逻辑", () => {
        const edge = read("supabase/functions/ai-proxy/lib/answer-consistency.ts");
        for (const fn of ["findNumericConclusion", "isNumericCase", "NUMERIC_CONCLUSION_RE"]) {
            expect(edge).toContain(fn);
        }
        const web = read("src/lib/answer-consistency.ts");
        for (const fn of ["findNumericConclusion", "isNumericCase", "NUMERIC_CONCLUSION_RE"]) {
            expect(web).toContain(fn);
        }
    });
});
