"use client";

/**
 * 认可度 / 题目价值星级评分（0~5）。
 *
 * - 只读模式（readOnly）：直接展示历史评分，锁定卷/回显用。
 * - 交互模式：点第 n 颗设为 n 星；再点一次当前星可清除回 0（允许不打）。
 * - 纯展示组件：值的变化交给父级 onChange，是否持久化由父级决定
 *   （批改页随整页提交、解析页即时 PATCH，两种节奏共用这一个组件）。
 */
import { Star } from "lucide-react";

const STARS = [1, 2, 3, 4, 5];

export function RatingStars({
    value,
    onChange,
    readOnly = false,
    size = 20,
    label = "题目价值评分",
}: {
    value: number | null | undefined;
    onChange?: (rating: number) => void;
    readOnly?: boolean;
    size?: number;
    label?: string;
}) {
    const current = Number(value) || 0;
    return (
        <div
            className="inline-flex items-center gap-0.5"
            role={readOnly ? "img" : "group"}
            aria-label={`${label}：${current} / 5 星`}
        >
            {STARS.map((n) => {
                const filled = n <= current;
                const star = (
                    <Star
                        size={size}
                        strokeWidth={1.8}
                        className={
                            filled
                                ? "fill-amber-400 text-amber-400"
                                : "fill-transparent text-slate-300"
                        }
                        aria-hidden="true"
                    />
                );
                if (readOnly || !onChange) {
                    return <span key={n} className="inline-flex">{star}</span>;
                }
                return (
                    <button
                        key={n}
                        type="button"
                        onClick={() => onChange(current === n ? 0 : n)}
                        title={current === n ? `清除评分（当前 ${n} 星）` : `打 ${n} 星`}
                        aria-label={current === n ? `清除评分（当前 ${n} 星）` : `打 ${n} 星`}
                        aria-pressed={filled}
                        className="inline-flex rounded p-0.5 transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                    >
                        {star}
                    </button>
                );
            })}
        </div>
    );
}
