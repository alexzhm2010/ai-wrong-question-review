"use client";

import { useState } from "react";
import { hardNavigate } from "@/lib/navigation";
import { GitBranch, LayoutGrid, ChevronDown, ChevronRight } from "lucide-react";
import type { StatsDashboardData } from "@/types/api";

type KnowledgeMap = StatsDashboardData["knowledgeMap"];
type Tag = KnowledgeMap[number]["tags"][number];

// 四档颜色：未做(灰) / 待攻克(红) / 会过又忘了(黄) / 已掌握(绿)
const BANDS = [
    { key: "newCount", color: "#cbd5e1", label: "未做" },
    { key: "weak", color: "#ef4444", label: "待攻克" },
    { key: "steady", color: "#f59e0b", label: "会过又忘了" },
    { key: "mastered", color: "#22c55e", label: "已掌握" },
] as const;

/** 一道题在四档里的占比堆叠条 */
function StackBar({ t, h = "h-2" }: { t: Tag | KnowledgeMap[number]; h?: string }) {
    const total = t.total || 1;
    return (
        <div className={`flex w-full overflow-hidden rounded-full bg-muted ${h}`}>
            {BANDS.map((b) => {
                const n = (t as any)[b.key] as number || 0;
                if (n <= 0) return null;
                return (
                    <div
                        key={b.key}
                        title={`${b.label} ${n}`}
                        style={{ width: `${(n / total) * 100}%`, backgroundColor: b.color }}
                    />
                );
            })}
        </div>
    );
}

/** 图例：四档含义 */
function Legend() {
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            {BANDS.map((b) => (
                <span key={b.key} className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: b.color }} />
                    {b.label}
                    <span className="opacity-70">
                        {b.key === "newCount" && "没碰过"}
                        {b.key === "weak" && "错过没翻盘"}
                        {b.key === "steady" && "曾答对又退回"}
                        {b.key === "mastered" && "答对就算会"}
                    </span>
                </span>
            ))}
        </div>
    );
}

export function KnowledgeMapPanel({ data }: { data: KnowledgeMap }) {
    const [view, setView] = useState<"tree" | "flat">("tree");
    const [openSubject, setOpenSubject] = useState<string | null>(null);

    const allTags = data.flatMap((g) => g.tags.map((t) => ({ ...t, subject: g.subject })))
        .sort((a, b) => a.progress - b.progress || b.weak - a.weak || b.total - a.total);

    if (allTags.length === 0) {
        return (
            <div className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">
                还没有知识点统计数据。至少 2 道题关联同一知识点后，这里会显示掌握分布。
            </div>
        );
    }

    return (
        <div className="space-y-4">
            {/* 视图切换 */}
            <div className="flex items-start justify-between gap-3">
                <div>
                    <h2 className="text-base font-bold">知识点掌握地图</h2>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                        每根条按掌握进度分层 · 点知识点直接生成专项打印卷
                    </p>
                </div>
                <div className="flex shrink-0 rounded-lg border bg-card p-0.5">
                    <button
                        type="button"
                        onClick={() => setView("tree")}
                        className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                            view === "tree" ? "bg-slate-900 text-white" : "text-muted-foreground hover:bg-secondary"
                        }`}
                    >
                        <GitBranch className="h-3.5 w-3.5" />树状
                    </button>
                    <button
                        type="button"
                        onClick={() => setView("flat")}
                        className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                            view === "flat" ? "bg-slate-900 text-white" : "text-muted-foreground hover:bg-secondary"
                        }`}
                    >
                        <LayoutGrid className="h-3.5 w-3.5" />平铺热力
                    </button>
                </div>
            </div>

            <Legend />

            {view === "tree" ? (
                <div className="space-y-2">
                    {data.map((g) => {
                        const open = openSubject === g.subject;
                        return (
                            <div key={g.subject} className="rounded-xl border bg-card overflow-hidden">
                                <button
                                    type="button"
                                    onClick={() => setOpenSubject(open ? null : g.subject)}
                                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-secondary"
                                >
                                    <span className="text-sm font-bold">{g.subject}</span>
                                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                        {g.tags.length} 个知识点
                                    </span>
                                    <span className="ml-auto flex items-center gap-2 text-xs tabular-nums">
                                        <span className="text-muted-foreground">推进 {Math.round(g.progress)}%</span>
                                        <span className="text-[11px] text-muted-foreground">
                                            对过 {g.steady + g.mastered}/{g.total}
                                        </span>
                                    </span>
                                    {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                                </button>
                                <div className="px-4 pb-2"><StackBar t={g} /></div>
                                {open && (
                                    <div className="grid gap-2 border-t bg-secondary/20 p-3 sm:grid-cols-2">
                                        {g.tags.map((t) => (
                                            <button
                                                key={t.name}
                                                type="button"
                                                onClick={() => hardNavigate(`/print-preview?tag=${encodeURIComponent(t.name)}`)}
                                                className="rounded-lg border bg-card px-3 py-2 text-left hover:ring-2 hover:ring-slate-900"
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="min-w-0 flex-1 truncate text-xs">{t.name}</span>
                                                    <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                                                        对过 {t.steady + t.mastered}/{t.total}
                                                    </span>
                                                </div>
                                                <div className="mt-1.5"><StackBar t={t} h="h-1.5" /></div>
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            ) : (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {allTags.map((t) => (
                        <button
                            key={t.name}
                            type="button"
                            onClick={() => hardNavigate(`/print-preview?tag=${encodeURIComponent(t.name)}`)}
                            className="group rounded-xl border bg-card p-3 text-left transition hover:-translate-y-0.5 hover:shadow-md"
                        >
                            <div className="flex items-start justify-between gap-2">
                                <p className="min-w-0 flex-1 text-xs font-medium leading-snug group-hover:underline">{t.name}</p>
                                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                                    推进 {Math.round(t.progress)}%
                                </span>
                            </div>
                            <div className="mt-2"><StackBar t={t} /></div>
                            <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                                <span>{t.subject}</span>
                                <span className="tabular-nums">
                                    未做 {t.newCount} · 待攻克 {t.weak} · 会过又忘了 {t.steady} · 已掌握 {t.mastered}
                                </span>
                            </div>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
