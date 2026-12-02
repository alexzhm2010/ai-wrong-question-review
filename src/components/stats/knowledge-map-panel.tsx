"use client";

import { useState } from "react";
import { hardNavigate } from "@/lib/navigation";
import { GitBranch, LayoutGrid, ChevronDown, ChevronRight } from "lucide-react";
import type { StatsDashboardData } from "@/types/api";

type KnowledgeMap = StatsDashboardData["knowledgeMap"];

function heatColor(rate: number): string {
  if (rate >= 70) return "#dcfce7";
  if (rate >= 40) return "#fef9c3";
  return "#fee2e2";
}
function textColor(rate: number): string {
  if (rate >= 70) return "#166534";
  if (rate >= 40) return "#854d0e";
  return "#991b1b";
}

export function KnowledgeMapPanel({ data }: { data: KnowledgeMap }) {
  const [view, setView] = useState<"tree" | "flat">("tree");
  const [openSubject, setOpenSubject] = useState<string | null>(null);

  const allTags = data.flatMap((g) => g.tags.map((t) => ({ ...t, subject: g.subject })))
    .sort((a, b) => a.rate - b.rate || b.total - a.total);

  if (allTags.length === 0) {
    return (
      <div className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">
        还没有知识点统计数据。至少 2 道题关联同一知识点后，这里会显示掌握热力。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 视图切换 */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-bold">知识点掌握地图</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            颜色越红越薄弱 · 点知识点直接生成专项打印卷
          </p>
        </div>
        <div className="flex rounded-lg border bg-card p-0.5">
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
                    <span className="text-muted-foreground">{g.mastered}/{g.total} 掌握</span>
                    <span
                      className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                      style={{ backgroundColor: heatColor(g.rate), color: textColor(g.rate) }}
                    >{Math.round(g.rate)}%</span>
                  </span>
                  {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                </button>
                {open && (
                  <div className="grid gap-2 border-t bg-secondary/20 p-3 sm:grid-cols-2">
                    {g.tags.map((t) => (
                      <button
                        key={t.name}
                        type="button"
                        onClick={() => hardNavigate(`/print-preview?tag=${encodeURIComponent(t.name)}`)}
                        className="flex items-center justify-between rounded-lg border bg-card px-3 py-2 text-left hover:ring-2 hover:ring-slate-900"
                      >
                        <span className="min-w-0 flex-1 truncate pr-2 text-xs">{t.name}</span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="text-[11px] tabular-nums text-muted-foreground">{t.mastered}/{t.total}</span>
                          <span
                            className="rounded px-1.5 py-0.5 text-[11px] font-bold tabular-nums"
                            style={{ backgroundColor: heatColor(t.rate), color: textColor(t.rate) }}
                          >{Math.round(t.rate)}%</span>
                        </span>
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
              style={{ borderColor: heatColor(t.rate) }}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 flex-1 text-xs font-medium leading-snug group-hover:underline">{t.name}</p>
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold tabular-nums"
                  style={{ backgroundColor: heatColor(t.rate), color: textColor(t.rate) }}
                >{Math.round(t.rate)}%</span>
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{t.subject}</span>
                <span className="tabular-nums">掌握 {t.mastered}/{t.total}</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full" style={{ width: `${Math.max(2, t.rate)}%`, backgroundColor: textColor(t.rate) }} />
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
