/**
 * 盲点诊断归档卡片测试（真实挂载）。
 * 原「掌握度」页的批量归档能力迁入后，按钮数量必须来自 dashboard 的 id 列表。
 */
import { describe, it, expect, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { BlindspotPanel } from "@/components/stats/blindspot-panel";
import type { StatsDashboardData } from "@/types/api";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const data = {
  weakTags: [],
  dueToday: 0,
  cooldown: 0,
  masteredIds: ["m1", "m2", "m3"],
  archivedIds: ["a1", "a2"],
} as unknown as StatsDashboardData["blindspot"];

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

describe("BlindspotPanel 归档卡片（真实渲染）", () => {
  it("展示归档已掌握与取消归档全部，数量与传入 id 一致", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<BlindspotPanel data={data} />);
    });

    const text = container.textContent || "";
    expect(text).toContain("掌握题归档");
    expect(text).toContain("归档已掌握 3 道");
    expect(text).toContain("取消归档全部 2 道");
  });

  it("每个知识点展示四档具体题数 + 掌握率百分比，且不再显示「未掌握 n/n」", () => {
    const withTag = {
      ...data,
      weakTags: [{
        name: "匀变速直线运动", subject: "physics", subjectLabel: "物理",
        total: 12, newCount: 3, weak: 5, steady: 2, mastered: 2,
        unmastered: 10, progress: 17, rate: 17, itemIds: [], unmasteredIds: ["x"],
      }],
    } as unknown as StatsDashboardData["blindspot"];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<BlindspotPanel data={withTag} />);
    });

    const text = container.textContent || "";
    // 四档数量逐一可见
    expect(text).toContain("已掌握 2");
    expect(text).toContain("会过又忘 2");
    expect(text).toContain("做错没对 5");
    expect(text).toContain("还没做 3");
    expect(text).toContain("共 12 题");
    // 掌握率百分比保留
    expect(text).toContain("掌握率 17%");
    // 旧文案已移除
    expect(text).not.toContain("未掌握 10/12");
  });

  it("没有已掌握或归档题时不显示归档卡片", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<BlindspotPanel data={{ ...data, masteredIds: [], archivedIds: [] }} />);
    });

    expect(container.textContent || "").not.toContain("掌握题归档");
  });

  it("薄弱榜先展示前 10 个，点「下面 N 条」按钮才追加，每次 10 条", () => {
    const tags = Array.from({ length: 25 }, (_, i) => ({
      name: `知识点${i + 1}`, subject: "math", subjectLabel: "数学",
      total: 4, newCount: 1, weak: 1, steady: 1, mastered: 1,
      unmastered: 3, progress: 25, rate: 25, itemIds: [], unmasteredIds: [],
    }));
    const withMany = { ...data, weakTags: tags } as unknown as StatsDashboardData["blindspot"];

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<BlindspotPanel data={withMany} />);
    });

    const rows = () => container!.querySelectorAll("ol > li").length;
    const moreBtn = () => Array.from(container!.querySelectorAll("button")).find((b) => /^下面 \d+ 条$/.test(b.textContent || "")) as HTMLButtonElement | undefined;

    expect(rows()).toBe(10);
    expect(container!.textContent || "").toContain("当前展示掌握度最差的前 10 个");
    expect(moreBtn()?.textContent).toBe("下面 10 条");

    act(() => { moreBtn()!.click(); });
    expect(rows()).toBe(20);
    expect(moreBtn()?.textContent).toBe("下面 5 条");  // 25-20，不足 10 显示实际数

    act(() => { moreBtn()!.click(); });
    expect(rows()).toBe(25);
    expect(moreBtn()).toBeUndefined();                  // 全部展示完按钮消失
    expect(container!.textContent || "").toContain("已展示全部 25 个达标知识点");
  });
});
