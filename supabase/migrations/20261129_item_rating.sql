-- =====================================================================
-- 2026-11-29: 错题新增「认可度 / 题目价值质量」星级评分
-- 需求：每道错题可打 1~5 星，0 表示未打；纯标识字段，不影响得分与出题。
--   * 批改页：随整页提交，一颗不打也允许（rating=0 保持原值不覆盖）；
--   * 解析页：顶部「举一反三」旁即时 PATCH；
--   * 已批改锁定卷：paper_read 带出历史评分，前端只读展示。
-- 说明：
--   * rating 是「题目本身值不值得反复练」的评价，与对错/掌握度完全解耦，
--     paper_submit 只写入这一列，不碰任何计数、连对、掌握档位。
--   * 覆盖 paper_read：left join ErrorItem 带出 rating，供批改页回显。
--   * 覆盖 paper_submit：基于 20261126 版本（blank=skip、mastered 归档），
--     仅在函数末尾追加 rating 独立写入，其余逻辑逐字保留。
-- =====================================================================
begin;

-- ---------- 列 + 约束 ----------
alter table public."ErrorItem"
  add column if not exists "rating" integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'ErrorItem_rating_range'
  ) then
    alter table public."ErrorItem"
      add constraint "ErrorItem_rating_range" check ("rating" >= 0 and "rating" <= 5);
  end if;
end $$;

-- ---------- paper_read：带出每题 rating ----------
create or replace function public.paper_read(p_code text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_paper public."ExamPaper"%rowtype;
  v_items jsonb;
begin
  select * into v_paper from public."ExamPaper" where code = p_code;
  if not found then
    return jsonb_build_object('error', 'PAPER_NOT_FOUND');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'errorItemId', eii."errorItemId",
    'orderIndex',  eii."orderIndex",
    'shortCode',   eii."shortCode",
    'answer',      eii."answerSnapshot",
    'imageUrl',    eii."imageUrl",
    'questionText',eii."questionText",
    'verdict',     eii.verdict,
    'rating',      coalesce(ei."rating", 0)
  ) order by eii."orderIndex"), '[]'::jsonb)
  into v_items
  from public."ExamPaperItem" eii
  left join public."ErrorItem" ei on ei.id = eii."errorItemId"
  where eii."paperCode" = p_code;

  return jsonb_build_object(
    'code',         v_paper.code,
    'paperNo',      v_paper."paperNo",
    'subjectNames', v_paper."subjectNames",
    'itemCount',    v_paper."itemCount",
    'score',        v_paper."score",
    'correctCount', v_paper."correctCount",
    'submittedAt',  v_paper."submittedAt",
    'items',        v_items
  );
end;
$function$;

-- ---------- paper_submit：保留 20261126 全部逻辑，末尾追加 rating 独立写入 ----------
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
        -- blank（未做）在新规则下从未加减过 wrongCount，撤销时也不减，避免误扣。
        if v_old = 'correct' or v_old = 'mastered' then v_cc := v_cc - 1;
        elsif v_old = 'wrong' then v_wc := v_wc - 1; end if;

        -- 加新：答对加 correct；只有「错」加 wrong；blank 不加任何计数。
        if v_is_correct then v_cc := v_cc + 1;
        elsif v_new = 'wrong' then v_wc := v_wc + 1; end if;
        v_cc := greatest(v_cc, 0);
        v_wc := greatest(v_wc, 0);

        -- 连对：答对 +1；判错清零；未做 blank 保持原值（不打断连对）
        if v_is_correct then
          v_streak := coalesce(v_e."correctStreak", 0) + 1;
        elsif v_new = 'wrong' then
          v_streak := 0;
        else
          v_streak := coalesce(v_e."correctStreak", 0);
        end if;

        -- 掌握档位：
        --  - mastered → 归档 masteryLevel=3，streak 至少 2；
        --  - blank（未做）→ 保持原 masteryLevel，不归档也不降级；
        --  - 原已归档且新判为对 → 保持归档；
        --  - 其它与 recordAttempt 一致 streak>=3→2, >=2→1, else 0。
        if v_new = 'mastered' then
          v_mastery := 3;
          v_streak  := greatest(v_streak, 2);
        elsif v_is_skip then
          v_mastery := coalesce(v_e."masteryLevel", 0);
        elsif coalesce(v_e."masteryLevel", 0) >= 3 and v_is_correct then
          v_mastery := 3;
        elsif v_streak >= 3 then v_mastery := 2;
        elsif v_streak >= 2 then v_mastery := 1;
        else v_mastery := 0;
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
