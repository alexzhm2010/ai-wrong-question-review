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

/** 四象限分界：练习覆盖度 50%、掌握率 50%（两轴均为「越往右上越好」） */
const X_MID = 50;
const Y_MID = 50;

interface Node extends Tag {
  ax: number; ay: number; x: number; y: number; r: number; color: string;
  coverage: number;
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

  const { nodes, subjects, maxTotal, colorOf } = useMemo(() => {
    const subjects = Array.from(new Set(tags.map((t) => t.subject))).sort();
    const colorOf = (s: string) => PALETTE[subjects.indexOf(s) % PALETTE.length];
    const maxTotal = Math.max(1, ...tags.map((t) => t.total));
    // 横轴=练习覆盖度（做过的题/总题），纵轴=掌握率；两轴都越高越好 → 右上=优势
    const coverageOf = (t: Tag) => t.total > 0 ? ((t.total - t.newCount) / t.total) * 100 : 0;
    const xOf = (v: number) => M.left + (Math.max(0, Math.min(100, v)) / 100) * PW;
    const yOf = (v: number) => M.top + PH - (Math.max(0, Math.min(100, v)) / 100) * PH;
    const nodes: Node[] = tags.map((t) => {
      const coverage = coverageOf(t);
      const ax = xOf(coverage);
      const ay = yOf(t.progress);
      const r = 11 + (Math.sqrt(t.total) / Math.sqrt(maxTotal)) * 25;
      return { ...t, coverage, ax, ay, x: ax, y: ay, r, color: colorOf(t.subject) };
    });
    // 大泡先画、小泡后画，小泡在上层不易被完全盖住
    nodes.sort((a, b) => b.r - a.r);
    relax(nodes);
    return { nodes, subjects, maxTotal, colorOf };
  }, [tags]);

  const xTicks = [0, 25, 50, 75, 100];
  const yTicks = [0, 25, 50, 75, 100];
  const xMid = M.left + (X_MID / 100) * PW;
  const yMid = M.top + PH - (Y_MID / 100) * PH;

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
          aria-label="知识点掌握四象限气泡图，横轴练习覆盖度，纵轴掌握率，越往右上越有优势，气泡大小代表题量"
        >
          {/* 四象限底色：越往右上越好。左上=一点就通(蓝) 右上=优势(绿) 左下=待启动(红) 右下=顽固攻坚(黄) */}
          <rect x={M.left} y={M.top} width={xMid - M.left} height={yMid - M.top} fill="#eff6ff" />
          <rect x={xMid} y={M.top} width={M.left + PW - xMid} height={yMid - M.top} fill="#f0fdf4" />
          <rect x={M.left} y={yMid} width={xMid - M.left} height={M.top + PH - yMid} fill="#fef2f2" />
          <rect x={xMid} y={yMid} width={M.left + PW - xMid} height={M.top + PH - yMid} fill="#fffbeb" />

          {/* 进步方向：左下 → 右上 */}
          <defs>
            <marker id="bubble-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
              <path d="M0,0 L6,3 L0,6 Z" fill="#64748b" />
            </marker>
          </defs>
          <line
            x1={M.left + 30} y1={M.top + PH - 34}
            x2={M.left + PW - 30} y2={M.top + 34}
            stroke="#94a3b8" strokeWidth={2} strokeDasharray="7 5"
            markerEnd="url(#bubble-arrow)" opacity={0.55}
          />
          <text
            x={M.left + PW / 2} y={M.top + PH / 2 + 4}
            textAnchor="middle" fontSize={12} fontWeight={600} className="fill-slate-500"
            stroke="#fff" strokeWidth={3} paintOrder="stroke"
            transform={`rotate(-27 ${M.left + PW / 2} ${M.top + PH / 2 + 4})`}
          >
            进步方向
          </text>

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
            const y = M.top + PH - (v / 100) * PH;
            return (
              <g key={`y${v}`}>
                <line x1={M.left} y1={y} x2={M.left + PW} y2={y} stroke="#e2e8f0" strokeWidth={1} />
                <text x={M.left - 10} y={y + 4} textAnchor="end" className="fill-muted-foreground" fontSize={11}>{v}%</text>
              </g>
            );
          })}

          {/* 分界虚线 */}
          <line x1={xMid} y1={M.top} x2={xMid} y2={M.top + PH} stroke="#94a3b8" strokeWidth={1.4} strokeDasharray="6 4" />
          <line x1={M.left} y1={yMid} x2={M.left + PW} y2={yMid} stroke="#94a3b8" strokeWidth={1.4} strokeDasharray="6 4" />

          {/* 象限标注（白色描边保证被气泡压住时仍可读） */}
          {([
            [M.left + 10, M.top + 18, "start", "fill-blue-700", "一点就通 · 练得少但会了"],
            [M.left + PW - 10, M.top + 18, "end", "fill-green-700", "优势区 · 又练又会"],
            [M.left + 10, M.top + PH - 10, "start", "fill-red-700", "待启动 · 最该补"],
            [M.left + PW - 10, M.top + PH - 10, "end", "fill-amber-700", "顽固攻坚 · 练了还不会"],
          ] as const).map(([x, y, anchor, color, label]) => (
            <text key={label} x={x} y={y} textAnchor={anchor} fontSize={11} fontWeight={600}
              className={color} stroke="#fff" strokeWidth={3} paintOrder="stroke" opacity={0.92}>
              {label}
            </text>
          ))}

          {/* 轴标题 */}
          <text x={M.left + PW / 2} y={H - 12} textAnchor="middle" fontSize={12} className="fill-muted-foreground">练习覆盖度 → 越靠右练得越多</text>
          <text x={16} y={M.top + PH / 2} textAnchor="middle" fontSize={12} className="fill-muted-foreground" transform={`rotate(-90 16 ${M.top + PH / 2})`}>掌握率 → 越靠上越熟</text>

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
              {t.r >= 25 && (
                <text
                  x={t.x} y={t.y + 4}
                  textAnchor="middle"
                  fontSize={t.r >= 32 ? 11 : 9.5}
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
              {tip.t.subject} · 共 {tip.t.total} 题 · 已练 {Math.round(tip.t.coverage)}% · 掌握 {Math.round(tip.t.progress)}%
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
