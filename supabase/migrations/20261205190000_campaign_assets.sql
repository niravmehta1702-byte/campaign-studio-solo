-- Record of files uploaded to the private campaign-assets bucket (reference files, finished Reel videos).
create table if not exists public.campaign_assets (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  stage text not null check (stage in ('reference','generated')),
  object_path text not null,
  file_name text,
  content_type text,
  created_at timestamptz not null default now()
);
create index if not exists campaign_assets_campaign_idx on public.campaign_assets(campaign_id);
alter table public.campaign_assets enable row level security;
create policy "own assets read" on public.campaign_assets for select to authenticated using (owner_id = (select auth.uid()));
create policy "own assets add" on public.campaign_assets for insert to authenticated
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.campaigns c where c.id = campaign_id and c.owner_id = (select auth.uid()))
    and split_part(object_path,'/',1) = (select auth.uid())::text);
create policy "own assets remove" on public.campaign_assets for delete to authenticated using (owner_id = (select auth.uid()));
