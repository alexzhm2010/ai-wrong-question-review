/**
 * 认可度 / 题目价值星级评分（0~5）的前后端契约测试。
 *
 * 设计要点：
 *  - 纯标识字段，不影响得分 / 掌握度 / 出题；
 *  - 批改页随整页提交（rating 0 = 不打，后端保持原值）；
 *  - 解析页顶部「举一反三」左侧展示、点星即时 PATCH；
 *  - 已批改卷只读回显；paper_read 带出历史评分。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");

describe("星级组件 RatingStars", () => {
    const src = read("src/components/rating-stars.tsx");

    it("只渲染 1~5 五颗星，0 表示未打", () => {
        expect(src).toContain("const STARS = [1, 2, 3, 4, 5]");
        expect(src).toContain("const current = Number(value) || 0");
    });

    it("支持只读模式（锁定卷 / 回显）", () => {
        expect(src).toContain("readOnly = false");
        expect(src).toContain("if (readOnly || !onChange)");
    });

    it("再点一次当前星可清除回 0（允许不打）", () => {
        expect(src).toContain("onChange(current === n ? 0 : n)");
    });

    it("实心/空心区分已打与未打", () => {
        expect(src).toContain('fill-amber-400 text-amber-400');
        expect(src).toContain('fill-transparent text-slate-300');
    });
});

describe("批改页 mark/page.tsx - 星级随整页提交", () => {
    const page = read("src/app/mark/page.tsx");

    it("引入星级组件并维护 ratings 状态", () => {
        expect(page).toContain('import { RatingStars } from "@/components/rating-stars"');
        expect(page).toContain("useState<Record<string, number>>({})");
    });

    it("加载试卷时回显每题已有评分", () => {
        expect(page).toContain("preRatings[it.errorItemId] = Number(it.rating) || 0");
        expect(page).toContain("setRatings(preRatings)");
    });

    it("提交时把 rating 一并送进 results", () => {
        expect(page).toContain("rating: ratings[it.errorItemId] || 0");
    });

    it("已批改锁定卷星级只读，纯标识不影响 allJudged", () => {
        expect(page).toContain("readOnly={locked}");
        // allJudged 只看 verdict，不掺 rating
        expect(page).toContain("const judgedCount = items.filter((it) => choices[it.errorItemId]).length");
    });
});

describe("解析页 item/page.tsx - 举一反三左侧即时打分", () => {
    const page = read("src/app/item/page.tsx");

    it("星级渲染在举一反三按钮之前（左侧）", () => {
        const starIdx = page.indexOf("<RatingStars");
        const practiceIdx = page.indexOf("href={`/practice?id=${item.id}`}");
        expect(starIdx).toBeGreaterThan(-1);
        expect(practiceIdx).toBeGreaterThan(-1);
        expect(starIdx).toBeLessThan(practiceIdx);
    });

    it("点星走独立 /rating 接口即时保存，失败回滚", () => {
        expect(page).toContain("apiClient.patch(`/api/error-items/${item.id}/rating`, { rating })");
        expect(page).toContain("setItem({ ...item, rating: prev })");
    });

    it("详情类型与列表快照都带 rating", () => {
        expect(page).toContain("rating?: number;");
        expect(page).toContain("patchListSnapshots(item.id, { rating })");
    });
});

describe("后端路由 - rating 归一化与独立保存", () => {
    it("paper.ts submit 把 rating 归一到 0~5 整数再进 RPC", () => {
        const route = read("src/lib/supabase/routes/paper.ts");
        expect(route).toContain("const ratingNum = Number(r?.rating)");
        expect(route).toContain("ratingNum >= 0 && ratingNum <= 5 ? ratingNum : 0");
        expect(route).toContain("rating,");
    });

    it("error-items.ts 提供独立 rating 接口，非法值归 0，不碰其它字段", () => {
        const route = read("src/lib/supabase/routes/error-items.ts");
        expect(route).toContain('action === "rating"');
        expect(route).toContain("JSON.stringify({ rating, updatedAt: nowIso() })");
        expect(route).toContain("n >= 0 && n <= 5 ? n : 0");
    });

    it("ErrorItem 类型声明 rating 字段", () => {
        expect(read("src/types/api.ts")).toContain("rating?: number;");
    });

    it("PaperQuestionItem 类型带 rating", () => {
        expect(read("src/components/paper-question-card.tsx")).toContain("rating?: number;");
    });
});

describe("数据库迁移 20261129_item_rating.sql - 契约", () => {
    const sql = read("supabase/migrations/20261129_item_rating.sql");

    it("新增 rating 列，默认 0，带 0~5 约束", () => {
        expect(sql).toContain('add column if not exists "rating" integer not null default 0');
        expect(sql).toContain("conname = 'ErrorItem_rating_range'");
        expect(sql).toContain('check ("rating" >= 0 and "rating" <= 5)');
    });

    it("paper_read 从 ErrorItem 带出 rating（含旧卷 coalesce 0）", () => {
        expect(sql).toContain('left join public."ErrorItem" ei on ei.id = eii."errorItemId"');
        expect(sql).toContain("coalesce(ei.\"rating\", 0)");
    });

    it("paper_submit 仅 1~5 写入 rating，0 保持原值", () => {
        expect(sql).toContain("v_rating := nullif(v_res->>'rating', '')::int");
        expect(sql).toContain("if v_rating between 1 and 5 then");
        expect(sql).toContain('set "rating" = v_rating');
    });

    it("rating 写入独立于计分/掌握度差分，不碰任何计数", () => {
        // rating 的 update 语句（到对应 end if 为止）只写 rating 一列
        const start = sql.indexOf("v_rating := nullif");
        const ratingUpdate = sql.slice(start, sql.indexOf("end if;", start));
        expect(ratingUpdate).toContain('set "rating" = v_rating');
        expect(ratingUpdate).not.toContain('"correctCount"');
        expect(ratingUpdate).not.toContain('"wrongCount"');
        expect(ratingUpdate).not.toContain('"masteryLevel"');
    });

    it("保留 20261126 的 blank=skip 与 mastered 归档逻辑", () => {
        expect(sql).toContain("v_is_skip := (v_new = 'blank')");
        expect(sql).toContain("when v_is_skip then 'skip'");
        expect(sql).toContain("if v_new = 'mastered' then");
        expect(sql).toContain("v_mastery := 3;");
    });
});
