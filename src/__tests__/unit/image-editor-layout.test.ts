/**
 * 编辑器裁剪框 / 搬移选区的对齐回归（v1.32.3）。
 *
 * 背景：画布容器 #box 带 px-2/pb-2 内边距。旧版 paint 用 box.clientWidth
 * （含 padding）算缩放，算出的 stage 宽度超过 flex 内容区，stage 作为 flex item
 * 被压缩，而 canvas 是 absolute 定位不跟着压缩——overlay（百分比基于压缩后的
 * stage）与 canvas 错位，裁剪框右边缘、搬移选区左边缘各缩进一截。
 *
 * 修复：缩放基准改读 stage.parentElement（flex 容器）的内容尺寸，让 stage
 * 不再被压缩、overlay 与 canvas 共用同一基准。
 *
 * flex 压缩是真实浏览器布局行为，jsdom 不复现，这里用源码断言锁住关键约束，
 * 真实浏览器的像素级前后对比见本次改动的验证记录。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(
    resolve(__dirname, "../../components/image-editor.tsx"),
    "utf-8",
);

describe("编辑器画布缩放基准（对齐裁剪框 / 搬移选区）", () => {
    it("缩放基准读 stage 父元素(flex 容器)的内容尺寸，而非含 padding 的 box.clientWidth", () => {
        expect(source).toMatch(/const flexBox = stage\.parentElement/);
        expect(source).toMatch(/const cw = flexBox \? flexBox\.clientWidth : box\.clientWidth/);
        expect(source).toMatch(/const ch = flexBox \? flexBox\.clientHeight : box\.clientHeight/);
    });

    it("不再直接用 box.clientWidth/clientHeight 作为 scale 的分子", () => {
        const scaleLine = source.split("\n").find((l) => l.includes("const scale = Math.min"));
        expect(scaleLine).toBeDefined();
        expect(scaleLine).toContain("cw /");
        expect(scaleLine).toContain("ch /");
        expect(scaleLine).not.toContain("box.clientWidth");
        expect(scaleLine).not.toContain("box.clientHeight");
    });
});
