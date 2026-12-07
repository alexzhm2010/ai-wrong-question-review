"use client";

import { useMemo, useRef, useState } from "react";
import { Printer } from "lucide-react";
import { hardNavigate } from "@/lib/navigation";
import type { StatsDashboardData } from "@/types/api";

type Tag = StatsDashboardData["knowledgeMap"][number]["tags"][number] & { subject: string };
type Child = Tag["children"][number];
/** 展开列表里的一行：第 4 级知识点 + 它所属的第 3 层分类 */
type LeafRow = Child & { category: string; subject: string };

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

/**
 * 一个气泡 = 一个第 3 层知识点分类。气泡标签直接显示该分类的名字，
 * 坐标由该分类下所有题目的覆盖度/掌握率综合算出，大小由题量决定。
 */
interface Bubble {
  key: string;
  tag: Tag;
  ax: number; ay: number; x: number; y: number; r: number;
  color: string;
  coverage: number;
}

type Ball = { ax: number; ay: number; x: number; y: number; r: number };

/** 轻量的气泡防重叠：只做有限位移，不破坏象限语义 */
function relax(nodes: Ball[]) {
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

function goToTag(t: { name: string; itemIds?: string[] }) {
  // 优先带精确题目 id：气泡显示几道，点进去就是几道，避免 tag 模糊匹配口径不一致。
  // id 过多时 URL 会超长，退回 tag 查询（极端大知识点，打印页已按 knowledgePoints 覆盖）
  const ids = t.itemIds || [];
  if (ids.length && ids.length <= 120) {
    hardNavigate(`/print-preview?ids=${encodeURIComponent(ids.join(","))}`);
  } else {
    hardNavigate(`/print-preview?tag=${encodeURIComponent(t.name)}`);
  }
}

/** 打印这个分类下全部未掌握题：只用 unmasteredIds，杜绝把已掌握题也打进去 */
function printUnmastered(tag: Tag) {
  const ids = Array.from(new Set(tag.unmasteredIds || []));
  if (!ids.length) {
    alert("这个分类暂时没有未掌握的题目");
    return;
  }
  // 打印页内部按 40 分片请求图片，URL 可带较多 id；此处仅做去重与上限保护
  if (ids.length > 400 && !confirm(`共 ${ids.length} 道未掌握题，数量较多，仍要一次生成打印卷吗？`)) return;
  hardNavigate(`/print-preview?ids=${encodeURIComponent(ids.join(","))}`);
}

/** 分类核对：已掌握 + 未掌握 = 总数，全部按题目 id 去重，保证和打印数对得上 */
export function tallyOf(tag: Tag): { total: number; mastered: number; unmastered: number } {
  const allIds = Array.from(new Set(tag.itemIds || []));
  const unmastered = Array.from(new Set(tag.unmasteredIds || []));
  // 兼容旧缓存：后端没给 unmasteredIds 时退回四档计数
  const unmasteredCount = tag.unmasteredIds ? unmastered.length : Math.max(0, tag.total - tag.mastered);
  return {
    total: allIds.length,
    unmastered: unmasteredCount,
    mastered: Math.max(0, allIds.length - unmasteredCount),
  };
}

/**
 * 摊平成第 4 级知识点行。
 *
 * 所有数字统一按「去重后的题目 id」计算，与弹窗头部 tallyOf、打印按钮完全同源：
 *   total = 去重 itemIds 数，mastered = total - 去重 unmasteredIds 数。
 * 绝不再用四档计数累加——旧实现首次建行时 {...ch} 已带入原计数，再 `+= ch.total`
 * 会把每个数字算两遍，出现「上方 6 题、明细 12 题」的翻倍 bug。
 */
export function leavesOfCluster(tags: Tag[]): LeafRow[] {
  const rows = new Map<string, LeafRow>();
  for (const cat of tags) {
    for (const ch of cat.children || []) {
      const key = `${cat.subject}|${ch.name}`;
      const prev = rows.get(key);
      const ids = Array.from(new Set([...(prev?.itemIds || []), ...(ch.itemIds || [])]));
      const unm = Array.from(new Set([...(prev?.unmasteredIds || []), ...(ch.unmasteredIds || [])]));
      const total = ids.length;
      // 旧缓存可能没有 unmasteredIds：退回「原关联计数」兜底，但仍以 id 去重为总数
      const unmastered = Array.isArray(ch.unmasteredIds)
        ? unm.length
        : Math.max(0, (prev?.total ?? ch.total) - (prev?.mastered ?? ch.mastered));
      const mastered = Math.max(0, total - unmastered);
      rows.set(key, {
        ...ch,
        category: cat.name,
        subject: cat.subject,
        total,
        mastered,
        progress: total > 0 ? Math.round((mastered / total) * 1000) / 10 : 0,
        itemIds: ids,
        unmasteredIds: unm,
      });
    }
  }
  return [...rows.values()].sort((a, b) => a.progress - b.progress || b.total - a.total);
}

/** 学科筛选项：全部 + 数据里实际出现的学科 */
const ALL = "__all__";

export function KnowledgeBubbleChart({ data }: { data: StatsDashboardData["knowledgeMap"] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; c: Bubble } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selectedSubject, setSelectedSubject] = useState<string>(ALL);

  // 学科清单来自全部数据（不随筛选变化），颜色映射保持稳定
  const allSubjects = useMemo(
    () => Array.from(new Set(data.flatMap((g) => g.tags.map(() => g.subject)))).sort(),
    [data],
  );

  const { bubbles, colorOf } = useMemo(() => {
    // 按选中学科过滤：只展示该学科下的知识点
    const tags: Tag[] = data.flatMap((g) =>
      (selectedSubject === ALL || g.subject === selectedSubject)
        ? g.tags.map((t) => ({ ...t, subject: g.subject }))
        : [],
    );
    const colorOf = (s: string) => PALETTE[allSubjects.indexOf(s) % PALETTE.length];
    const maxTotal = Math.max(1, ...tags.map((t) => t.total));

    // 横轴=练习覆盖度（做过的题/总题），纵轴=掌握率；两轴都越高越好 → 右上=优势
    const coverageOf = (t: Tag) => t.total > 0 ? ((t.total - t.newCount) / t.total) * 100 : 0;
    const xOf = (v: number) => M.left + (Math.max(0, Math.min(100, v)) / 100) * PW;
    const yOf = (v: number) => M.top + PH - (Math.max(0, Math.min(100, v)) / 100) * PH;

    // 每个第 3 层分类一个气泡；同名分类跨学科用 subject 前缀区分，保证 key 唯一
    let bubbles: Bubble[] = tags.map((t) => {
      const coverage = coverageOf(t);
      const ax = xOf(coverage);
      const ay = yOf(t.progress);
      const r = Math.min(52, 11 + (Math.sqrt(t.total) / Math.sqrt(maxTotal)) * 25);
      return {
        key: `${t.subject}|${t.name}`, tag: t,
        ax, ay, x: ax, y: ay, r, color: colorOf(t.subject), coverage,
      };
    });

    // 大簇先画、小簇后画，小簇在上层不易被完全盖住
    bubbles.sort((a, b) => b.r - a.r);
    relax(bubbles);
    return { bubbles, colorOf };
  }, [data, selectedSubject, allSubjects]);

  // 切换学科时收起展开的簇与提示
  const pickSubject = (s: string) => {
    setSelectedSubject(s);
    setExpanded(null);
    setTip(null);
    setHover(null);
  };

  const xTicks = [0, 25, 50, 75, 100];
  const yTicks = [0, 25, 50, 75, 100];
  const xMid = M.left + (X_MID / 100) * PW;
  const yMid = M.top + PH - (Y_MID / 100) * PH;

  const moveTip = (e: React.MouseEvent, c: Bubble) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    setTip({ x: e.clientX - rect.left + 14, y: e.clientY - rect.top + 14, c });
  };

  const onBubbleClick = (c: Bubble) => {
    // 气泡 = 第 3 层分类，点开一律展开第 4 级知识点明细；再点一次收起
    setExpanded((cur) => (cur === c.key ? null : c.key));
    setTip(null);
  };

  const expandedBubble = expanded ? bubbles.find((c) => c.key === expanded) : null;
  const expandedLeaves = expandedBubble ? leavesOfCluster([expandedBubble.tag]) : [];

  return (
    <div className="relative space-y-3">
      {/* 学科筛选：选中后只看该学科的知识点，避免跨学科混在一起 */}
      {allSubjects.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[11px] text-muted-foreground">学科</span>
          <button
            type="button"
            onClick={() => pickSubject(ALL)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
              selectedSubject === ALL
                ? "bg-slate-900 text-white"
                : "border bg-card text-muted-foreground hover:bg-secondary"
            }`}
          >
            全部
          </button>
          {allSubjects.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => pickSubject(s)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                selectedSubject === s
                  ? "bg-slate-900 text-white"
                  : "border bg-card text-muted-foreground hover:bg-secondary"
              }`}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: colorOf(s) }} />
              {s}
            </button>
          ))}
        </div>
      )}
      <div ref={wrapRef} className="relative overflow-hidden rounded-xl border bg-card">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width="100%"
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="知识点分类掌握四象限气泡图，气泡为第3层知识点分类并显示其名称，横轴练习覆盖度，纵轴掌握率，越往右上越有优势，气泡大小代表题量，点开看第4级知识点"
          onClick={() => setExpanded(null)}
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

          {/* 气泡：一个气泡 = 一个第 3 层分类，直接显示分类名 */}
          {bubbles.map((c) => {
            const isOpen = expanded === c.key;
            const name = c.tag.name;
            const maxChars = c.r >= 40 ? 8 : c.r >= 30 ? 6 : 4;
            const label = name.length > maxChars ? `${name.slice(0, maxChars - 1)}…` : name;
            return (
              <g
                key={c.key}
                className="cursor-pointer transition-opacity"
                style={{ opacity: hover && hover !== c.key ? 0.45 : 1 }}
                onClick={(e) => { e.stopPropagation(); onBubbleClick(c); }}
                onMouseMove={(e) => { moveTip(e, c); setHover(c.key); }}
                onMouseLeave={() => { setTip(null); setHover(null); }}
              >
                <circle
                  cx={c.x} cy={c.y}
                  r={hover === c.key ? c.r + 2 : c.r}
                  fill={c.color} fillOpacity={0.85}
                  stroke={isOpen ? "#1e293b" : "#fff"} strokeWidth={isOpen ? 3 : 2}
                  className="transition-all"
                />
                <text
                  x={c.x} y={c.y + 4}
                  textAnchor="middle"
                  fontSize={c.r >= 32 ? 11 : 9.5}
                  fill="#fff"
                  fontWeight={600}
                  pointerEvents="none"
                >
                  {label}
                </text>
              </g>
            );
          })}
        </svg>

        {tip && !expandedBubble && (
          <div
            className="pointer-events-none absolute z-10 w-56 rounded-lg border bg-popover p-2.5 text-xs shadow-xl"
            style={{
              left: Math.min(tip.x, (wrapRef.current?.clientWidth ?? W) - 232),
              top: tip.y,
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: tip.c.color }} />
              <span className="truncate">{tip.c.tag.name}</span>
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              {tip.c.tag.subject} · 共 {tip.c.tag.total} 题 · 已练 {Math.round(tip.c.coverage)}% · 掌握 {Math.round(tip.c.tag.progress)}%
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px]">
              <span className="text-slate-500">未做 {tip.c.tag.newCount}</span>
              <span className="text-red-600">待攻克 {tip.c.tag.weak}</span>
              <span className="text-amber-600">会过又忘了 {tip.c.tag.steady}</span>
              <span className="text-green-600">已掌握 {tip.c.tag.mastered}</span>
            </div>
            <div className="mt-1.5 border-t pt-1 text-[10px] text-muted-foreground">
              点击展开第 4 级知识点明细
            </div>
          </div>
        )}
      </div>

      {/* 分类展开列表：渲染在图表容器外，避免 overflow-hidden 裁剪；用 transform 就近定位 */}
      {expandedBubble && (() => {
        const rect = wrapRef.current?.getBoundingClientRect();
        const scaleX = rect ? rect.width / W : 1;
        const scaleY = rect ? rect.height / H : 1;
        const px = expandedBubble.x * scaleX;
        const py = expandedBubble.y * scaleY;
        const openUp = py > (rect?.height ?? H) * 0.55;
        const panelW = 286;
        const left = Math.max(8, Math.min(px - panelW / 2, (rect?.width ?? W) - panelW - 8));
        const tally = tallyOf(expandedBubble.tag);
        return (
          <div
            className="absolute z-20 rounded-lg border bg-popover p-2 shadow-2xl"
            style={{
              width: panelW,
              left,
              top: py,
              transform: openUp ? "translateY(calc(-100% - 16px))" : "translateY(16px)",
              maxHeight: openUp ? Math.max(140, py - 8) : undefined,
              overflowY: "auto",
            }}
          >
            <div className="mb-1.5 flex items-center justify-between border-b pb-1.5">
              <span className="text-xs font-semibold">{expandedBubble.tag.name}</span>
              <button
                type="button"
                className="rounded px-1.5 text-[11px] text-muted-foreground hover:bg-secondary"
                onClick={() => setExpanded(null)}
              >
                收起
              </button>
            </div>
            <div className="mb-1.5 text-[10px] text-muted-foreground">
              第 3 层分类 · 共 {tally.total} 题 · 已掌握 {tally.mastered} · 未掌握 {tally.unmastered}
            </div>
            <div className="mb-1 border-b pb-1 text-[10px] font-medium text-muted-foreground">第 4 级知识点（点开看题）</div>
            <div className="max-h-52 space-y-0.5 overflow-y-auto">
              {expandedLeaves.length === 0 && (
                <div className="px-1.5 py-2 text-[11px] text-muted-foreground">该分类暂无第 4 级知识点明细</div>
              )}
              {expandedLeaves.map((leaf) => (
                <button
                  key={`${leaf.category}|${leaf.name}`}
                  type="button"
                  onClick={() => goToTag(leaf)}
                  className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-secondary"
                >
                  <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: colorOf(leaf.subject) }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{leaf.name}</span>
                    <span className="block truncate text-[10px] text-muted-foreground">{leaf.category}</span>
                  </span>
                  <span className="shrink-0 text-right text-[10px]">
                    <span className="block text-muted-foreground">{leaf.total} 题</span>
                    <span className={leaf.mastered > 0 ? "block text-green-600" : "block text-red-600"}>
                      会 {leaf.mastered}
                    </span>
                  </span>
                </button>
              ))}
            </div>
            <div className="mt-1.5 border-t pt-1.5">
              <div className="text-[10px] text-muted-foreground">
                点第 4 级知识点生成专项卷 · 或一次打印整个分类的未掌握题
              </div>
              <button
                type="button"
                onClick={() => printUnmastered(expandedBubble.tag)}
                className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 px-2 py-1.5 text-[11px] font-medium text-white transition hover:bg-slate-700"
              >
                <Printer className="h-3.5 w-3.5" />
                打印全部未掌握
                <span className="opacity-70">（{tally.unmastered} 题）</span>
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
