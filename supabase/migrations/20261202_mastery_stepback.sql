-- =====================================================================
-- 2026-12-02: 熟练度算法调整——「答对就算会 + 答错退一步」
-- 旧：连续答对 ≥2 才掌握，答错直接归零（过于苛刻）。
-- 新：答对熟练度 +1、答错退一步（-1，下限 0）；熟练度 ≥1 即算掌握。
--     曾答对过但熟练度退回 0 的题 = 「会过又忘了」，档位 steady。
--
-- 本迁移只覆盖 paper_submit（试卷批改写入路径），与前端 recordAttempt 同口径。
-- 基于 20261129_item_rating.sql 版本逐字复制，仅改两处：
--   ① 熟练度差分：答错 v_streak := 0  →  greatest(v_streak - 1, 0)；
--   ② masteryLevel 派生：streak>=3→2,>=2→1  →  streak>=1→2, 曾答对→1, else 0。
-- paper_read 与 rating 列不受影响，无需重复创建。
-- =====================================================================
begin;

create or replace function public.paper_submit(
  p_code text,
  p_results jsonb
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_paper public."ExamPaper"%rowtype;
  v_res jsonb;
  v_old text;
  v_new text;
  v_e record;
  v_rating int;
  v_correct int := 0;
  v_total int := 0;
  v_cc int;
  v_wc int;
  v_streak int;
  v_mastery int;
  v_is_correct boolean;
  v_is_skip boolean;
begin
  select * into v_paper from public."ExamPaper" where code = p_code;
  if not found then
    return jsonb_build_object('error', 'PAPER_NOT_FOUND');
  end if;

  for v_res in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb))
  loop
    v_new := v_res->>'verdict';
    -- correct / wrong / blank(未做→skip) / mastered 都是合法判定
    if v_new not in ('correct', 'wrong', 'blank', 'mastered') then
      continue;
    end if;

    select "verdict" into v_old
      from public."ExamPaperItem"
     where "paperCode" = p_code and "errorItemId" = v_res->>'errorItemId';
    if not found then
      continue;
    end if;

    v_total := v_total + 1;
    v_is_correct := (v_new = 'correct' or v_new = 'mastered');
    v_is_skip := (v_new = 'blank');
    -- 计分：只有答对（含完全掌握）计分；未做 blank 不得分
    if v_is_correct then v_correct := v_correct + 1; end if;

    -- 写卷面结果（覆盖）
    update public."ExamPaperItem"
       set verdict = v_new, "judgedAt" = now()
     where "paperCode" = p_code and "errorItemId" = v_res->>'errorItemId';

    -- 熟练度差分：先撤销旧 verdict 的贡献，再加上新 verdict 的贡献
    if v_old is distinct from v_new then
      select * into v_e from public."ErrorItem" where id = v_res->>'errorItemId';
      if found then
        v_cc := coalesce(v_e."correctCount", 0);
        v_wc := coalesce(v_e."wrongCount", 0);

        -- 撤销旧：correct 与 mastered 算「对」；只有 wrong 算「错」。
        -- blank（未做）从未加减过 wrongCount，撤销时也不减，避免误扣。
        if v_old = 'correct' or v_old = 'mastered' then v_cc := v_cc - 1;
        elsif v_old = 'wrong' then v_wc := v_wc - 1; end if;

        -- 加新：答对加 correct；只有「错」加 wrong；blank 不加任何计数。
        if v_is_correct then v_cc := v_cc + 1;
        elsif v_new = 'wrong' then v_wc := v_wc + 1; end if;
        v_cc := greatest(v_cc, 0);
        v_wc := greatest(v_wc, 0);

        -- 熟练度：答对 +1；判错退一步（-1，下限 0）；未做 blank 保持原值。
        if v_is_correct then
          v_streak := coalesce(v_e."correctStreak", 0) + 1;
        elsif v_new = 'wrong' then
          v_streak := greatest(coalesce(v_e."correctStreak", 0) - 1, 0);
        else
          v_streak := coalesce(v_e."correctStreak", 0);
        end if;

        -- 掌握档位（与四档对齐）：
        --  - mastered → 归档 masteryLevel=3，熟练度至少 1；
        --  - blank（未做）→ 保持原 masteryLevel，不归档也不降级；
        --  - 原已归档且新判为对 → 保持归档；
        --  - 已掌握(熟练度≥1)→2；会过又忘了(曾答对但退回0)→1；其余→0。
        if v_new = 'mastered' then
          v_mastery := 3;
          v_streak  := greatest(v_streak, 1);
        elsif v_is_skip then
          v_mastery := coalesce(v_e."masteryLevel", 0);
        elsif coalesce(v_e."masteryLevel", 0) >= 3 and v_is_correct then
          v_mastery := 3;
        elsif v_streak >= 1 then
          v_mastery := 2;
        elsif v_cc >= 1 then
          v_mastery := 1;
        else
          v_mastery := 0;
        end if;

        update public."ErrorItem"
           set "correctCount" = v_cc,
               "wrongCount" = v_wc,
               "correctStreak" = v_streak,
               "masteryLevel" = v_mastery,
               "lastResult" = case when v_new = 'mastered' then 'correct'
                                   when v_is_correct then 'correct'
                                   when v_is_skip then 'skip'
                                   else 'wrong' end,
               "lastAttemptAt" = now(),
               "updatedAt" = now(),
               "mistakeStatus" = case when v_is_correct or v_is_skip
                                      then "mistakeStatus" else 'wrong_attempt' end
         where id = v_res->>'errorItemId';
      end if;
    end if;

    -- 认可度评分：独立写入，不参与上面的计分/掌握度差分。
    -- 1~5 才落库；0（未打星 / 非法值）保持原值，允许整页提交时部分题不打。
    v_rating := nullif(v_res->>'rating', '')::int;
    if v_rating between 1 and 5 then
      update public."ErrorItem"
         set "rating" = v_rating
       where id = v_res->>'errorItemId';
    end if;
  end loop;

  -- 分数：答对（含 mastered）/ 题数 × 100，四舍五入；未做 blank 按不得分
  update public."ExamPaper"
     set "score" = case when v_paper."itemCount" > 0
                        then round(v_correct::numeric / v_paper."itemCount"::numeric * 100)::int
                        else 0 end,
         "correctCount" = v_correct,
         "submittedAt" = now()
   where code = p_code;

  return jsonb_build_object(
    'ok', true,
    'score', case when v_paper."itemCount" > 0
                  then round(v_correct::numeric / v_paper."itemCount"::numeric * 100)::int
                  else 0 end,
    'correctCount', v_correct,
    'total', v_paper."itemCount"
  );
end;
$function$;

commit;
