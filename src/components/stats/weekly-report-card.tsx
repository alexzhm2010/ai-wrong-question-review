"use client";

import { useEffect, useMemo, useRef } from "react";
import { Download, Info } from "lucide-react";
import type { StatsDashboardData } from "@/types/api";

type Report = StatsDashboardData["weeklyReport"];
type SubRow = Report["bySubject"][number];

const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";

/**
 * 用原生 canvas 画一张可保存的周报卡片（不依赖 html2canvas，华为浏览器更稳）。
 * 高度按学科数动态计算，保证「分学科」这一块不会被裁掉。
 */
function drawReport(canvas: HTMLCanvasElement, r: Report) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = 720;
  const rows = r.bySubject || [];
  const tableTop = 520;
  const tableH = rows.length ? 56 + rows.length * 40 : 56;
  const weakTop = tableTop + tableH + 46;
  const H = weakTop + 26 + Math.max(1, r.weakTop3.length) * 40 + 120;

  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  // 背景
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 0, W, H);
  // 顶部色带
  const grad = ctx.createLinearGradient(0, 0, W, 150);
  grad.addColorStop(0, "#1e3a8a");
  grad.addColorStop(1, "#2563eb");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, 160);

  ctx.fillStyle = "#ffffff";
  ctx.font = `bold 40px ${FONT}`;
  ctx.fillText("学 情 周 报", 44, 82);
  ctx.font = `20px ${FONT}`;
  ctx.fillStyle = "#bfdbfe";
  ctx.fillText(`${r.weekStart} — ${r.weekEnd}`, 44, 122);

  // 四个核心数字
  const cards = [
    { label: "本周作答", value: String(r.questionsAnswered), unit: "题", color: "#2563eb" },
    { label: "正确率", value: String(r.accuracy), unit: "%", color: "#16a34a" },
    { label: "新掌握", value: String(r.newMastered), unit: "题", color: "#7c3aed" },
    { label: "完成卷子", value: String(r.papersSubmitted), unit: "张", color: "#ea580c" },
  ];
  cards.forEach((c, i) => {
    const x = 44 + i * 162;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, 190, 148, 130);
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    ctx.strokeRect(x, 190, 148, 130);
    ctx.fillStyle = c.color;
    ctx.font = `bold 44px ${FONT}`;
    ctx.textAlign = "center";
    ctx.fillText(c.value, x + 74, 268);
    ctx.fillStyle = "#64748b";
    ctx.font = `16px ${FONT}`;
    ctx.fillText(`${c.label} (${c.unit})`, x + 74, 300);
    ctx.textAlign = "left";
  });

  // 作答构成
  let y = 360;
  ctx.fillStyle = "#0f172a";
  ctx.font = `bold 22px ${FONT}`;
  ctx.fillText("作答构成", 44, y);
  y += 24;
  const total = Math.max(1, r.correct + r.wrong + r.blank);
  const segs = [
    { label: "答对", n: r.correct, color: "#16a34a" },
    { label: "答错", n: r.wrong, color: "#dc2626" },
    { label: "未作答", n: r.blank, color: "#94a3b8" },
  ];
  let bx = 44;
  const barW = W - 88;
  segs.forEach((s) => {
    const w = (s.n / total) * barW;
    ctx.fillStyle = s.color;
    ctx.fillRect(bx, y, w, 28);
    bx += w;
  });
  y += 28;
  let lx = 44;
  segs.forEach((s) => {
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(lx + 6, y + 22, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#475569";
    ctx.font = `16px ${FONT}`;
    ctx.fillText(`${s.label} ${s.n}`, lx + 18, y + 27);
    lx += 150;
  });

  // 分学科本周表现
  ctx.fillStyle = "#0f172a";
  ctx.font = `bold 22px ${FONT}`;
  ctx.fillText("分学科本周表现", 44, tableTop);
  const headY = tableTop + 34;
  const cols = [44, 268, 352, 412, 472, 588];
  ctx.fillStyle = "#94a3b8";
  ctx.font = `14px ${FONT}`;
  ["学科", "作答", "答对", "答错", "正确率", "新掌握"].forEach((t, i) => ctx.fillText(t, cols[i], headY));
  ctx.strokeStyle = "#e2e8f0";
  ctx.beginPath();
  ctx.moveTo(44, headY + 10);
  ctx.lineTo(W - 44, headY + 10);
  ctx.stroke();
  if (rows.length === 0) {
    ctx.fillStyle = "#94a3b8";
    ctx.font = `16px ${FONT}`;
    ctx.fillText("本周还没有作答记录", 44, headY + 40);
  } else {
    rows.forEach((s, i) => {
      const ry = headY + 40 + i * 40;
      ctx.fillStyle = "#1e293b";
      ctx.font = `bold 16px ${FONT}`;
      ctx.fillText(s.subject.slice(0, 8), cols[0], ry);
      ctx.font = `16px ${FONT}`;
      ctx.fillStyle = "#475569";
      ctx.fillText(String(s.questionsAnswered), cols[1], ry);
      ctx.fillStyle = "#16a34a";
      ctx.fillText(String(s.correct), cols[2], ry);
      ctx.fillStyle = "#dc2626";
      ctx.fillText(String(s.wrong), cols[3], ry);
      ctx.fillStyle = "#1e293b";
      ctx.fillText(`${s.accuracy}%`, cols[4], ry);
      ctx.fillStyle = "#7c3aed";
      ctx.fillText(String(s.newMastered), cols[5], ry);
    });
  }

  // 本周重点攻克
  ctx.fillStyle = "#0f172a";
  ctx.font = `bold 22px ${FONT}`;
  ctx.fillText("本周重点攻克", 44, weakTop);
  if (r.weakTop3.length === 0) {
    ctx.fillStyle = "#64748b";
    ctx.font = `16px ${FONT}`;
    ctx.fillText("暂无薄弱知识点数据", 44, weakTop + 32);
  } else {
    r.weakTop3.forEach((name, i) => {
      const ry = weakTop + 30 + i * 40;
      ctx.fillStyle = "#dc2626";
      ctx.font = `bold 18px ${FONT}`;
      ctx.fillText(`${i + 1}`, 44, ry);
      ctx.fillStyle = "#1e293b";
      ctx.font = `18px ${FONT}`;
      ctx.fillText(name.length > 22 ? `${name.slice(0, 22)}…` : name, 72, ry);
    });
  }

  // 底部累计
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(0, H - 96, W, 96);
  ctx.fillStyle = "#0f172a";
  ctx.font = `18px ${FONT}`;
  ctx.fillText(`累计掌握 ${r.totalMastered} / ${r.totalItems} 题`, 44, H - 52);
  ctx.fillStyle = "#64748b";
  ctx.font = `14px ${FONT}`;
  ctx.fillText("错题复习 · 间隔重做 · 扫清盲点", 44, H - 28);
}

