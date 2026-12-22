-- Run once in the Supabase SQL editor to enable cloud backup.

create table if not exists public.backups (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  shop_id        text not null,
  shop_name      text not null,
  schema_version int  not null,
  payload        jsonb not null,
  created_at     timestamptz not null default now()
);
create index if not exists backups_owner_idx on public.backups (user_id, shop_id, created_at desc);

alter table public.backups enable row level security;
grant select, insert, delete on public.backups to authenticated;

create policy "read own backups"   on public.backups for select to authenticated using (user_id = (select auth.uid()));
create policy "add own backups"    on public.backups for insert to authenticated with check (user_id = (select auth.uid()));
create policy "delete own backups" on public.backups for delete to authenticated using (user_id = (select auth.uid()));

-- Keep the 5 newest copies of each shop, plus the last copy of each of the latest 30 days.
create or replace function public.prune_backups() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.backups b
   where b.user_id = new.user_id and b.shop_id = new.shop_id
     and b.id not in (
       select id from public.backups
        where user_id = new.user_id and shop_id = new.shop_id
        order by created_at desc limit 5)
     and b.id not in (
       select id from (
         select distinct on (created_at::date) id, created_at from public.backups
          where user_id = new.user_id and shop_id = new.shop_id
          order by created_at::date desc, created_at desc) daily
        order by created_at desc limit 30);
  return null;
end $$;

drop trigger if exists prune_backups on public.backups;
create trigger prune_backups after insert on public.backups
  for each row execute function public.prune_backups();

-- Product photos: private, each account can only touch its own folder.
insert into storage.buckets (id, name, public) values ('photos', 'photos', false)
on conflict (id) do nothing;

create policy "own photos read"   on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own photos write"  on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own photos update" on storage.objects for update to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
