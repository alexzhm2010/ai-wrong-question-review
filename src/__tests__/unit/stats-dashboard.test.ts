/**
 * 统计中心聚合接口契约测试。
 * 核心断言：掌握口径统一 correctStreak>=1（答对就算会）；归档题完全排除；
 * 从没做过 = 无 lastResult；薄弱知识点只统计出现≥2次的；周报按自然周。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  restJson: vi.fn(),
}));

vi.mock("@/lib/supabase/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/core")>();
  return { ...actual, restJson: mocks.restJson };
});

import { STATS_DASHBOARD_HANDLERS } from "@/lib/supabase/routes/stats-dashboard";
import type { RouteContext } from "@/lib/supabase/http";

function ctx(): RouteContext {
  return {
    method: "GET",
    path: "/api/stats/dashboard",
    parts: ["stats", "dashboard"],
    query: new URLSearchParams(),
    body: null,
  } as RouteContext;
}

/** 按路径前缀喂不同的表数据 */
function feed(opts: {
  items?: any[];
  subjects?: any[];
  links?: any[];
  tags?: any[];
  papers?: any[];
  examItems?: any[];
}) {
  mocks.restJson.mockImplementation((path: string) => {
    const p = String(path ?? "");
    if (p.includes("/ErrorItem?")) return Promise.resolve(opts.items || []);
    if (p.includes("/Subject?")) return Promise.resolve(opts.subjects || []);
    if (p.includes("/_ErrorItemToKnowledgeTag")) return Promise.resolve(opts.links || []);
    if (p.includes("/KnowledgeTag?")) return Promise.resolve(opts.tags || []);
    if (p.includes("/ExamPaper?")) return Promise.resolve(opts.papers || []);
    if (p.includes("/ExamPaperItem?")) return Promise.resolve(opts.examItems || []);
    return Promise.resolve([]);
  });
}

async function run() {
  for (const h of STATS_DASHBOARD_HANDLERS) {
    const res = await h(ctx());
    if (res) return res;
  }
  throw new Error("no handler");
}

beforeEach(() => mocks.restJson.mockReset());

