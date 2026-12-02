/**
 * 详情页编辑图片保存的失败防护契约（v1.31.5）。
 *
 * 回归背景：编辑整页拍照大图后保存报「保存失败」。写入层要做两件事：
 *   1) 大图 base64 写库单独放宽超时（默认 60s 在华为 WebView 上会 abort）；
 *   2) 失败时透出真实原因（超时/服务端/网络），而不是只弹通用文案。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");

describe("详情页编辑图片保存 - 超时与错误透出", () => {
    const page = read("src/app/item/page.tsx");

    it("图片写库单独设置 180s 超时，不共享默认 60s", () => {
        expect(page).toContain("{ timeout: 180_000 }");
    });

    it("saveOriginalImage 走 POST save-image RPC（绕开华为 ArkWeb 的 PATCH 失败）", () => {
        const chunk = page.slice(
            page.indexOf("const saveOriginalImage"),
            page.indexOf("// --- Question Handlers ---"),
        );
        expect(chunk).toContain("/api/error-items/${item.id}/save-image");
        expect(chunk).toContain("apiClient.post");
        expect(chunk).toContain("timeout: 180_000");
        expect(chunk).toContain("image: ref");
    });

    it("单次 POST 失败时自动降级分片上传（saveImageInChunks）", () => {
        const chunk = page.slice(
            page.indexOf("const saveOriginalImage"),
            page.indexOf("// --- Question Handlers ---"),
        );
        expect(chunk).toContain("catch (primaryErr)");
        expect(chunk).toContain("saveImageInChunks(item.id, ref)");
        expect(chunk).toContain("falling back to chunks");
    });

    it("catch 里按 ApiError 状态码区分超时与服务端错误", () => {
        expect(page).toContain("import { apiClient, ApiError }");
        expect(page).toContain("err instanceof ApiError");
        expect(page).toContain("图片较大，保存超时");
        expect(page).toContain("服务端错误(${err.status})");
    });

    it("仍保留编辑器打开以便重试（不在 catch 里关闭）", () => {
        const chunk = page.slice(page.indexOf("catch (err)"), page.indexOf("} finally"));
        expect(chunk).not.toContain("setImageEdit(null)");
    });

    it("失败时静默上报真实错误体到 frontend_logs（含版本/状态/体积/UA）", () => {
        expect(page).toContain("import { frontendLogger }");
        expect(page).toContain('frontendLogger.error("item/image-save"');
        // 从上报调用点往后取固定长度，避免依赖 } finally 的全文首个匹配
        const chunk = page.slice(page.indexOf('frontendLogger.error("item/image-save"'), page.indexOf('frontendLogger.error("item/image-save"') + 900);
        expect(chunk).toContain("appVer");
        expect(chunk).toContain("status:");
        expect(chunk).toContain("responseBody");
        expect(chunk).toContain("dlSize");
        expect(chunk).toContain("ua:");
    });

    it("无条件序列化完整 err.data（对象/字符串都覆盖），不再只取 message", () => {
        const chunk = page.slice(page.indexOf("const dataMsg"), page.indexOf("const dataMsg") + 1200);
        expect(chunk).toContain("JSON.stringify(err.data)");
        expect(chunk).toContain("typeof err.data === \"string\"");
    });
});
