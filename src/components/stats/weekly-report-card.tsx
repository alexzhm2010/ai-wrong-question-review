"use client";

import { useEffect, useRef } from "react";
import { Download, FileText } from "lucide-react";
import type { StatsDashboardData } from "@/types/api";

type Report = StatsDashboardData["weeklyReport"];

/** 用原生 canvas 画一张可保存的周报卡片（不依赖 html2canvas，华为浏览器更稳） */
function drawReport(canvas: HTMLCanvasElement, r: Report) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = 720, H = 880;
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
  ctx.font = "bold 40px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
  ctx.fillText("学 情 周 报", 44, 82);
  ctx.font = "20px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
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
    ctx.font = "bold 44px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(c.value, x + 74, 268);
    ctx.fillStyle = "#64748b";
    ctx.font = "16px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    ctx.fillText(`${c.label} (${c.unit})`, x + 74, 300);
    ctx.textAlign = "left";
  });

  // 作答构成
  let y = 360;
  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 22px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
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
    ctx.font = "16px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    ctx.fillText(`${s.label} ${s.n}`, lx + 18, y + 27);
    lx += 150;
  });

  // 薄弱知识点
  y += 70;
  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 22px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  ctx.fillText("本周重点攻克", 44, y);
  y += 20;
  if (r.weakTop3.length === 0) {
    ctx.fillStyle = "#64748b";
    ctx.font = "16px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    ctx.fillText("暂无薄弱知识点数据", 44, y + 34);
  } else {
    r.weakTop3.forEach((name, i) => {
      const ry = y + 30 + i * 40;
      ctx.fillStyle = "#dc2626";
      ctx.font = "bold 18px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText(`${i + 1}`, 44, ry);
      ctx.fillStyle = "#1e293b";
      ctx.font = "18px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
      const shown = name.length > 22 ? `${name.slice(0, 22)}…` : name;
      ctx.fillText(shown, 72, ry);
    });
  }

  // 底部累计
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(0, H - 96, W, 96);
  ctx.fillStyle = "#0f172a";
  ctx.font = "18px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  ctx.fillText(`累计掌握 ${r.totalMastered} / ${r.totalItems} 题`, 44, H - 52);
  ctx.fillStyle = "#64748b";
  ctx.font = "14px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  ctx.fillText("错题复习 · 间隔重做 · 扫清盲点", 44, H - 28);
}

export function WeeklyReportCard({ data }: { data: Report }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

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

      <div className="overflow-hidden rounded-xl border bg-card p-3">
        <div className="mx-auto w-fit max-w-full overflow-x-auto">
          <canvas ref={canvasRef} className="rounded-lg shadow-sm" />
        </div>
      </div>
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <FileText className="h-3.5 w-3.5" />
        "新掌握"以本周有作答且当前已连续答对 2 次的题估算；点「保存周报图片」可分享给家长。
      </p>
    </div>
  );
}