describe("stats/dashboard 聚合", () => {
  it("掌握口径用 correctStreak>=1（答对就算会），归档题完全排除", async () => {
    const now = new Date().toISOString();
    feed({
      items: [
        { id: "a", correctStreak: 2, wrongCount: 1, lastResult: "correct", lastAttemptAt: now }, // 掌握
        { id: "b", correctStreak: 1, wrongCount: 1, lastResult: "correct", lastAttemptAt: now }, // 掌握（对一次就算会）
        { id: "c", correctStreak: 0, wrongCount: 3, lastResult: "wrong", lastAttemptAt: now },   // 待攻克
        { id: "d", correctStreak: 0, wrongCount: 0, lastResult: null },                          // 未开始
        { id: "e", masteryLevel: 3, correctStreak: 0, wrongCount: 5, lastResult: "wrong" },       // 归档
      ],
    });
    const res = await run();
    const body = await res.json();
    expect(body.overview.total).toBe(5);       // 归档也算在总数
    expect(body.overview.archived).toBe(1);
    expect(body.overview.active).toBe(4);      // 参与统计的 4 道
    expect(body.overview.mastered).toBe(2);    // a、b 都答对过
    expect(body.overview.neverDone).toBe(1);   // 只有 d
    expect(body.overview.wrongNotFixed).toBe(1); // 只有 c（错≥1 且尚未答对；a/b 已掌握排除）
  });

  it("掌握率分母排除未开始与归档", async () => {
    feed({
      items: [
        { id: "a", correctStreak: 2, lastResult: "correct" },
        { id: "b", correctStreak: 0, wrongCount: 1, lastResult: "wrong" },
        { id: "c", lastResult: null }, // 未开始
      ],
    });
    const body = await (await run()).json();
    // 分母 = active(3) - neverDone(1) = 2，掌握 1 → 50%
    expect(body.overview.masteryRate).toBe(50);
  });

  it("薄弱知识点只统计出现≥2次的，且按掌握率升序", async () => {
    const tags = [
      { id: "t1", name: "惯性", subject: "physics" },
      { id: "t2", name: "重力", subject: "physics" },
    ];
    feed({
      items: [
        { id: "a", correctStreak: 0, wrongCount: 1, lastResult: "wrong" },
        { id: "b", correctStreak: 0, wrongCount: 1, lastResult: "wrong" },
        { id: "c", correctStreak: 2, lastResult: "correct" },
        { id: "d", knowledgePoints: JSON.stringify(["仅一次"]), lastResult: "correct" }, // 只出现1次，不统计
      ],
      links: [
        { A: "a", B: "t1" }, { A: "b", B: "t1" }, // 惯性 2 道，0 掌握
        { A: "c", B: "t2" },                        // 重力 1 道 → 被过滤
      ],
      tags,
    });
    const body = await (await run()).json();
    const names = body.blindspot.weakTags.map((t: any) => t.name);
    expect(names).toContain("惯性");
    expect(names).not.toContain("重力");
    expect(names).not.toContain("仅一次");
    // 惯性两道都是「错过没翻盘」→ weak=2，四档其余为 0，进度 0
    const inertia = body.blindspot.weakTags.find((t: any) => t.name === "惯性");
    expect(inertia.weak).toBe(2);
    expect(inertia.steady).toBe(0);
    expect(inertia.mastered).toBe(0);
    expect(inertia.newCount).toBe(0);
    expect(inertia.progress).toBe(0);
  });

  it("知识点地图四档互斥且总和=total，会过又忘了不计入掌握进度", async () => {
    const tags = [{ id: "t1", name: "摩擦力", subject: "physics" }];
    feed({
      items: [
        { id: "new", lastResult: null },                                        // new
        { id: "weak", wrongCount: 2, lastResult: "wrong" },                     // weak（从没答对过）
        { id: "steady", correctCount: 1, wrongCount: 1, lastResult: "wrong" },  // steady（会过又忘了）
        { id: "done", correctStreak: 1, lastResult: "correct" },                // mastered（对一次就算会）
      ],
      links: tags.flatMap((t) => ["new", "weak", "steady", "done"].map((id) => ({ A: id, B: t.id }))),
      tags,
    });
    const body = await (await run()).json();
    const grp = body.knowledgeMap.find((g: any) => g.subject.includes("物理"));
    expect(grp).toBeDefined();
    const tag = grp.tags.find((t: any) => t.name === "摩擦力");
    expect(tag).toBeDefined();
    expect(tag.total).toBe(4);
    expect(tag.newCount + tag.weak + tag.steady + tag.mastered).toBe(4);
    expect(tag.newCount).toBe(1);
    expect(tag.weak).toBe(1);
    expect(tag.steady).toBe(1);
    expect(tag.mastered).toBe(1);
    // 进度只算当前已掌握 = 1/4 = 25%；「会过又忘了」退步了，不计进度
    expect(tag.progress).toBe(25);
    expect(tag.rate).toBe(25);
    // 修复 6 vs 17：tag 携带精确题目 id，数量与 total 一致，点击直达专项卷不再靠 tag 模糊匹配
    expect(tag.itemIds).toHaveLength(4);
    expect(tag.itemIds).toEqual(expect.arrayContaining(["new", "weak", "steady", "done"]));
  });

  it("知识点的 itemIds 排除归档题，保证气泡显示数=点进去的题数", async () => {
    const tags = [{ id: "t1", name: "氧化还原反应", subject: "chemistry" }];
    feed({
      items: [
        { id: "a", correctStreak: 1, lastResult: "correct" },     // 活跃
        { id: "b", wrongCount: 2, lastResult: "wrong" },          // 活跃
        { id: "c", masteryLevel: 3, correctStreak: 1, lastResult: "correct" }, // 归档
      ],
      links: tags.flatMap((t) => ["a", "b", "c"].map((id) => ({ A: id, B: t.id }))),
      tags,
    });
    const body = await (await run()).json();
    const grp = body.knowledgeMap.find((g: any) => g.subject.includes("化学"));
    const tag = grp.tags.find((t: any) => t.name === "氧化还原反应");
    expect(tag.total).toBe(2);           // 归档题 c 不计入
    expect(tag.itemIds).toHaveLength(2);
    expect(tag.itemIds).toEqual(expect.arrayContaining(["a", "b"]));
    expect(tag.itemIds).not.toContain("c");
  });

  it("薄弱知识点按掌握率升序（最不会的在前），且带 unmastered / unmasteredIds", async () => {
    // 电学 10 题对 8 题 → 掌握率 80%、未掌握 2；光学 2 题对 1 题 → 掌握率 50%、未掌握 1。
    // 旧规则按未掌握数会把电学排前；新规则按掌握率升序，光学（50%）必须排前。
    const tags = [
      { id: "t1", name: "电学", subject: "physics" },
      { id: "t2", name: "光学", subject: "physics" },
    ];
    const aItems = Array.from({ length: 10 }, (_, i) => ({
      id: `a${i + 1}`,
      ...(i < 8 ? { correctStreak: 1, lastResult: "correct" } : { wrongCount: 1, lastResult: "wrong" }),
    }));
    feed({
      items: [...aItems, { id: "b1", correctStreak: 1, lastResult: "correct" }, { id: "b2", wrongCount: 1, lastResult: "wrong" }],
      links: tags.flatMap((t) => (t.id === "t1" ? aItems.map((i) => i.id) : ["b1", "b2"]).map((id) => ({ A: id, B: t.id }))),
      tags,
    });
    const body = await (await run()).json();
    const list = body.blindspot.weakTags;
    expect(list[0].name).toBe("光学");          // 掌握率 50% 最低，排最前
    expect(list[0].rate).toBe(50);
    expect(list[0].unmastered).toBe(1);
    expect(list[0].unmasteredIds).toEqual(["b2"]);
    expect(list[1].name).toBe("电学");          // 掌握率 80%，虽未掌握数更多仍排后
    expect(list[1].rate).toBe(80);
    expect(list[1].unmastered).toBe(2);
    expect(list[1].unmasteredIds).toHaveLength(2);
  });

  it("盲点诊断不再返回已下线的两个模块字段", async () => {
    feed({ items: [{ id: "a", lastResult: null }] });
    const body = await (await run()).json();
    expect(body.blindspot.neverDoneBySubject).toBeUndefined();
    expect(body.blindspot.wrongNotFixed).toBeUndefined();
  });

  it("盲点诊断返回归档操作所需 id：masteredIds 排除归档、archivedIds 只含归档", async () => {
    feed({
      items: [
        { id: "m1", correctStreak: 1, lastResult: "correct", masteryLevel: 2 },
        { id: "m2", correctStreak: 2, lastResult: "correct", masteryLevel: 2 },
        { id: "w1", correctStreak: 0, wrongCount: 1, lastResult: "wrong", masteryLevel: 0 },
        { id: "ar1", correctStreak: 3, lastResult: "correct", masteryLevel: 3 },
      ],
    });
    const body = await (await run()).json();
    expect(body.blindspot.masteredIds.sort()).toEqual(["m1", "m2"]);
    expect(body.blindspot.archivedIds).toEqual(["ar1"]);
  });

  it("气泡按第 3 层分类聚合，children 保留第 4 级知识点明细", async () => {
    // 标签树：第2层「力学」(c1) → 第3层「牛顿运动」(cat1) → 第4级叶子「惯性」(leaf1)/「摩擦力」(leaf2)
    const tags = [
      { id: "c1", name: "力学", subject: "physics", parentId: null },
      { id: "cat1", name: "牛顿运动", subject: "physics", parentId: "c1" },
      { id: "leaf1", name: "惯性", subject: "physics", parentId: "cat1" },
      { id: "leaf2", name: "摩擦力", subject: "physics", parentId: "cat1" },
    ];
    feed({
      items: [
        { id: "i1", subjectId: "s1", correctStreak: 1, lastResult: "correct" }, // 惯性：掌握
        { id: "i2", subjectId: "s1", wrongCount: 2, lastResult: "wrong" },      // 惯性：待攻克
        { id: "i3", subjectId: "s1", correctStreak: 1, lastResult: "correct" }, // 摩擦力：掌握
      ],
      subjects: [{ id: "s1", name: "物理" }],
      links: [
        { A: "i1", B: "leaf1" }, { A: "i2", B: "leaf1" }, { A: "i3", B: "leaf2" },
      ],
      tags,
    });
    const body = await (await run()).json();
    const grp = body.knowledgeMap.find((g: any) => g.subject.includes("物理"));
    expect(grp).toBeDefined();
    // 气泡是第 3 层分类，不是第 4 级叶子
    const cat = grp.tags.find((t: any) => t.name === "牛顿运动");
    expect(cat).toBeDefined();
    expect(grp.tags.some((t: any) => t.name === "惯性")).toBe(false);
    // 分类层：3 题，2 掌握 1 待攻克，掌握率 2/3≈66.7，覆盖度 100%
    expect(cat.total).toBe(3);
    expect(cat.mastered).toBe(2);
    expect(cat.weak).toBe(1);
    expect(cat.progress).toBe(66.7);
    expect(cat.itemIds).toEqual(expect.arrayContaining(["i1", "i2", "i3"]));
    // children：第 4 级明细
    expect(cat.children).toHaveLength(2);
    const inertia = cat.children.find((c: any) => c.name === "惯性");
    const friction = cat.children.find((c: any) => c.name === "摩擦力");
    expect(inertia.total).toBe(2);
    expect(inertia.mastered).toBe(1);
    expect(inertia.weak).toBe(1);
    expect(friction.total).toBe(1);
    expect(friction.mastered).toBe(1);
    expect(friction.itemIds).toEqual(["i3"]);
  });

  it("周报字段齐全，周报自然周边界正确", async () => {
    feed({ items: [] });
    const body = await (await run()).json();
    expect(body.weeklyReport).toMatchObject({
      papersSubmitted: 0,
      questionsAnswered: 0,
      correct: 0,
      wrong: 0,
      blank: 0,
      accuracy: 0,
      weakTop3: [],
    });
    // 自然周：周一 ~ 周日，跨度为 6 天
    const s = Date.parse(body.weeklyReport.weekStart);
    const e = Date.parse(body.weeklyReport.weekEnd);
    expect(Math.round((e - s) / 86_400_000)).toBe(6);
  });

  it("周报按学科拆分本周作答，正确率与卷子数各自统计", async () => {
    const now = new Date().toISOString();
    feed({
      items: [
        { id: "a", subjectId: "s1", correctStreak: 1, lastResult: "correct", lastAttemptAt: now },
        { id: "b", subjectId: "s1", wrongCount: 1, lastResult: "wrong", lastAttemptAt: now },
        { id: "c", subjectId: "s2", wrongCount: 1, lastResult: "wrong", lastAttemptAt: now },
      ],
      subjects: [{ id: "s1", name: "数学" }, { id: "s2", name: "物理" }],
      examItems: [
        { paperCode: "P1", errorItemId: "a", verdict: "correct", judgedAt: now },
        { paperCode: "P1", errorItemId: "b", verdict: "wrong", judgedAt: now },
        { paperCode: "P2", errorItemId: "c", verdict: "blank", judgedAt: now },
      ],
    });
    const body = await (await run()).json();
    const by = body.weeklyReport.bySubject;
    const math = by.find((x: any) => x.subject === "数学");
    const phys = by.find((x: any) => x.subject === "物理");
    expect(math).toMatchObject({
      questionsAnswered: 2, correct: 1, wrong: 1, blank: 0, accuracy: 50, papers: 1, newMastered: 1,
    });
    expect(phys).toMatchObject({
      questionsAnswered: 1, correct: 0, wrong: 0, blank: 1, accuracy: 0, papers: 1, newMastered: 0,
    });
    // 作答题数多的学科排前面
    expect(by[0].subject).toBe("数学");
  });
});
