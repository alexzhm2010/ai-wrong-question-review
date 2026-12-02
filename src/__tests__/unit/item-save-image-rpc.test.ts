/**
 * 图片保存 POST RPC 契约（v1.31.8）。
 * 回归背景：详情页编辑大图在华为 ArkWeb 上报「Failed to fetch」，日志确认
 * bridge 内部 PATCH 到 Supabase 的 fetch 抛网络层 TypeError；GET/POST 正常。
 * 修复：新增 save_error_image RPC，写图改走 POST /api/error-items/:id/save-image。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");

describe("图片保存改走 POST RPC", () => {
    const route = read("src/lib/supabase/routes/error-items.ts");
    const migration = read("supabase/migrations/20261202_save_error_image.sql");

    it("路由注册 save-image action，仅接受 POST", () => {
        expect(route).toContain('action === "save-image" && ctx.method === "POST"');
    });

    it("save-image 调用 save_error_image RPC 而非 PATCH", () => {
        const i = route.indexOf('action === "save-image"');
        const chunk = route.slice(i, i + 500);
        expect(chunk).toContain('rpc<');
        expect(chunk).toContain('"save_error_image"');
        expect(chunk).toContain('p_id: id');
        expect(chunk).toContain('p_image: image');
    });

    it("校验 image 必填，RPC 拒绝时返回错误", () => {
        const i = route.indexOf('action === "save-image"');
        const chunk = route.slice(i, i + 500);
        expect(chunk).toContain('image is required');
        expect(chunk).toContain('!result?.ok');
    });

    it("RPC 函数用 auth.uid() 反查应用用户校验归属，前端无法伪造 userId", () => {
        expect(migration).toContain("security definer");
        expect(migration).toContain("auth.uid()");
        expect(migration).toContain('"auth_user_id" = auth.uid()');
        expect(migration).toContain('v_app_uid is distinct from v_owner');
    });

    it("RPC 只更新 originalImageUrl 与 updatedAt，不碰其他字段", () => {
        expect(migration).toContain('"originalImageUrl" = p_image');
        expect(migration).toContain('"updatedAt" = now()');
    });
});
