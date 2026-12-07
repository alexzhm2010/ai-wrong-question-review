/**
 * 气泡图展开明细的对账测试。
 * 回归重点：第 4 级知识点明细的数字必须与第 3 层分类一致，绝不能翻倍。
 * 背景：旧实现首次建行时 {...ch} 带入原计数、随后又 += ch.total，导致
 * 分类 6 题 → 明细 12 题、会 3 → 会 6 的翻倍 bug。
 */
import { describe, it, expect } from "vitest";
import { leavesOfCluster, tallyOf } from "@/components/stats/knowledge-bubble-chart";

type Tag = Parameters<typeof leavesOfCluster>[0][number];

function makeTag(over: Partial<Tag> & { name: string }): Tag {
  const total = over.total ?? 0;
  return {
    name: over.name,
    subject: (over as any).subject ?? "化学",
    total,
    newCount: over.newCount ?? 0,
    weak: over.weak ?? 0,
    steady: over.steady ?? 0,
    mastered: over.mastered ?? 0,
    progress: over.progress ?? 0,
    rate: over.rate ?? 0,
    itemIds: over.itemIds ?? [],
    unmasteredIds: (over as any).unmasteredIds,
    children: over.children ?? [],
  } as Tag;
}

describe("leavesOfCluster 第 4 级明细对账", () => {
  it("6 题分类（3 已掌握 / 3 未掌握）→ 明细也应是 6 题、会 3，不翻倍", () => {
    const ids = ["1", "2", "3", "4", "5", "6"];
    const unmastered = ["4", "5", "6"];
    const tag = makeTag({
      name: "氧化还原反应",
      total: 6,
      newCount: 0,
      weak: 2,
      steady: 1,
      mastered: 3,
      itemIds: ids,
      unmasteredIds: unmastered,
      children: [
        {
          name: "氧化还原反应",
          total: 6,
          newCount: 0,
          weak: 2,
          steady: 1,
          mastered: 3,
          progress: 50,
          rate: 50,
          itemIds: [...ids],
          unmasteredIds: [...unmastered],
        },
      ],
    });

    const rows = leavesOfCluster([tag]);
    expect(rows).toHaveLength(1);
    expect(rows[0].total).toBe(6);      // 不是 12
    expect(rows[0].mastered).toBe(3);   // 不是 6
    expect(rows[0].progress).toBe(50);
  });

  it("明细题数与分类 tallyOf 完全一致（同源）", () => {
    const tag = makeTag({
      name: "化学平衡",
      total: 6,
      itemIds: ["a", "b", "c", "d", "e", "f"],
      unmasteredIds: ["d", "e", "f"],
      children: [
        {
          name: "化学平衡移动",
          total: 6, newCount: 0, weak: 2, steady: 1, mastered: 3,
          progress: 50, rate: 50,
          itemIds: ["a", "b", "c", "d", "e", "f"],
          unmasteredIds: ["d", "e", "f"],
        },
      ],
    });

    const tally = tallyOf(tag);
    const rows = leavesOfCluster([tag]);
    expect(tally.total).toBe(6);
    expect(tally.unmastered).toBe(3);
    expect(tally.mastered).toBe(3);
    expect(rows[0].total).toBe(tally.total);
    expect(rows[0].mastered).toBe(tally.mastered);
    // 已掌握 + 未掌握 = 总数
    expect(tally.mastered + tally.unmastered).toBe(tally.total);
  });

  it("多个分类含同名第 4 级知识点时按题目 id 去重合并，不重复计数", () => {
    const a = makeTag({
      name: "分类A", total: 3, itemIds: ["1", "2", "3"], unmasteredIds: ["3"],
      children: [{ name: "共同知识点", total: 3, newCount: 0, weak: 1, steady: 0, mastered: 2, progress: 66.7, rate: 66.7, itemIds: ["1", "2", "3"], unmasteredIds: ["3"] }],
    });
    const b = makeTag({
      name: "分类B", total: 3, itemIds: ["3", "4", "5"], unmasteredIds: ["3", "4"],
      children: [{ name: "共同知识点", total: 3, newCount: 0, weak: 2, steady: 0, mastered: 1, progress: 33.3, rate: 33.3, itemIds: ["3", "4", "5"], unmasteredIds: ["3", "4"] }],
    });

    const rows = leavesOfCluster([a, b]);
    expect(rows).toHaveLength(1);
    // 去重后共 5 道不同题（1,2,3,4,5），未掌握 3 道（3,4 + ？）→ 3
    expect(rows[0].total).toBe(5);
    expect(rows[0].itemIds?.sort()).toEqual(["1", "2", "3", "4", "5"]);
    expect(rows[0].mastered + (rows[0].unmasteredIds?.length ?? 0)).toBe(5);
  });

  it("旧缓存无 unmasteredIds 时按 id 总数兜底，仍不翻倍", () => {
    const tag = makeTag({
      name: "离子反应",
      total: 4, mastered: 2,
      itemIds: ["1", "2", "3", "4"],
      // 故意不传 unmasteredIds
      children: [{ name: "离子方程式", total: 4, newCount: 0, weak: 2, steady: 0, mastered: 2, progress: 50, rate: 50, itemIds: ["1", "2", "3", "4"] }],
    });
    const rows = leavesOfCluster([tag]);
    expect(rows[0].total).toBe(4);   // 不是 8
  });
});
