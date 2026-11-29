/**
 * 题目详情页「完全掌握」按钮契约测试。
 * 回归背景：此按钮旧实现写 masteryLevel=1（假掌握，达不到归档阈值 3），
 * 点了之后按钮变绿但题目照样进复习卷，且与批改页「完全掌握」语义冲突。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");

describe("详情页完全掌握按钮 - 真归档契约", () => {
    const page = read("src/app/item/page.tsx");

    it("toggleMastery 使用 toggleArchiveLevel，不再写死 level=1", () => {
        expect(page).toContain("import { isArchived, toggleArchiveLevel }");
        expect(page).toContain("const newLevel = toggleArchiveLevel(item)");
        expect(page).not.toContain("item.masteryLevel > 0 ? 0 : 1");
    });

    it("按钮可见状态按 isArchived 判断，不再用 masteryLevel > 0", () => {
        expect(page).toContain("isArchived(item) ? t.detail.mastered : t.detail.markMastered");
    });

    it("提示文案说明归档语义（不再出现在复习卷）", () => {
        expect(page).toContain("已完全掌握，之后不再出现在复习卷");
    });
});

describe("详情页完全掌握按钮 - 文案与批改页统一", () => {
    const zh = read("src/lib/translations.ts");

    it("中文按钮文案为「完全掌握」（无括号补充说明）", () => {
        expect(zh).toContain('markMastered: "完全掌握"');
        expect(zh).toContain('mastered: "已完全掌握"');
        expect(zh).not.toContain('markMastered: "完全掌握（不再出现）"');
    });
});
