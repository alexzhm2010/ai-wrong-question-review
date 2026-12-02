-- =====================================================================
-- 2026-12-02: 大图分片上传，绕开华为 ArkWeb 对大 body 请求的限制
-- 背景：详情页编辑大图在华为 ArkWeb(HuaweiBrowser/6.1) 上报「Failed to fetch」。
--   图片仅 324KB，桌面/夸克(标准 Chromium)均成功；日志确认 bridge 内部
--   fetch 到 Supabase 在携带大 body 时抛网络层 TypeError，PATCH 与 POST RPC
--   均失败。判定为 ArkWeb 对单次大 body 跨域请求的阈值限制。
-- 方案：把 base64 切成小块逐片写入临时表，收齐后用 RPC 拼接落到 ErrorItem。
--   每片远小于阈值，规避限制；拼接与归属校验全在服务端完成。
-- 安全：分片表 RLS 拒绝直接读写，只经 SECURITY DEFINER 函数访问；函数内
--   用 auth.uid() 反查应用用户校验题目归属；临时分片写后即时清理。
-- =====================================================================
begin;

-- ---------- 临时分片表 ----------
create table if not exists public."ImageUploadChunk" (
  "uploadId"   text        not null,
  "itemId"     text        not null,
  seq          int         not null,
  total        int         not null,
  "chunk"      text        not null,
  "createdAt"  timestamptz not null default now(),
  primary key ("uploadId", seq)
);

alter table public."ImageUploadChunk" enable row level security;

-- 不开放任何直接读写策略：所有访问都走 security definer 函数。
-- 兜底清理：超过 1 小时的孤儿分片由函数按需清理。

create or replace function public.save_error_image_chunk(
  p_id        text,
  p_upload_id text,
  p_seq       int,
  p_total     int,
  p_chunk     text
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_owner    text;
  v_app_uid  text;
  v_count    int;
  v_full     text;
begin
  if p_seq is null or p_total is null or p_total < 1 or p_seq < 0 or p_seq >= p_total then
    return jsonb_build_object('ok', false, 'error', 'BAD_SEQ');
  end if;
  if p_chunk is null or length(p_chunk) = 0 then
    return jsonb_build_object('ok', false, 'error', 'EMPTY_CHUNK');
  end if;

  select "userId" into v_owner from public."ErrorItem" where id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'ITEM_NOT_FOUND');
  end if;
  select id into v_app_uid from public."User"
   where "auth_user_id" = auth.uid() limit 1;
  if v_app_uid is null or v_app_uid is distinct from v_owner then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN');
  end if;

  -- 先清同 uploadId 的过期分片（>1 小时），避免重名残留
  delete from public."ImageUploadChunk"
   where "uploadId" = p_upload_id and "createdAt" < now() - interval '1 hour';

  insert into public."ImageUploadChunk" ("uploadId", "itemId", seq, total, "chunk")
  values (p_upload_id, p_id, p_seq, p_total, p_chunk)
  on conflict ("uploadId", seq)
  do update set "chunk" = excluded."chunk", "createdAt" = now();

  select count(*) into v_count
    from public."ImageUploadChunk"
   where "uploadId" = p_upload_id and "itemId" = p_id;

  -- 收齐：按序拼接、落库、清理分片
  if v_count >= p_total then
    select string_agg("chunk", '' order by seq) into v_full
      from public."ImageUploadChunk"
     where "uploadId" = p_upload_id and "itemId" = p_id;
    if v_full is null or length(v_full) = 0 then
      return jsonb_build_object('ok', false, 'error', 'EMPTY_ASSEMBLY');
    end if;
    update public."ErrorItem"
       set "originalImageUrl" = v_full, "updatedAt" = now()
     where id = p_id;
    delete from public."ImageUploadChunk" where "uploadId" = p_upload_id;
    return jsonb_build_object('ok', true, 'done', true, 'id', p_id, 'length', length(v_full));
  end if;

  return jsonb_build_object('ok', true, 'done', false, 'received', v_count, 'total', p_total);
end;
$function$;

grant execute on function public.save_error_image_chunk(text, text, int, int, text) to authenticated;

commit;
