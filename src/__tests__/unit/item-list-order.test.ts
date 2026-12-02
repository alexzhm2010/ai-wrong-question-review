/**
 * 错题本列表排序契约：按导入时间（createdAt）倒序，越新越靠前。
 *
 * 背景：同批导入的题目 createdAt 精确到同一毫秒，单靠 createdAt.desc 无法稳定
 * 区分先后，用户看到「没按导入时间排」。服务端列表查询追加 id.desc 次级键
 * （cuid 编码创建先后，后入库 id 更大 → 排更前），让排序稳定。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
    restJson: vi.fn(),
    restJsonPage: vi.fn(),
    requireUser: vi.fn(),
    getTagIndex: vi.fn(),
    getTagsByIds: vi.fn(),
}));

vi.mock('@/lib/supabase/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/supabase/core')>();
    return {
        ...actual,
        restJson: mocks.restJson,
        restJsonPage: mocks.restJsonPage,
        requireUser: mocks.requireUser,
        nowIso: () => '2026-01-01T00:00:00.000Z',
    };
});

vi.mock('@/lib/supabase/routes/shared', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/supabase/routes/shared')>();
    return {
        ...actual,
        attachRelations: async (x: any) => x,
        getTagIndex: mocks.getTagIndex,
        getTagsByIds: mocks.getTagsByIds,
    };
});

import { ERROR_ITEM_HANDLERS } from '@/lib/supabase/routes/error-items';
import type { RouteContext } from '@/lib/supabase/http';

function ctx(parts: string[], query: URLSearchParams): RouteContext {
    return {
        method: 'GET',
        path: '/api/' + parts.join('/'),
        parts,
        query,
        body: null,
    } as RouteContext;
}

async function call(context: RouteContext) {
    for (const handler of ERROR_ITEM_HANDLERS) {
        const res = await handler(context);
        if (res) return res;
    }
    throw new Error('no handler matched');
}

beforeEach(() => {
    mocks.restJson.mockReset();
    mocks.restJsonPage.mockReset();
    mocks.requireUser.mockReset();
    mocks.getTagIndex.mockReset();
    mocks.getTagsByIds.mockReset();
    mocks.requireUser.mockResolvedValue({ id: 'user-1', role: 'user' });
    mocks.restJson.mockResolvedValue([]);
    mocks.getTagIndex.mockResolvedValue([]);
    mocks.getTagsByIds.mockResolvedValue([]);
    mocks.restJsonPage.mockResolvedValue({ data: [], total: 0 });
});

describe('错题本列表排序：导入时间倒序', () => {
    it('主列表查询 order 同时含 createdAt.desc 与 id.desc', async () => {
        await call(ctx(['error-items', 'list'], new URLSearchParams('page=1&pageSize=10')));
        expect(mocks.restJsonPage).toHaveBeenCalled();
        const path = String(mocks.restJsonPage.mock.calls[0][0]);
        expect(path).toContain('order=createdAt.desc%2Cid.desc');
    });

    it('兼容 GET /api/error-items 也用同样的稳定排序', async () => {
        await call(ctx(['error-items'], new URLSearchParams()));
        expect(mocks.restJson).toHaveBeenCalled();
        const paths = mocks.restJson.mock.calls.map((c: any[]) => String(c[0]));
        const listPath = paths.find((p: string) => p.startsWith('/ErrorItem'));
        expect(listPath).toContain('order=createdAt.desc,id.desc');
    });
});
