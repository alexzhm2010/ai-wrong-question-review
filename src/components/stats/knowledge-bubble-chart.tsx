"use client";

import { useMemo, useRef, useState } from "react";
import { hardNavigate } from "@/lib/navigation";
import type { StatsDashboardData } from "@/types/api";

type Tag = StatsDashboardData["knowledgeMap"][number]["tags"][number] & { subject: string };

const PALETTE = [
  "#2563eb", "#7c3aed", "#db2777", "#ea580c", "#059669",
  "#0891b2", "#65a30d", "#c026d3", "#e11d48", "#0f766e",
];

const W = 800;
const H = 460;
const M = { left: 58, right: 24, top: 26, bottom: 58 };
const PW = W - M.left - M.right;
const PH = H - M.top - M.bottom;

/** 掌握率过半、薄弱题≥2 作为四象限分界 */
const X_MID = 50;
const Y_MID = 2;

interface Node extends Tag {
  ax: number; ay: number; x: number; y: number; r: number; color: string;
  weakCount: number;
}

/** 轻量的气泡防重叠：推开的位移有限，不破坏象限可读的位置语义 */
function relax(nodes: Node[]) {
  const left = M.left, right = M.left + PW, top = M.top, bottom = M.top + PH;
  for (let iter = 0; iter < 160; iter++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.01;
        const min = a.r + b.r + 6;
        if (d < min) {
          const push = ((min - d) / 2) * 0.75;
          const ux = dx / d, uy = dy / d;
          a.x -= ux * push; a.y -= uy * push;
          b.x += ux * push; b.y += uy * push;
        }
      }
    }
    for (const n of nodes) {
      n.x += (n.ax - n.x) * 0.08;
      n.y += (n.ay - n.y) * 0.08;
      n.x = Math.max(left + n.r, Math.min(right - n.r, n.x));
      n.y = Math.max(top + n.r, Math.min(bottom - n.r, n.y));
    }
  }
}

