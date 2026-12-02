-- =====================================================================
-- 2026-12-02: 图片保存改走 POST RPC，绕开华为 ArkWeb 上 PATCH 失败
-- 背景：详情页编辑大图保存，在华为 ArkWeb(HuaweiBrowser/6.1) 上报
--   「Failed to fetch」，请求体仅 324KB，桌面浏览器同流程成功。日志确认
--   bridge 内部 PATCH 到 Supabase 的 fetch 抛网络层 TypeError；GET/POST
--   （试卷提交、AI 生成、评分）在该环境均正常，唯独写图 PATCH 失败。
-- 方案：新增 SECURITY DEFINER 函数，只更新 originalImageUrl/updatedAt，
--   用 POST 调用（与已验证可用的 paper_submit 同机制），彻底绕开 PATCH。
-- 安全：函数内部用 auth.uid() 查 User.auth_user_id 得到应用用户 ID，
--   再校验题目 owner 归属；前端无法伪造 userId，只传 id + 图片。
-- =====================================================================
begin;

create or replace function public.save_error_image(
  p_id text,
  p_image text
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_owner text;      -- 题目归属的应用用户 ID
  v_app_uid text;    -- 当前登录者对应的应用用户 ID
begin
  select "userId" into v_owner from public."ErrorItem" where id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'ITEM_NOT_FOUND');
  end if;

  -- 从 auth.uid() 反查应用用户 ID（单点权威，前端无法伪造）
  select id into v_app_uid from public."User"
   where "auth_user_id" = auth.uid() limit 1;

  if v_app_uid is null or v_app_uid is distinct from v_owner then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN');
  end if;
  if p_image is null or length(p_image) = 0 then
    return jsonb_build_object('ok', false, 'error', 'EMPTY_IMAGE');
  end if;

  update public."ErrorItem"
     set "originalImageUrl" = p_image,
         "updatedAt" = now()
   where id = p_id;

  return jsonb_build_object('ok', true, 'id', p_id);
end;
$function$;

grant execute on function public.save_error_image(text, text) to authenticated;

commit;
