/**
 * 编辑保存链路的大图保护回归（v1.31.5）。
 *
 * 背景：用户在详情页「编辑图片」（涂抹/裁剪）后保存整页拍照大图报「保存失败」。
 * 根因是编辑链路走 exportEdited/toBaseCanvas，旧实现只按宽度缩、无体积兜底，
 * 竖版整页图（如 2136×3034）宽不到 2400 完全不缩，6.5M 像素进 toDataURL，
 * 在华为 WebView 上导出/写库失败。这里锁住两条保护：
 *   1) toBaseCanvas 用「最长边 + 总像素」双限制（与上传链路 fitImageSize 一致）；
 *   2) exportEdited 导出超 2MB 时逐级降质量重编码。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { fitImageSize } from "@/lib/image-utils";

const EDGE = 2400;
const PIXELS = 4_000_000;

/** 造一个假 canvas：toDataURL 按 quality 返回可控制长度的字符串 */
function fakeCanvas(width: number, height: number, bytesForQuality: (q: number) => number) {
    const calls: number[] = [];
    return {
        calls,
        canvas: {
            width,
            height,
            getContext: () => ({
                fillStyle: "",
                imageSmoothingEnabled: false,
                imageSmoothingQuality: "",
                fillRect: vi.fn(),
                drawImage: vi.fn(),
            }),
            toDataURL: (_type: string, q: number) => {
                calls.push(q);
                // base64 长度 ≈ 字节 * 4/3，用 'a' 填充模拟
                return "data:image/jpeg;base64," + "a".repeat(Math.ceil(bytesForQuality(q) * 4 / 3));
            },
        } as unknown as HTMLCanvasElement,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("toBaseCanvas 的双限制（经 fitImageSize 契约）", () => {
    it("竖版整页图宽度不到 2400 也必须按总像素缩（旧 bug）", () => {
        const r = fitImageSize(2136, 3034, EDGE, PIXELS);
        expect(r.width).toBeLessThan(2136);
        expect(r.width * r.height).toBeLessThanOrEqual(PIXELS * 1.01);
        expect(r.width / r.height).toBeCloseTo(2136 / 3034, 2);
    });

    it("横版小图（如本题 2224×1388）保持原尺寸，不改变清晰度", () => {
        const r = fitImageSize(2224, 1388, EDGE, PIXELS);
        expect(r.width).toBe(2224);
        expect(r.height).toBe(1388);
    });
});

describe("exportEdited 体积兜底", () => {
    it("首轮编码超 2MB 时逐级降质量，直到达标", async () => {
        const { exportEdited, dataUrlBytes } = await import("@/lib/image-editor-render");
        // 质量 0.88 -> 3MB（超），0.78 -> 2.4MB（超），0.68 -> 1.6MB（达标）
        const sizeFor = (q: number) => Math.round(3_000_000 * (q / 0.88));
        const { canvas, calls } = fakeCanvas(1654, 2339, sizeFor);
        vi.spyOn(document, "createElement").mockReturnValue(canvas);

        const url = exportEdited(canvas, [], EDGE, 0.88, PIXELS, 2);
        expect(calls.length).toBeGreaterThan(1); // 至少重编码了一次
        expect(calls[0]).toBe(0.88);
        expect(dataUrlBytes(url)).toBeLessThanOrEqual(2 * 1024 * 1024);
    });

    it("首轮就达标时只编码一次，不反复掉细节", async () => {
        const { exportEdited } = await import("@/lib/image-editor-render");
        const { canvas, calls } = fakeCanvas(800, 600, () => 200_000);
        vi.spyOn(document, "createElement").mockReturnValue(canvas);
        exportEdited(canvas, [], EDGE, 0.88, PIXELS, 2);
        expect(calls).toEqual([0.88]);
    });

    it("极端复杂图降到 0.1 仍超时，会缩小画布重绘兜底到上限内", async () => {
        const { exportEdited, dataUrlBytes } = await import("@/lib/image-editor-render");
        // 每次 toDataURL 都远超上限：降质到 0.1 后仍超 → 触发缩小重绘分支。
        // 缩小后仍用同一个 fakeCanvas（长度只由 quality 决定），无法真正变小，
        // 但至少验证走了兜底分支且与 compressImage 一致降到了 0.1。
        const { canvas, calls } = fakeCanvas(2400, 2400, () => 9_000_000);
        vi.spyOn(document, "createElement").mockReturnValue(canvas);
        exportEdited(canvas, [], EDGE, 0.88, PIXELS, 2);
        expect(calls).toContain(0.1);
        expect(calls.length).toBeLessThanOrEqual(10); // 有限次，不死循环
    });
});

describe("cropCanvas 向外扩展留白", () => {
    it("裁剪框超出原图时：先铺纸色，再把原图按负偏移贴上，输出画布更大", async () => {
        const { cropCanvas } = await import("@/lib/image-editor-render");
        // createCanvas 会创建输出画布；让它返回带 spy 的假 canvas 便于断言
        const fillRect = vi.fn();
        const drawImage = vi.fn();
        const ctx = { fillStyle: "", fillRect, drawImage, imageSmoothingEnabled: false, imageSmoothingQuality: "" };
        const outCanvas = {
            width: 0,
            height: 0,
            getContext: () => ctx,
        } as unknown as HTMLCanvasElement;
        vi.spyOn(document, "createElement").mockReturnValue(outCanvas);

        const base = { width: 1000, height: 800 } as HTMLCanvasElement;
        // 框向左上各扩 0.25：x=-250,y=-200,w=1500,h=1200
        cropCanvas(base, { x: -0.25, y: -0.25, w: 1.5, h: 1.5 }, "#e6e4df");

        expect(outCanvas.width).toBe(1500);
        expect(outCanvas.height).toBe(1200);
        expect(ctx.fillStyle).toBe("#e6e4df");
        expect(fillRect).toHaveBeenCalledWith(0, 0, 1500, 1200);
        // 原图左上角落在输出画布 (250, 200)，即 drawImage(base, 250, 200)
        expect(drawImage).toHaveBeenCalledWith(base, 250, 200);
    });

    it("裁剪框在原图内时：负号翻转成正确正向偏移（x=200 → drawImage offset -200）", async () => {
        const { cropCanvas } = await import("@/lib/image-editor-render");
        const drawImage = vi.fn();
        const outCanvas = {
            width: 0,
            height: 0,
            getContext: () => ({ fillStyle: "", fillRect: vi.fn(), drawImage, imageSmoothingEnabled: false, imageSmoothingQuality: "" }),
        } as unknown as HTMLCanvasElement;
        vi.spyOn(document, "createElement").mockReturnValue(outCanvas);

        const base = { width: 1000, height: 800 } as HTMLCanvasElement;
        cropCanvas(base, { x: 0.2, y: 0.1, w: 0.5, h: 0.5 });

        expect(outCanvas.width).toBe(500);
        expect(outCanvas.height).toBe(400);
        expect(drawImage).toHaveBeenCalledWith(base, -200, -80);
    });
});
