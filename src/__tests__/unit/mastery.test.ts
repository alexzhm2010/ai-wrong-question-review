/**
 * 掌握度分层与知识点聚合的单元测试。
 * 重点锁住三条产品规则：
 *   1. 答对就算会：熟练度≥1 即已掌握（不要求连对 2 次）；
 *   2. 答错退一步而非清零：曾答对过、熟练度退回 0 的题 = 会过又忘了(steady)；
 *   3. 归档（masteryLevel=3）的题不计入任何档位与统计。
 */
import { describe, it, expect } from "vitest";
import {
    bandOf,
    isArchived,
    toggleArchiveLevel,
    knowledgeNames,
    summarizeMastery,
    tagMastery,
} from "@/lib/mastery";

describe("bandOf", () => {
    it("答对一次即算已掌握（熟练度≥1）", () => {
        expect(bandOf({ correctStreak: 1, wrongCount: 3, correctCount: 1 })).toBe("mastered");
        expect(bandOf({ correctStreak: 2, wrongCount: 3, correctCount: 2 })).toBe("mastered");
        expect(bandOf({ correctStreak: 5, wrongCount: 1, correctCount: 5 })).toBe("mastered");
    });

    it("曾答对过但熟练度退回 0 = 会过又忘了", () => {
        expect(bandOf({ correctStreak: 0, wrongCount: 1, correctCount: 1 })).toBe("steady");
        expect(bandOf({ correctStreak: 0, wrongCount: 2, correctCount: 3 })).toBe("steady");
    });

    it("做过但从没答对过算待攻克", () => {
        expect(bandOf({ correctStreak: 0, wrongCount: 1, correctCount: 0 })).toBe("weak");
        expect(bandOf({ correctStreak: 0, wrongCount: 3, correctCount: 0 })).toBe("weak");
    });

    it("一次都没作答算未开始", () => {
        expect(bandOf({})).toBe("new");
        expect(bandOf({ correctStreak: null, wrongCount: null })).toBe("new");
    });
});

describe("isArchived", () => {
    it("masteryLevel >= 3 视为归档", () => {
        expect(isArchived({ masteryLevel: 3 })).toBe(true);
        expect(isArchived({ masteryLevel: 2 })).toBe(false);
        expect(isArchived({})).toBe(false);
    });
});

describe("toggleArchiveLevel - 完全掌握按钮", () => {
    it("未归档点「完全掌握」写入归档值 3，而不是旧的假掌握值 1", () => {
        expect(toggleArchiveLevel({ masteryLevel: 0 })).toBe(3);
        // 旧的 level=1 假掌握也必须能一键升级为真归档
        expect(toggleArchiveLevel({ masteryLevel: 1 })).toBe(3);
        expect(toggleArchiveLevel({ masteryLevel: 2 })).toBe(3);
        expect(toggleArchiveLevel({})).toBe(3);
    });

    it("已归档再点一次恢复为 0，可重新进入复习", () => {
        expect(toggleArchiveLevel({ masteryLevel: 3 })).toBe(0);
        expect(toggleArchiveLevel({ masteryLevel: 4 })).toBe(0);
    });

    it("写入归档值后 isArchived 立刻为真（不再出现在复习卷）", () => {
        const before = { masteryLevel: 0 };
        const after = { masteryLevel: toggleArchiveLevel(before) };
        expect(isArchived(before)).toBe(false);
        expect(isArchived(after)).toBe(true);
    });
});

describe("summarizeMastery", () => {
    const items = [
        { correctStreak: 2, wrongCount: 2, correctCount: 3 },   // mastered
        { correctStreak: 1, wrongCount: 1, correctCount: 1 },   // mastered（对一次就算会）
        { correctStreak: 0, wrongCount: 3, correctCount: 1 },   // steady（会过又忘了）
        { correctStreak: 0, wrongCount: 3, correctCount: 0 },   // weak（从没答对过）
        { correctStreak: 0, wrongCount: 0, correctCount: 0 },   // new
        { masteryLevel: 3, correctStreak: 4, wrongCount: 1, correctCount: 4 }, // 归档
    ];

    it("分档计数不含归档题", () => {
        const s = summarizeMastery(items);
        expect(s.total).toBe(6);
        expect(s.archived).toBe(1);
        expect(s.bands).toEqual({ mastered: 2, steady: 1, weak: 1, new: 1 });
    });

    it("掌握率分母排除未开始与归档", () => {
        const s = summarizeMastery(items);
        // 已学过（非归档非未开始）4 道，掌握 2 道
        expect(s.masteryRate).toBeCloseTo(2 / 4, 5);
    });

    it("题目全未开始时掌握率记 0，不出现除零", () => {
        const s = summarizeMastery([{ correctStreak: 0, wrongCount: 0, correctCount: 0 }]);
        expect(s.masteryRate).toBe(0);
        expect(s.avgWrong).toBe(0);
    });

    it("空数组安全", () => {
        const s = summarizeMastery([]);
        expect(s.total).toBe(0);
        expect(s.masteryRate).toBe(0);
    });
});

describe("knowledgeNames", () => {
    it("优先用关联标签", () => {
        expect(knowledgeNames({ tags: [{ name: "一元二次方程" }], knowledgePoints: '["二次函数"]' }))
            .toEqual(["一元二次方程"]);
    });

    it("没有标签时解析 knowledgePoints JSON", () => {
        expect(knowledgeNames({ knowledgePoints: '["二次函数","判别式"]' })).toEqual(["二次函数", "判别式"]);
    });

    it("脏数据不抛错", () => {
        expect(knowledgeNames({ knowledgePoints: "不是JSON" })).toEqual([]);
        expect(knowledgeNames({})).toEqual([]);
    });
});

describe("tagMastery", () => {
    it("按知识点统计掌握率，并按最弱排前", () => {
        const rows = tagMastery([
            { id: "a1", correctStreak: 2, tags: [{ name: "A" }] },
            { id: "a2", correctStreak: 0, wrongCount: 2, tags: [{ name: "A" }] },
            { id: "b1", correctStreak: 2, tags: [{ name: "B" }] },
            { id: "b2", correctStreak: 2, tags: [{ name: "B" }] },
        ]);
        expect(rows.map((r) => r.name)).toEqual(["A", "B"]);
        expect(rows[0].rate).toBe(0.5);
        expect(rows[1].rate).toBe(1);
        // itemIds 与 total 一致，点击知识点直达专项卷数量精确
        expect(rows[0].itemIds).toHaveLength(2);
        expect(rows[0].itemIds).toEqual(expect.arrayContaining(["a1", "a2"]));
    });

    it("只出现一次的孤立知识点不进榜", () => {
        const rows = tagMastery([{ correctStreak: 0, wrongCount: 1, tags: [{ name: "孤立" }] }]);
        expect(rows).toEqual([]);
    });

    it("归档题不参与统计", () => {
        const rows = tagMastery([
            { id: "archived", correctStreak: 2, masteryLevel: 3, tags: [{ name: "A" }] },
            { id: "live1", correctStreak: 2, tags: [{ name: "A" }] },
            { id: "live2", correctStreak: 0, wrongCount: 1, tags: [{ name: "A" }] },
        ]);
        expect(rows[0].total).toBe(2);
        expect(rows[0].mastered).toBe(1);
        expect(rows[0].itemIds).toHaveLength(2);
        expect(rows[0].itemIds).not.toContain("archived");
    });
});
