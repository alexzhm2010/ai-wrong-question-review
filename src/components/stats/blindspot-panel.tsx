"use client";

import { useState } from "react";
import Link from "next/link";
import { hardNavigate } from "@/lib/navigation";
import {
  ChevronDown, ChevronRight, Clock, Printer, RotateCcw, Target, AlertTriangle,
} from "lucide-react";
import type { StatsDashboardData } from "@/types/api";

type Blindspot = StatsDashboardData["blindspot"];

/** 学科色板：按名字稳定取色 */
const SUBJECT_COLORS = ["#f59e0b", "#dc2626", "#7c3aed", "#0891b2", "#16a34a", "#e11d48", "#ca8a04"];
function colorFor(name: string, i: number) {
  return SUBJECT_COLORS[i % SUBJECT_COLORS.length] || "#64748b";
}

export function BlindspotPanel({ data }: { data: Blindspot }) {
  const [openSubject, setOpenSubject] = useState<string | null>(null);
  const neverTotal = data.neverDoneBySubject.reduce((s, x) => s + x.count, 0);
  const anyData = neverTotal > 0 || data.wrongNotFixed.length > 0 || data.weakTags.length > 0;

  if (!anyData) {
    return (
      <div className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">
        还没有可诊断的数据。打印一份卷子、做完扫码批改，这里就会指出该补哪里。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 顶部节奏提醒条 */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border border-cyan-200 bg-cyan-50 p-4">
          <div className="flex items-center gap-2 text-cyan-700">
            <Clock className="h-4 w-4" />
            <span className="text-xs font-medium">今天到期该重做</span>
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-cyan-900">{data.dueToday}</div>
          <div className="mt-1 text-[11px] text-cyan-700/80">已过冷却期、该安排一轮复习的题</div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground">
            <RotateCcw className="h-4 w-4" />
            <span className="text-xs font-medium">冷却中</span>
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{data.cooldown}</div>
          <div className="mt-1 text-[11px] text-muted-foreground">做错 7~14 天 / 做对 14~21 天内，暂不重做</div>
        </div>
      </div>

      {/* ① 从没做过：按学科分组，点进去再列 */}
      {neverTotal > 0 && (
        <section className="rounded-xl border bg-card overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-3 border-b">
            <Target className="h-4 w-4 text-amber-600" />
            <h2 className="text-sm font-bold">从没做过的题</h2>
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700">
              {neverTotal} 道
            </span>
            <span className="ml-auto text-[11px] text-muted-foreground">点学科展开题目</span>
          </div>
          <div className="divide-y">
            {data.neverDoneBySubject.map((s, i) => {
              const open = openSubject === s.subjectId;
              return (
                <div key={s.subjectId || "__none__"}>
                  <button
                    type="button"
                    onClick={() => setOpenSubject(open ? "__closed__" : s.subjectId)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-secondary"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: colorFor(s.subjectName, i) }}
                    />
                    <span className="text-sm font-medium">{s.subjectName}</span>
                    <span className="ml-auto text-sm font-bold tabular-nums">{s.count} 道</span>
                    {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                  </button>
                  {open && (
                    <div className="border-t bg-secondary/30 px-4 py-3">
                      <p className="mb-2 text-[11px] text-muted-foreground">
                        这批题入库后一次都没做过，建议优先过一遍。
                      </p>
                      <button
                        type="button"
                        onClick={() => hardNavigate(`/print-preview?ids=${s.ids.join(",")}`)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        打印这批题（示例 {s.ids.length} 道）
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ② 错过没翻盘 */}
      {data.wrongNotFixed.length > 0 && (
        <section className="rounded-xl border bg-card overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-3 border-b">
            <AlertTriangle className="h-4 w-4 text-red-600" />
            <h2 className="text-sm font-bold">错过还没翻盘</h2>
            <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-700">
              {data.wrongNotFixed.length} 道
            </span>
            <span className="ml-auto text-[11px] text-muted-foreground">错≥1 次且当前还没答对过</span>
          </div>
          <div className="divide-y">
            {data.wrongNotFixed.slice(0, 12).map((q) => (
              <Link
                key={q.id}
                href={`/item/${q.id}`}
                className="flex items-center gap-3 px-4 py-2.5 hover:bg-secondary"
              >
                <span className="shrink-0 rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-600">
                  错 {q.wrongCount}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs">{q.brief || "（无题干文字）"}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{q.subjectName}</span>
              </Link>
            ))}
          </div>
          <div className="border-t px-4 py-2.5">
            <button
              type="button"
              onClick={() => hardNavigate(`/print-preview?ids=${data.wrongNotFixed.map((q) => q.id).join(",")}`)}
              className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
            >
              <Printer className="h-3.5 w-3.5" />
              把这些题再练一遍
            </button>
          </div>
        </section>
      )}

      {/* ③ 薄弱知识点 TOP10 */}
      {data.weakTags.length > 0 && (
        <section className="rounded-xl border bg-card p-4">
          <div className="mb-3 flex items-baseline gap-2">
            <h2 className="text-sm font-bold">最薄弱的知识点</h2>
            <span className="text-[11px] text-muted-foreground">按未掌握题数排序 · 至少 2 道题才统计</span>
          </div>
          <div className="space-y-2.5">
            {data.weakTags.map((t) => (
              <button
                key={t.name}
                type="button"
                onClick={() => {
                    const ids = t.itemIds || [];
                    if (ids.length && ids.length <= 120) hardNavigate(`/print-preview?ids=${encodeURIComponent(ids.join(","))}`);
                    else hardNavigate(`/print-preview?tag=${encodeURIComponent(t.name)}`);
                }}
                className="group block w-full text-left"
              >
                <div className="mb-1 flex items-center justify-between text-xs">
                  <span className="truncate pr-2 group-hover:underline">{t.name}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {t.subjectLabel} · 对过 {t.steady + t.mastered}/{t.total}
                  </span>
                </div>
                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  {[
                    ["newCount", "#cbd5e1"],
                    ["weak", "#ef4444"],
                    ["steady", "#f59e0b"],
                    ["mastered", "#22c55e"],
                  ].map(([key, color]) => {
                    const n = (t as any)[key] as number || 0;
                    return n > 0
                      ? <div key={key} style={{ width: `${(n / t.total) * 100}%`, backgroundColor: color }} />
                      : null;
                  })}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
