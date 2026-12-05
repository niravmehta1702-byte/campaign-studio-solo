-- Campaign Studio Solo, Layer 1
create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  client_name text not null,
  brand_name text not null,
  month_start date not null,
  current_stage text not null default 'brief' check (current_stage in ('brief','calendar','ideas','done')),
  created_at timestamptz not null default now()
);

create table public.campaign_versions (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  stage text not null check (stage in ('brief','calendar','ideas')),
  version_no int not null,
  content jsonb not null,
  status text not null default 'in_review' check (status in ('in_review','approved','superseded')),
  created_by text not null default 'human' check (created_by in ('human','ai')),
  created_at timestamptz not null default now(),
  unique (campaign_id, stage, version_no)
);

create table public.campaign_approvals (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  version_id uuid not null references public.campaign_versions(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  decision text not null check (decision in ('approved','changes_requested')),
  note text,
  approver_email text default (auth.jwt() ->> 'email'),
  created_at timestamptz not null default now()
);

create index on public.campaign_versions (campaign_id, stage, version_no desc);
create index on public.campaign_approvals (campaign_id);
create index on public.campaigns (owner_id);
create index on public.campaign_versions (owner_id);
create index on public.campaign_approvals (owner_id);
create index on public.campaign_approvals (version_id);

-- Approved content can never be changed: only its status may move to 'superseded'
create function public.protect_approved_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'approved' and (new.content is distinct from old.content or new.status not in ('approved','superseded')) then
    raise exception 'Approved versions cannot be edited. Create a new version instead.';
  end if;
  return new;
end $$;
create trigger protect_approved before update on public.campaign_versions
for each row execute function public.protect_approved_version();

-- Row-level security: each user sees only their own rows
alter table public.campaigns enable row level security;
alter table public.campaign_versions enable row level security;
alter table public.campaign_approvals enable row level security;

create policy "own campaigns" on public.campaigns for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create policy "read own versions" on public.campaign_versions for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "add own versions" on public.campaign_versions for insert to authenticated
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.campaigns c where c.id = campaign_id and c.owner_id = (select auth.uid())));
create policy "update own versions" on public.campaign_versions for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- Approvals are a permanent trail: read and add only, never change or delete
create policy "read own approvals" on public.campaign_approvals for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "add own approvals" on public.campaign_approvals for insert to authenticated
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.campaigns c where c.id = campaign_id and c.owner_id = (select auth.uid())));
