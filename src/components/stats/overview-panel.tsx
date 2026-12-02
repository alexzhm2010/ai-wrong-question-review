"use client";

import Link from "next/link";
import { BookOpen, CheckCircle2, CircleDashed, Flame, TrendingUp, Target } from "lucide-react";
import type { StatsDashboardData } from "@/types/api";

type Overview = StatsDashboardData["overview"];
type Subject = StatsDashboardData["subjects"][number];

const BAND_COLORS: Record<string, string> = {
  mastered: "#16a34a", // 已掌握（答对过，熟练度≥1）
  steady: "#2563eb",   // 会过又忘了（曾答对，后来答错退回来了）
  weak: "#dc2626",     // 待攻克（做过但从没答对过）
  new: "#94a3b8",      // 未开始
};

export function OverviewPanel({ data, subjects, onGoBlindspot }: { data: Overview; subjects: Subject[]; onGoBlindspot?: () => void }) {
  const learned = data.active - data.neverDone;
  const pct = (n: number, base: number) => (base > 0 ? Math.round((n / base) * 100) : 0);
  const masteredPct = pct(data.mastered, data.active);
  const weakPct = pct(data.wrongNotFixed, data.active);
  const newPct = pct(data.neverDone, data.active);
  const steadyPct = Math.max(0, 100 - masteredPct - weakPct - newPct);

  // 一句话建议
  let advice = "继续打印卷子、扫码批改，学情数据会越来越准。";
  if (data.neverDone > 0 && data.neverDone >= data.active * 0.5) {
    advice = `还有 ${data.neverDone} 道题从没做过，先在「盲点诊断」里过一遍，收益最大。`;
  } else if (data.wrongNotFixed > 0) {
    advice = `${data.wrongNotFixed} 道题错过还没翻盘，去「盲点诊断」再练一轮就能拿下。`;
  } else if (data.mastered > 0) {
    advice = `已经有 ${data.mastered} 道题答对过、当前已掌握，保持节奏，去「今日卷」巩固。`;
  }

  return (
    <div className="space-y-4">
      {/* 核心指标卡 */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground">
            <BookOpen className="h-4 w-4" /><span className="text-xs">错题总数</span>
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{data.total}</div>
          <div className="mt-1 text-[11px] text-muted-foreground">归档 {data.archived} 道</div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground">
            <CheckCircle2 className="h-4 w-4" /><span className="text-xs">已掌握</span>
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-green-600">{data.mastered}</div>
          <div className="mt-1 text-[11px] text-muted-foreground">掌握率 {data.masteryRate}%</div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Flame className="h-4 w-4" /><span className="text-xs">本周作答</span>
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{data.thisWeekAnswered}</div>
          <div className="mt-1 text-[11px] text-muted-foreground">累计活跃 {data.activeDays} 天</div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Target className="h-4 w-4" /><span className="text-xs">待攻克</span>
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-red-600">{data.wrongNotFixed}</div>
          <div className="mt-1 text-[11px] text-muted-foreground">错过但还没答对过</div>
        </div>
      </div>

      {/* 一句话建议 */}
      {data.total > 0 && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 flex items-start gap-3">
          <TrendingUp className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
          <p className="flex-1 text-xs leading-relaxed text-blue-900">{advice}</p>
          <button
            type="button"
            onClick={onGoBlindspot}
            className="shrink-0 text-[11px] font-medium text-blue-600 hover:underline"
          >
            盲点诊断 →
          </button>
        </div>
      )}

      {/* 空数据引导 */}
      {data.total > 0 && data.neverDone === data.active && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-900">
          这 {data.total} 道题还没有作答记录，所以各项掌握数字都是 0。打印一份卷子、做完扫码批改，这里就开始有变化了。
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {/* 掌握度分布 */}
        <div className="rounded-xl border bg-card p-4">
          <h2 className="mb-3 text-sm font-bold">掌握度分布</h2>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
            {[
              ["mastered", data.mastered],
              ["steady", Math.max(0, data.active - data.neverDone - data.mastered - data.wrongNotFixed)],
              ["weak", data.wrongNotFixed],
              ["new", data.neverDone],
            ].map(([key, n]) => {
              const p = data.active > 0 ? (Number(n) / data.active) * 100 : 0;
              if (p <= 0) return null;
              return <div key={String(key)} style={{ width: `${p}%`, backgroundColor: BAND_COLORS[String(key)] }} />;
            })}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
            <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-green-600" />已掌握 <b className="tabular-nums">{data.mastered}</b></div>
            <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-blue-600" />会过又忘了 <b className="tabular-nums">{Math.max(0, data.active - data.neverDone - data.mastered - data.wrongNotFixed)}</b></div>
            <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-red-600" />待攻克 <b className="tabular-nums">{data.wrongNotFixed}</b></div>
            <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-slate-400" />未开始 <b className="tabular-nums">{data.neverDone}</b></div>
          </div>
          <p className="mt-3 text-[11px] text-muted-foreground">
            已学过 {learned} 道 · 答对一次即算掌握，错了退一步
          </p>
        </div>

        {/* 学科分布 */}
        <div className="rounded-xl border bg-card p-4">
          <h2 className="mb-3 text-sm font-bold">各科学情</h2>
          {subjects.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">暂无学科数据</p>
          ) : (
            <div className="space-y-2.5">
              {subjects.map((s) => (
                <div key={s.name}>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <span className="font-medium">{s.name}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {s.total} 道 · 掌握 {s.mastered} · 待攻克 {s.wrongNotFixed}
                    </span>
                  </div>
                  <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div style={{ width: `${pct(s.mastered, s.total)}%`, backgroundColor: "#16a34a" }} />
                    <div style={{ width: `${pct(s.wrongNotFixed, s.total)}%`, backgroundColor: "#dc2626" }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="text-center">
        <Link href="/mastery" className="text-xs text-muted-foreground hover:underline">
          查看完整掌握度明细 →
        </Link>
      </div>
    </div>
  );
}
