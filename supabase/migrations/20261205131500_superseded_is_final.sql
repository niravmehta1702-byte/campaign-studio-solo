-- A superseded version can never come back (e.g. approved from a stale screen).
create or replace function public.protect_approved_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'approved' and (new.content is distinct from old.content or new.status not in ('approved','superseded')) then
    raise exception 'Approved versions cannot be edited. Create a new version instead.';
  end if;
  if old.status = 'superseded' and (new.status <> 'superseded' or new.content is distinct from old.content) then
    raise exception 'This version was replaced by a newer one. Refresh the page.';
  end if;
  return new;
end $$;
