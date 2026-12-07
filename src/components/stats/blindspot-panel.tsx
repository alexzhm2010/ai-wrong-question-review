"use client";

import { useEffect, useMemo, useState } from "react";
import { hardNavigate } from "@/lib/navigation";
import { apiClient } from "@/lib/api-client";
import { Archive, ArchiveRestore, Clock, Info, Printer, RotateCcw, Target } from "lucide-react";
import type { StatsDashboardData } from "@/types/api";

type Blindspot = StatsDashboardData["blindspot"];
type WeakTag = Blindspot["weakTags"][number];

const ALL = "__all__";

/** 四档配色，与总览 / 气泡图保持一致 */
type BandKey = "mastered" | "steady" | "weak" | "newCount";
const BANDS: Array<{ key: BandKey; label: string; color: string }> = [
  { key: "mastered", label: "已掌握", color: "#16a34a" },
  { key: "steady", label: "会过又忘", color: "#2563eb" },
  { key: "weak", label: "做错没对", color: "#dc2626" },
  { key: "newCount", label: "还没做", color: "#94a3b8" },
];

const TOP_N = 10;

export function BlindspotPanel({ data }: { data: Blindspot }) {
  const [subject, setSubject] = useState<string>(ALL);
  const [showRule, setShowRule] = useState(false);
  // 薄弱榜分批展示：先给 TOP_N 个，点「下面10条」再追加 TOP_N 个（由用户掌控）
  const [visibleCount, setVisibleCount] = useState<number>(TOP_N);

  // 归档操作：从原「掌握度」页迁入，id 随 dashboard 刷新同步
  const [masteredIds, setMasteredIds] = useState<string[]>(data.masteredIds || []);
  const [archivedIds, setArchivedIds] = useState<string[]>(data.archivedIds || []);
  useEffect(() => { setMasteredIds(data.masteredIds || []); }, [data.masteredIds]);
  useEffect(() => { setArchivedIds(data.archivedIds || []); }, [data.archivedIds]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");

  const archiveMastered = async () => {
    if (!masteredIds.length) return;
    if (!confirm(`把这 ${masteredIds.length} 道已答对掌握的题归档？\n归档后不再计入日常学情统计，随时可以取消归档。`)) return;
    setBusy(true);
    try {
      await apiClient.post("/api/error-items/archive", { ids: masteredIds, archived: true });
      setArchivedIds((prev) => Array.from(new Set([...prev, ...masteredIds])));
      setMasteredIds([]);
      setToast(`已归档 ${masteredIds.length} 道`);
    } catch {
      setToast("归档失败，请重试");
    } finally {
      setBusy(false);
      setTimeout(() => setToast(""), 2600);
    }
  };

  const unarchiveAll = async () => {
    if (!archivedIds.length) return;
    setBusy(true);
    try {
      await apiClient.post("/api/error-items/archive", { ids: archivedIds, archived: false });
      setArchivedIds([]);
      setToast(`已取消归档 ${archivedIds.length} 道`);
    } catch {
      setToast("操作失败，请重试");
    } finally {
      setBusy(false);
      setTimeout(() => setToast(""), 2600);
    }
  };

  // 学科清单从全部薄弱知识点里取，保证筛选项都有内容
  const subjects = useMemo(
    () => Array.from(new Set(data.weakTags.map((t) => t.subjectLabel))).sort(),
    [data],
  );

  const pool = useMemo(
    () => subject === ALL ? data.weakTags : data.weakTags.filter((t) => t.subjectLabel === subject),
    [data, subject],
  );
  const poolCount = pool.length;
  // 切换学科后回到只展示前 TOP_N 个
  useEffect(() => { setVisibleCount(TOP_N); }, [subject]);

  const list = useMemo(() => pool.slice(0, visibleCount), [pool, visibleCount]);
  const hasMore = visibleCount < poolCount;
  const nextCount = Math.min(TOP_N, poolCount - visibleCount);

  const unmasteredOf = (t: WeakTag) => (typeof t.unmastered === "number" ? t.unmastered : t.total - t.mastered);

  const practice = (t: WeakTag) => {
    const ids = t.unmasteredIds || [];
    if (ids.length && ids.length <= 120) {
      hardNavigate(`/print-preview?ids=${encodeURIComponent(ids.join(","))}`);
      return;
    }
    hardNavigate(`/print-preview?tag=${encodeURIComponent(t.name)}`);
  };

  return (
    <div className="space-y-4">
      {/* 复习节奏：到期该重做 / 冷却中 */}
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
          <div className="mt-1 text-[11px] text-muted-foreground">做错/做对 14~21 天内，暂不重做</div>
        </div>
      </div>

      {/* 最薄弱知识点：分学科筛选 + 排序规则可展开 */}
      <section className="rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Target className="h-4 w-4 text-red-600" />
          <h2 className="text-sm font-bold">最薄弱的知识点</h2>
          <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-700">
            {poolCount} 个达标
          </span>
          <button
            type="button"
            onClick={() => setShowRule((v) => !v)}
            className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:underline"
          >
            <Info className="h-3.5 w-3.5" />
            排序规则
          </button>
        </div>

        {showRule && (
          <div className="mt-2 rounded-lg bg-secondary/60 p-3 text-[11px] leading-relaxed text-muted-foreground">
            <p><b className="text-foreground">怎么算的：</b>按第 4 级知识点统计，<b>掌握率 = 已掌握 ÷ 总题数</b>；未掌握题数 = 未做 + 做错没对过 + 会过又忘了。</p>
            <p className="mt-1"><b className="text-foreground">怎么排的：</b>① 掌握率从低到高（最不会的排最前）；② 掌握率相同时未掌握题数多的在前；③ 再相同则题量大的在前。</p>
            <p className="mt-1"><b className="text-foreground">为什么这么算：</b>直接按掌握率排最直观——越靠前越该补。为避免「1 题做错 = 0%」这种噪声排到第一，只统计<b>题量 ≥ 2</b> 的知识点。</p>
          </div>
        )}

        {/* 学科筛选 */}
        {subjects.length > 1 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 text-[11px] text-muted-foreground">学科</span>
            <button
              type="button"
              onClick={() => setSubject(ALL)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                subject === ALL ? "bg-slate-900 text-white" : "border bg-card text-muted-foreground hover:bg-secondary"
              }`}
            >
              全部
            </button>
            {subjects.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSubject(s)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  subject === s ? "bg-slate-900 text-white" : "border bg-card text-muted-foreground hover:bg-secondary"
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        )}

        {list.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            该学科还没有题量 ≥ 2 的知识点，先多积累几道题再来诊断。
          </p>
        ) : (
          <ol className="mt-3 divide-y">
            {list.map((t, i) => {
              const un = unmasteredOf(t);
              return (
                <li key={`${t.subjectLabel}|${t.name}`} className="py-2.5">
                  <div className="flex items-center gap-3">
                    <span className="w-4 shrink-0 text-center text-[11px] font-bold tabular-nums text-muted-foreground">
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="truncate text-xs font-medium">{t.name}</span>
                        {subject === ALL && (
                          <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {t.subjectLabel}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => practice(t)}
                      className="shrink-0 rounded-md border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-secondary"
                      title="把该知识点还没掌握的题生成一份专项卷"
                    >
                      <Printer className="mr-1 inline h-3 w-3" />
                      练 {un} 题
                    </button>
                  </div>
                  {/* 四档具体题数：已掌握 / 会过又忘 / 做错没对 / 还没做 */}
                  <div className="ml-7 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                    {BANDS.map((b) => {
                      const n = Number(t[b.key] || 0);
                      return (
                        <span key={String(b.key)} className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                          <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: b.color }} />
                          {b.label} <b className="font-semibold tabular-nums text-foreground">{n}</b>
                        </span>
                      );
                    })}
                    <span className="text-[10px] text-muted-foreground">共 {t.total} 题</span>
                    <span className="ml-auto inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                      掌握率 <b className="font-semibold tabular-nums text-emerald-700">{t.rate}%</b>
                    </span>
                  </div>
                  <div className="ml-7 mt-1.5 flex h-1.5 w-[calc(100%-1.75rem)] overflow-hidden rounded-full bg-muted">
                    {BANDS.map((b) => {
                      const n = Number(t[b.key] || 0);
                      return n > 0 ? (
                        <div
                          key={String(b.key)}
                          style={{ width: `${(n / t.total) * 100}%`, backgroundColor: b.color }}
                        />
                      ) : null;
                    })}
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {/* 由用户决定是否继续：点按钮再加载 TOP_N 条 */}
        {hasMore && (
          <button
            type="button"
            onClick={() => setVisibleCount((v) => Math.min(v + TOP_N, poolCount))}
            className="mt-3 flex w-full items-center justify-center gap-1 rounded-md border border-dashed border-slate-300 py-2 text-xs font-medium text-muted-foreground transition hover:border-slate-400 hover:bg-secondary hover:text-foreground"
          >
            下面 {nextCount} 条
          </button>
        )}

        <p className="mt-3 text-[11px] text-muted-foreground">
          点「练 N 题」= 只把这 N 道未掌握的题排进专项卷，已掌握的不会再出现。
          {poolCount > TOP_N && (
            hasMore
              ? ` 当前展示掌握度最差的前 ${visibleCount} 个，共 ${poolCount} 个，点上方按钮可继续。`
              : ` 已展示全部 ${poolCount} 个达标知识点。`
          )}
        </p>
      </section>

      {/* 归档操作：原「掌握度」页迁入 */}
      {(masteredIds.length > 0 || archivedIds.length > 0) && (
        <section className="rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Archive className="h-4 w-4 text-green-600" />
            <h2 className="text-sm font-bold">掌握题归档</h2>
            <span className="text-[11px] text-muted-foreground">
              已掌握题会自动退出复习卷；归档后可不计入学情统计
            </span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={archiveMastered}
              disabled={busy || masteredIds.length === 0}
              className="rounded-md border border-green-200 bg-green-50 px-2.5 py-1.5 text-xs text-green-700 disabled:opacity-40"
            >
              归档已掌握 {masteredIds.length} 道
            </button>
            {archivedIds.length > 0 && (
              <button
                type="button"
                onClick={unarchiveAll}
                disabled={busy}
                className="rounded-md border px-2.5 py-1.5 text-xs text-muted-foreground disabled:opacity-40"
              >
                <ArchiveRestore className="mr-1 inline h-3.5 w-3.5" />
                取消归档全部 {archivedIds.length} 道
              </button>
            )}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            单题归档也可在批改页或题目详情页完成。
          </p>
        </section>
      )}

      {toast && (
        <div className="fixed left-1/2 bottom-6 z-50 -translate-x-1/2 rounded-full bg-slate-900 px-4 py-2 text-xs text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