/** 单个学科卡片：作答/正确率/新掌握 + 对错构成条 */
function SubjectCard({ s }: { s: SubRow }) {
  const total = Math.max(1, s.correct + s.wrong + s.blank);
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-bold">{s.subject}</span>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {s.questionsAnswered > 0 ? `正确率 ${s.accuracy}%` : "本周未作答"}
        </span>
      </div>
      <div className="mt-2 flex items-baseline gap-3 text-[11px] tabular-nums text-muted-foreground">
        <span>作答 <b className="text-foreground">{s.questionsAnswered}</b></span>
        <span className="text-green-600">对 {s.correct}</span>
        <span className="text-red-600">错 {s.wrong}</span>
        <span>未答 {s.blank}</span>
        <span className="ml-auto text-violet-600">新掌握 {s.newMastered}</span>
      </div>
      <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div style={{ width: `${(s.correct / total) * 100}%`, backgroundColor: "#16a34a" }} />
        <div style={{ width: `${(s.wrong / total) * 100}%`, backgroundColor: "#dc2626" }} />
        <div style={{ width: `${(s.blank / total) * 100}%`, backgroundColor: "#94a3b8" }} />
      </div>
    </div>
  );
}

export function WeeklyReportCard({ data }: { data: Report }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bySubject = useMemo(() => data.bySubject || [], [data]);

  useEffect(() => {
    if (canvasRef.current) drawReport(canvasRef.current, data);
  }, [data]);

  const save = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawReport(canvas, data);
    try {
      const url = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = url;
      a.download = `学情周报_${data.weekStart}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      /* 下载被拦截时静默 */
    }
  };

  const cards = [
    { label: "本周作答", value: data.questionsAnswered, unit: "题", tone: "text-blue-600" },
    { label: "正确率", value: data.accuracy, unit: "%", tone: "text-green-600" },
    { label: "新掌握", value: data.newMastered, unit: "题", tone: "text-violet-600" },
    { label: "完成卷子", value: data.papersSubmitted, unit: "张", tone: "text-orange-600" },
  ];
  const total = Math.max(1, data.correct + data.wrong + data.blank);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">学情周报</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {data.weekStart} — {data.weekEnd}（自然周，周一至周日）
          </p>
        </div>
        <button
          type="button"
          onClick={save}
          className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
        >
          <Download className="h-3.5 w-3.5" />
          保存周报图片
        </button>
      </div>

      {/* 本周四个核心数字 */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-xl border bg-card p-4">
            <div className="text-[11px] text-muted-foreground">{c.label}</div>
            <div className={`mt-1 text-2xl font-bold tabular-nums ${c.tone}`}>
              {c.value}
              <span className="ml-1 text-xs font-normal text-muted-foreground">{c.unit}</span>
            </div>
          </div>
        ))}
      </div>

      {/* 分学科 */}
      <section className="rounded-xl border bg-card p-4">
        <div className="mb-3 flex items-baseline gap-2">
          <h3 className="text-sm font-bold">分学科本周表现</h3>
          <span className="text-[11px] text-muted-foreground">按本周作答题数排序</span>
        </div>
        {bySubject.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            本周还没有批改记录，扫完一张卷子这里就会按学科分开统计。
          </p>
        ) : (
          <div className="grid gap-2.5 md:grid-cols-2">
            {bySubject.map((s) => <SubjectCard key={s.subject} s={s} />)}
          </div>
        )}
      </section>

      {/* 作答构成 */}
      <section className="rounded-xl border bg-card p-4">
        <h3 className="mb-3 text-sm font-bold">作答构成</h3>
        <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
          <div style={{ width: `${(data.correct / total) * 100}%`, backgroundColor: "#16a34a" }} />
          <div style={{ width: `${(data.wrong / total) * 100}%`, backgroundColor: "#dc2626" }} />
          <div style={{ width: `${(data.blank / total) * 100}%`, backgroundColor: "#94a3b8" }} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-green-600" />答对 <b className="tabular-nums">{data.correct}</b></span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-red-600" />答错 <b className="tabular-nums">{data.wrong}</b></span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-slate-400" />未作答 <b className="tabular-nums">{data.blank}</b></span>
          <span className="ml-auto text-muted-foreground">
            累计掌握 <b className="text-foreground tabular-nums">{data.totalMastered}</b> / {data.totalItems} 题
          </span>
        </div>
      </section>

      {/* 本周重点攻克 */}
      <section className="rounded-xl border bg-card p-4">
        <h3 className="mb-2 text-sm font-bold">本周重点攻克</h3>
        {data.weakTop3.length === 0 ? (
          <p className="text-xs text-muted-foreground">暂无薄弱知识点数据。</p>
        ) : (
          <ol className="space-y-1.5">
            {data.weakTop3.map((name, i) => (
              <li key={name} className="flex items-center gap-2 text-xs">
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-100 text-[10px] font-bold text-red-600">
                  {i + 1}
                </span>
                <span className="truncate">{name}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        「新掌握」以本周有作答、且当前已答对掌握的题估算（没有历史快照，按当前状态回填）；「分学科」按每道判分题所属学科归属。点「保存周报图片」可分享给家长，导出的图片包含上面全部分学科数据。
      </p>

      {/* 导出用的画布：默认隐藏，保存时重新绘制并下载 */}
      <div className="hidden">
        <canvas ref={canvasRef} />
      </div>
    </div>
  );
}