export function KnowledgeBubbleChart({ data }: { data: StatsDashboardData["knowledgeMap"] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; t: Node } | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  const tags: Tag[] = useMemo(
    () => data.flatMap((g) => g.tags.map((t) => ({ ...t, subject: g.subject }))),
    [data],
  );

  const { nodes, subjects, maxWeak, maxTotal, colorOf } = useMemo(() => {
    const subjects = Array.from(new Set(tags.map((t) => t.subject))).sort();
    const colorOf = (s: string) => PALETTE[subjects.indexOf(s) % PALETTE.length];
    const maxWeak = Math.max(Y_MID, ...tags.map((t) => t.weak + t.steady));
    const maxTotal = Math.max(1, ...tags.map((t) => t.total));
    const xOf = (p: number) => M.left + (Math.max(0, Math.min(100, p)) / 100) * PW;
    const yOf = (w: number) => M.top + PH - (w / maxWeak) * PH;
    const nodes: Node[] = tags.map((t) => {
      const weakCount = t.weak + t.steady;
      const ax = xOf(t.progress);
      const ay = yOf(weakCount);
      const r = 11 + (Math.sqrt(t.total) / Math.sqrt(maxTotal)) * 25;
      return { ...t, weakCount, ax, ay, x: ax, y: ay, r, color: colorOf(t.subject) };
    });
    // 大泡先画、小泡后画，小泡在上层不易被完全盖住
    nodes.sort((a, b) => b.r - a.r);
    relax(nodes);
    return { nodes, subjects, maxWeak, maxTotal, colorOf };
  }, [tags]);

  const xTicks = [0, 25, 50, 75, 100];
  const yTicks = Array.from({ length: Math.min(maxWeak, 8) + 1 }, (_, i) => i);
  const xMid = M.left + (X_MID / 100) * PW;
  const yMid = M.top + PH - (Y_MID / maxWeak) * PH;

  const moveTip = (e: React.MouseEvent, t: Node) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    setTip({
      x: e.clientX - rect.left + 14,
      y: e.clientY - rect.top + 14,
      t,
    });
  };

  return (
    <div className="space-y-3">
      <div ref={wrapRef} className="relative overflow-hidden rounded-xl border bg-card">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width="100%"
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="知识点掌握四象限气泡图，横轴掌握率，纵轴薄弱题数，气泡大小代表题量"
        >
          {/* 四象限底色 */}
          <rect x={M.left} y={M.top} width={xMid - M.left} height={yMid - M.top} fill="#fef2f2" />
          <rect x={xMid} y={M.top} width={M.left + PW - xMid} height={yMid - M.top} fill="#fffbeb" />
          <rect x={M.left} y={yMid} width={xMid - M.left} height={M.top + PH - yMid} fill="#f8fafc" />
          <rect x={xMid} y={yMid} width={M.left + PW - xMid} height={M.top + PH - yMid} fill="#f0fdf4" />

          {/* 网格 */}
          {xTicks.map((v) => {
            const x = M.left + (v / 100) * PW;
            return (
              <g key={`x${v}`}>
                <line x1={x} y1={M.top} x2={x} y2={M.top + PH} stroke="#e2e8f0" strokeWidth={1} />
                <text x={x} y={M.top + PH + 18} textAnchor="middle" className="fill-muted-foreground" fontSize={11}>{v}%</text>
              </g>
            );
          })}
          {yTicks.map((v) => {
            const y = M.top + PH - (v / maxWeak) * PH;
            return (
              <g key={`y${v}`}>
                <line x1={M.left} y1={y} x2={M.left + PW} y2={y} stroke="#e2e8f0" strokeWidth={1} />
                <text x={M.left - 10} y={y + 4} textAnchor="end" className="fill-muted-foreground" fontSize={11}>{v}</text>
              </g>
            );
          })}

          {/* 分界虚线 */}
          <line x1={xMid} y1={M.top} x2={xMid} y2={M.top + PH} stroke="#94a3b8" strokeWidth={1.4} strokeDasharray="6 4" />
          <line x1={M.left} y1={yMid} x2={M.left + PW} y2={yMid} stroke="#94a3b8" strokeWidth={1.4} strokeDasharray="6 4" />

          {/* 象限标注 */}
          <text x={M.left + 10} y={M.top + 18} fontSize={11} className="fill-red-600" opacity={0.85}>重点攻坚</text>
          <text x={M.left + PW - 10} y={M.top + 18} textAnchor="end" fontSize={11} className="fill-amber-600" opacity={0.85}>题多消化中</text>
          <text x={M.left + 10} y={M.top + PH - 8} fontSize={11} className="fill-slate-500" opacity={0.85}>慢慢积累</text>
          <text x={M.left + PW - 10} y={M.top + PH - 8} textAnchor="end" fontSize={11} className="fill-green-600" opacity={0.85}>优势区</text>

          {/* 轴标题 */}
          <text x={M.left + PW / 2} y={H - 12} textAnchor="middle" fontSize={12} className="fill-muted-foreground">掌握率 → 越靠右越熟</text>
          <text x={16} y={M.top + PH / 2} textAnchor="middle" fontSize={12} className="fill-muted-foreground" transform={`rotate(-90 16 ${M.top + PH / 2})`}>薄弱题数 →</text>

          {/* 气泡 */}
          {nodes.map((t) => (
            <g
              key={t.name}
              className="cursor-pointer transition-opacity"
              style={{ opacity: hover && hover !== t.name ? 0.45 : 1 }}
              onClick={() => {
                // 优先带精确题目 id：气泡显示几道，点进去就是几道，避免 tag 模糊匹配口径不一致。
                // id 过多时 URL 会超长，退回 tag 查询（极端大知识点，打印页已按 knowledgePoints 覆盖）
                const ids = t.itemIds || [];
                if (ids.length && ids.length <= 120) {
                  hardNavigate(`/print-preview?ids=${encodeURIComponent(ids.join(","))}`);
                } else {
                  hardNavigate(`/print-preview?tag=${encodeURIComponent(t.name)}`);
                }
              }}
              onMouseMove={(e) => { moveTip(e, t); setHover(t.name); }}
              onMouseLeave={() => { setTip(null); setHover(null); }}
            >
              <circle
                cx={t.x} cy={t.y}
                r={hover === t.name ? t.r + 2 : t.r}
                fill={t.color} fillOpacity={0.85}
                stroke="#fff" strokeWidth={2}
                className="transition-all"
              />
              {t.r >= 21 && (
                <text
                  x={t.x} y={t.y + 4}
                  textAnchor="middle"
                  fontSize={t.r >= 30 ? 11 : 9.5}
                  fill="#fff"
                  fontWeight={600}
                  pointerEvents="none"
                >
                  {t.name.length > 5 ? t.name.slice(0, 4) + "…" : t.name}
                </text>
              )}
            </g>
          ))}
        </svg>

        {tip && (
          <div
            className="pointer-events-none absolute z-10 w-52 rounded-lg border bg-popover p-2.5 text-xs shadow-xl"
            style={{
              left: Math.min(tip.x, (wrapRef.current?.clientWidth ?? W) - 220),
              top: tip.y,
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: tip.t.color }} />
              <span className="truncate">{tip.t.name}</span>
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              {tip.t.subject} · 共 {tip.t.total} 题 · 掌握率 {Math.round(tip.t.progress)}%
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px]">
              <span className="text-slate-500">未做 {tip.t.newCount}</span>
              <span className="text-red-600">待攻克 {tip.t.weak}</span>
              <span className="text-amber-600">会过又忘了 {tip.t.steady}</span>
              <span className="text-green-600">已掌握 {tip.t.mastered}</span>
            </div>
            <div className="mt-1.5 border-t pt-1 text-[10px] text-muted-foreground">点击生成专项打印卷</div>
          </div>
        )}
      </div>

      {/* 学科配色图例 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        {subjects.map((s) => (
          <span key={s} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: colorOf(s) }} />
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}
