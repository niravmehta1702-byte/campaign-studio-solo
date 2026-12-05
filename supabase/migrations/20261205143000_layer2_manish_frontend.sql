-- Layer 2: Manish's Campaign Studio frontend on the solo backend (6 stages).
-- Applied 5 Dec 2026 via Supabase MCP as migration "layer2_manish_frontend".
alter table public.campaigns
  add column campaign_name text,
  add column brief jsonb,
  add column status text not null default 'draft',
  add column updated_at timestamptz not null default now();
alter table public.campaigns drop constraint campaigns_current_stage_check;
alter table public.campaigns add constraint campaigns_current_stage_check
  check (current_stage in ('brief','research','calendar','ideas','creative','done'));

alter table public.campaign_versions add column review_note text;
alter table public.campaign_versions drop constraint campaign_versions_stage_check;
alter table public.campaign_versions add constraint campaign_versions_stage_check
  check (stage in ('brief','research','calendar','ideas','creative'));
alter table public.campaign_versions drop constraint campaign_versions_status_check;
alter table public.campaign_versions add constraint campaign_versions_status_check
  check (status in ('in_review','approved','changes_requested','superseded'));

alter table public.campaign_approvals add column stage text;

-- Closes the known gap: every new version starts in review.
create or replace function public.new_version_starts_in_review() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status <> 'in_review' then
    raise exception 'New versions start in review. Approve them as a separate step.';
  end if;
  return new;
end $$;
create trigger new_version_in_review before insert on public.campaign_versions
for each row execute function public.new_version_starts_in_review();

create or replace function public.protect_approved_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'approved' and (new.content is distinct from old.content or new.status not in ('approved','superseded')) then
    raise exception 'Approved versions cannot be edited. Create a new version instead.';
  end if;
  if old.status in ('superseded','changes_requested') and (new.status <> old.status or new.content is distinct from old.content) then
    raise exception 'This version is closed. Create a new version instead.';
  end if;
  return new;
end $$;

insert into storage.buckets (id, name, public) values ('campaign-assets', 'campaign-assets', false)
on conflict (id) do nothing;
create policy "read own assets" on storage.objects for select to authenticated
  using (bucket_id = 'campaign-assets' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "add own assets" on storage.objects for insert to authenticated
  with check (bucket_id = 'campaign-assets' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "replace own assets" on storage.objects for update to authenticated
  using (bucket_id = 'campaign-assets' and (storage.foldername(name))[1] = (select auth.uid())::text);
