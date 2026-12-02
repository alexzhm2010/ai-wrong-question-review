import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ensureFreshToken, getSession, setSession } from '@/lib/supabase/core';

function expiredSession(tokenPair = 'r1') {
    return {
        access_token: 'old-access',
        refresh_token: tokenPair,
        expires_at: Date.now() - 1000,
        token_type: 'bearer',
        user: { id: 'u1', email: 'admin@local.test', role: 'admin' },
    };
}

function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('会话刷新', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('并发调用只发起一次 refresh，其余复用同一结果', async () => {
        setSession(expiredSession());
        let calls = 0;
        vi.stubGlobal('fetch', vi.fn(async () => {
            calls += 1;
            await new Promise((r) => setTimeout(r, 20));
            return jsonResponse({ access_token: 'new-access', refresh_token: 'r2', expires_in: 3600 });
        }));

        const [a, b, c] = await Promise.all([
            ensureFreshToken(),
            ensureFreshToken(),
            ensureFreshToken(),
        ]);

        expect(calls).toBe(1);
        expect([a, b, c]).toEqual(['new-access', 'new-access', 'new-access']);
        expect(getSession()?.refresh_token).toBe('r2');
    });

    it('后到的请求拿到「已使用」的 400 时，沿用盘上已换好的新会话，不登出', async () => {
        setSession(expiredSession('r1'));
        vi.stubGlobal('fetch', vi.fn(async () => {
            // 模拟：另一个请求已经用 r1 换到了 r2
            setSession({ ...expiredSession('r2'), access_token: 'rotated-access', expires_at: Date.now() + 3600_000 });
            return jsonResponse({ message: 'Invalid Refresh Token: Already Used' }, 400);
        }));

        const token = await ensureFreshToken();

        expect(token).toBe('rotated-access');
        expect(getSession()).not.toBeNull();
    });

    it('弱网导致刷新请求抛错时保留会话，继续用旧 token（不退化成 anon key）', async () => {
        setSession(expiredSession());
        vi.stubGlobal('fetch', vi.fn(async () => {
            throw new TypeError('Failed to fetch');
        }));

        const token = await ensureFreshToken();

        // 旧 token 仍可用，避免 restRequest 退化成 anon key 导致 401
        expect(token).toBe('old-access');
        expect(getSession()?.refresh_token).toBe('r1');
    });

    it('refresh token 确实失效（401）时才清空会话', async () => {
        setSession(expiredSession());
        vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ message: 'invalid_grant' }, 401)));

        const token = await ensureFreshToken();

        expect(token).toBe('');
        expect(getSession()).toBeNull();
    });

    it('华为 ArkWeb：fetch 永久 pending 时硬超时兜底返回，绝不卡死单例锁', async () => {
        vi.useFakeTimers();
        try {
            setSession(expiredSession());
            // 模拟 ArkWeb：请求发出后既不 resolve 也不 reject（连 abort 都不生效）
            vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));

            let settled = false;
            const p = ensureFreshToken().then((v) => { settled = true; return v; });
            await Promise.resolve();

            // 9.5s 内不应 settle
            await vi.advanceTimersByTimeAsync(9_000);
            expect(settled).toBe(false);

            // 过了硬超时（8s + 1.5s）必须返回，释放锁
            await vi.advanceTimersByTimeAsync(1_000);
            const token = await p;
            // 超时按弱网降级：继续用旧 token，页面能带着有效会话加载数据
            expect(token).toBe('old-access');
            // 会话保留，未被误登出
            expect(getSession()?.refresh_token).toBe('r1');

            // 锁已释放：再次调用能重新发起，不会复用旧的 pending Promise
            const p2 = ensureFreshToken();
            expect(p2).not.toBe(p);
        } finally {
            vi.useRealTimers();
        }
    });
});
