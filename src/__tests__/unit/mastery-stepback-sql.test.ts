/**
 * 熟练度算法「答对就算会 + 答错退一步」的数据库写入路径契约测试。
 *
 * paper_submit 是试卷批改的写入口，与前端 recordAttempt 必须同口径。
 * 本测试锁住新迁移 20261202_mastery_stepback.sql 覆盖后的关键算法点，
 * 防止后续有人改 SQL 时把口径改回旧的「连对2次 / 答错归零」。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf-8");

describe("paper_submit 新熟练度算法（20261202_mastery_stepback）", () => {
  const sql = read("../supabase/migrations/20261202_mastery_stepback.sql");

  it("迁移用 create or replace 覆盖 paper_submit", () => {
    expect(sql).toContain("create or replace function public.paper_submit(");
  });

  it("答错退一步而非归零：streak = greatest(原值 - 1, 0)", () => {
    expect(sql).toContain('v_streak := greatest(coalesce(v_e."correctStreak", 0) - 1, 0);');
    expect(sql).not.toMatch(/elsif v_new = 'wrong' then\s*\n\s*v_streak := 0;/);
  });

  it("答对 +1，掌握门槛降为 streak≥1", () => {
    expect(sql).toContain('v_streak := coalesce(v_e."correctStreak", 0) + 1;');
    expect(sql).toContain("elsif v_streak >= 1 then");
  });

  it("会过又忘了（曾答对但退回0）派生 masteryLevel=1", () => {
    expect(sql).toContain("elsif v_cc >= 1 then");
  });

  it("mastered 归档时熟练度至少置 1（不再是 2）", () => {
    expect(sql).toContain("v_streak  := greatest(v_streak, 1);");
  });

  it("blank（未做）保持熟练度与 masteryLevel 不变", () => {
    expect(sql).toContain("v_streak := coalesce(v_e.\"correctStreak\", 0);");
    expect(sql).toContain("v_mastery := coalesce(v_e.\"masteryLevel\", 0);");
  });
});
