/**
 * 气泡图组件级对账测试（真实挂载 + 点击展开）。
 * 复现线上截图场景：第 3 层分类 6 题（3 已掌握 / 3 未掌握），
 * 断言弹窗头部与第 4 级明细、打印按钮三处数字完全一致，不再翻倍。
 */
import { describe, it, expect, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { KnowledgeBubbleChart } from "@/components/stats/knowledge-bubble-chart";
import type { StatsDashboardData } from "@/types/api";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ids = ["1", "2", "3", "4", "5", "6"];
const unmastered = ["4", "5", "6"];

const tag = {
  name: "氧化还原反应",
  total: 6, newCount: 0, weak: 2, steady: 1, mastered: 3,
  progress: 50, rate: 50,
  itemIds: [...ids],
  unmasteredIds: [...unmastered],
  children: [
    {
      name: "氧化还原反应",
      total: 6, newCount: 0, weak: 2, steady: 1, mastered: 3,
      progress: 50, rate: 50,
      itemIds: [...ids],
      unmasteredIds: [...unmastered],
    },
  ],
};

const data = [{
  subject: "化学", total: 6, newCount: 0, weak: 2, steady: 1, mastered: 3,
  progress: 50, rate: 50, tags: [tag],
}] as unknown as StatsDashboardData["knowledgeMap"];

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

describe("KnowledgeBubbleChart 弹窗对账（真实渲染）", () => {
  it("点击气泡后：共 6 题 · 已掌握 3 · 未掌握 3，明细 6 题/会 3，打印 3 题", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<KnowledgeBubbleChart data={data} />);
    });

    // 点击第一个气泡组
    const bubble = container.querySelector("svg g.cursor-pointer") as SVGGElement;
    expect(bubble).toBeTruthy();
    act(() => {
      bubble.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const text = container.textContent || "";

    // 头部对账
    expect(text).toContain("共 6 题");
    expect(text).toContain("已掌握 3");
    expect(text).toContain("未掌握 3");
    // 第 4 级明细（不能出现 12 题 / 会 6）
    expect(text).not.toContain("12 题");
    expect(text).toContain("6 题");
    expect(text).toContain("会 3");
    // 打印按钮
    expect(text).toContain("打印全部未掌握");
    expect(text).toContain("3 题");
  });
});
