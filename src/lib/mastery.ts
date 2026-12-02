/**
 * 掌握度分层与知识点聚合。
 *
 * 用两个可解释的信号：**熟练度分 correctStreak** + **是否曾答对 correctCount**。
 * - 答对 +1，答错退一步（-1，下限 0）；熟练度 ≥1 即算「已掌握」（答对就算会）。
 * - 曾答对过（correctCount≥1）但当前熟练度已退回 0 →「会过又忘了」，需要重新巩固。
 *   这比旧的「错一次立刻归零」温和：错了退一步而不是清零，但确实退步了会被识别出来。
 */

export type MasteryBand = "mastered" | "steady" | "weak" | "new";

/** 归档 = 手动确认已掌握、不再进日常复习；用 masteryLevel=3 表示，不额外加列 */
export const ARCHIVED_LEVEL = 3;

export interface MasteryLike {
    wrongCount?: number | null;
    correctCount?: number | null;
    correctStreak?: number | null;
    masteryLevel?: number | null;
}

export const BAND_ORDER: MasteryBand[] = ["mastered", "steady", "weak", "new"];

export const BAND_META: Record<MasteryBand, { label: string; hint: string; color: string; ring: string }> = {
    mastered: {
        label: "已掌握",
        hint: "答对过，当前熟练度 ≥1",
        color: "#16a34a",
        ring: "bg-green-50 text-green-700 border-green-200",
    },
    steady: {
        label: "会过又忘了",
        hint: "曾答对过，后来答错退回来了",
        color: "#2563eb",
        ring: "bg-blue-50 text-blue-700 border-blue-200",
    },
    weak: {
        label: "待攻克",
        hint: "答错过，还没答对过",
        color: "#dc2626",
        ring: "bg-red-50 text-red-700 border-red-200",
    },
    new: {
        label: "未开始",
        hint: "入库后一次都没做过",
        color: "#94a3b8",
        ring: "bg-slate-50 text-slate-600 border-slate-200",
    },
};

export function isArchived(item: MasteryLike): boolean {
    return Number(item.masteryLevel || 0) >= ARCHIVED_LEVEL;
}

/**
 * 「完全掌握」按钮点击后要写入的 masteryLevel。
 * 未归档 → 写入 ARCHIVED_LEVEL(3)，与批改页 verdict=mastered 完全一致，题目真正不再进复习；
 * 已归档 → 写回 0，恢复进入复习。
 * 旧的详情页按钮写 level=1 只是筛选标记、达不到归档阈值，属于假掌握，已废弃。
 */
export function toggleArchiveLevel(item: MasteryLike): number {
    return isArchived(item) ? 0 : ARCHIVED_LEVEL;
}

export function bandOf(item: MasteryLike): MasteryBand {
    const streak = Number(item.correctStreak || 0);
    const correct = Number(item.correctCount || 0);
    const attempts = Number(item.wrongCount || 0) + correct;
    if (streak >= 1) return "mastered";       // 答对就算会，不要求连对 2 次
    if (attempts === 0) return "new";
    if (correct > 0) return "steady";          // 曾答对过，熟练度又退回 0 = 会过又忘了
    return "weak";                             // 做过但从没答对过
}

export interface MasterySummary {
    total: number;
    archived: number;
    bands: Record<MasteryBand, number>;
    /** 已掌握 / (总数 - 未开始 - 归档)，分母为 0 时记 0 */
    masteryRate: number;
    /** 平均每题错过几次：>1 说明错题在反复犯 */
    avgWrong: number;
}

export function summarizeMastery(items: MasteryLike[]): MasterySummary {
    const bands: Record<MasteryBand, number> = { mastered: 0, steady: 0, weak: 0, new: 0 };
    let archived = 0;
    let wrongSum = 0;
    for (const item of items) {
        if (isArchived(item)) {
            archived++;
            continue;
        }
        bands[bandOf(item)]++;
        wrongSum += Number(item.wrongCount || 0);
    }
    const active = items.length - archived;
    const denominator = active - bands.new;
    const masteryRate = denominator > 0 ? bands.mastered / denominator : 0;
    return {
        total: items.length,
        archived,
        bands,
        masteryRate,
        avgWrong: active > 0 ? wrongSum / active : 0,
    };
}

/** 知识点名：优先关联标签，其次 knowledgePoints 里存的 JSON 数组 */
export function knowledgeNames(item: { tags?: Array<{ name?: string }>; knowledgePoints?: string | null }): string[] {
    const fromTags = (item.tags || []).map((t) => (t?.name || "").trim()).filter(Boolean);
    if (fromTags.length) return [...new Set(fromTags)];
    if (!item.knowledgePoints) return [];
    try {
        const raw = JSON.parse(item.knowledgePoints);
        if (Array.isArray(raw)) {
            return [
                ...new Set(
                    raw
                        .map((x) => (typeof x === "string" ? x : x?.name))
                        .map((x) => String(x || "").trim())
                        .filter(Boolean),
                ),
            ];
        }
    } catch {
        /* 不是 JSON 就当没有 */
    }
    return [];
}

export interface TagMastery {
    name: string;
    total: number;
    mastered: number;
    weak: number;
    rate: number;
    /** 该知识点下的题目 id（未归档），用于点击直达专项卷时数量精确一致 */
    itemIds?: string[];
}

/**
 * 按知识点统计掌握率。
 * 只保留出现 ≥ minCount 次的知识点——只做过一道题的点，掌握率不是 0% 就是 100%，
 * 放在排行榜上只会误导。
 */
export function tagMastery(
    items: Array<MasteryLike & { tags?: Array<{ name?: string }>; knowledgePoints?: string | null }>,
    minCount = 2,
): TagMastery[] {
    const acc = new Map<string, { total: number; mastered: number; weak: number; itemIds: string[] }>();
    for (const item of items) {
        if (isArchived(item)) continue;
        const band = bandOf(item);
        for (const name of knowledgeNames(item)) {
            const cur = acc.get(name) || { total: 0, mastered: 0, weak: 0, itemIds: [] };
            cur.total++;
            if ((item as any).id) cur.itemIds.push(String((item as any).id));
            if (band === "mastered") cur.mastered++;
            if (band === "weak") cur.weak++;
            acc.set(name, cur);
        }
    }
    return [...acc.entries()]
        .filter(([, v]) => v.total >= minCount)
        .map(([name, v]) => ({
            name,
            total: v.total,
            mastered: v.mastered,
            weak: v.weak,
            rate: v.total > 0 ? v.mastered / v.total : 0,
            itemIds: v.itemIds,
        }))
        .sort((a, b) => a.rate - b.rate || b.weak - a.weak || b.total - a.total);
}
