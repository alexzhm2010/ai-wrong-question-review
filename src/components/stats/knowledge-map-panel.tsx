"use client";

import type { StatsDashboardData } from "@/types/api";
import { KnowledgeBubbleChart } from "./knowledge-bubble-chart";

type KnowledgeMap = StatsDashboardData["knowledgeMap"];

export function KnowledgeMapPanel({ data }: { data: KnowledgeMap }) {
    const hasData = data.some((g) => g.tags.length > 0);

    if (!hasData) {
        return (
            <div className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">
                还没有知识点统计数据。至少 2 道题关联同一知识点后，这里会显示掌握分布。
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div>
                <h2 className="text-base font-bold">知识点掌握地图</h2>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                    每个气泡=第 3 层知识点分类，越往右上越有优势 · 点开看第 4 级知识点明细
                </p>
            </div>
            <KnowledgeBubbleChart data={data} />
        </div>
    );
}
