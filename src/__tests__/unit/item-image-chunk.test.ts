/**
 * 大图分片上传契约（v1.31.9）。
 * 回归背景：华为 ArkWeb 对单次大 body（324KB base64）请求抛「Failed to fetch」，
 * PATCH 与 POST RPC 均失败；桌面/夸克(标准 Chromium)均成功。
 * 修复：单次 POST 失败后自动降级为分片上传，每片 4 万字符，服务端收齐拼接落库。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");

describe("大图分片上传", () => {
    const page = read("src/app/item/page.tsx");
    const route = read("src/lib/supabase/routes/error-items.ts");
    const migration = read("supabase/migrations/20261202_image_chunk_upload.sql");

    it("前端分片大小设为 4 万字符，远低于 ArkWeb 阈值", () => {
        expect(page).toContain("const CHUNK_CHARS = 40_000");
    });

    it("saveImageInChunks 逐片 POST 到 save-image-chunk，带 uploadId/seq/total/chunk", () => {
        const i = page.indexOf("const saveImageInChunks");
        const chunk = page.slice(i, i + 700);
        expect(chunk).toContain("save-image-chunk");
        expect(chunk).toContain("apiClient.post");
        expect(chunk).toContain("uploadId");
        expect(chunk).toContain("seq");
        expect(chunk).toContain("total");
        expect(chunk).toContain("chunk");
    });

    it("服务端注册 save-image-chunk action 并调用 save_error_image_chunk RPC", () => {
        expect(route).toContain('action === "save-image-chunk" && ctx.method === "POST"');
        const i = route.indexOf('action === "save-image-chunk"');
        const chunk = route.slice(i, i + 600);
        expect(chunk).toContain('"save_error_image_chunk"');
        expect(chunk).toContain('p_upload_id');
        expect(chunk).toContain('p_seq');
        expect(chunk).toContain('p_total');
        expect(chunk).toContain('p_chunk');
    });

    it("分片表有主键且启用 RLS，不开放直接读写", () => {
        expect(migration).toContain("primary key (\"uploadId\", seq)");
        expect(migration).toContain("enable row level security");
        expect(migration).not.toContain("create policy");
    });

    it("RPC 校验归属、收齐后按 seq 拼接落库并清理分片", () => {
        expect(migration).toContain("security definer");
        expect(migration).toContain("auth.uid()");
        expect(migration).toContain("v_app_uid is distinct from v_owner");
        expect(migration).toContain("string_agg(\"chunk\", '' order by seq)");
        expect(migration).toContain('"originalImageUrl" = v_full');
        expect(migration).toContain('delete from public."ImageUploadChunk" where "uploadId" = p_upload_id');
    });

    it("RPC 校验分片序号合法、拒绝空片", () => {
        expect(migration).toContain("p_seq >= p_total");
        expect(migration).toContain("'BAD_SEQ'");
        expect(migration).toContain("'EMPTY_CHUNK'");
    });
});
