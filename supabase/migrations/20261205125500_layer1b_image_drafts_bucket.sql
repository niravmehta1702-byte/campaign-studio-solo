-- Private bucket for AI image drafts; files live under <user id>/<campaign id>/...
insert into storage.buckets (id, name, public) values ('campaign-images', 'campaign-images', false)
on conflict (id) do nothing;

create policy "read own images" on storage.objects for select to authenticated
  using (bucket_id = 'campaign-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "add own images" on storage.objects for insert to authenticated
  with check (bucket_id = 'campaign-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "replace own images" on storage.objects for update to authenticated
  using (bucket_id = 'campaign-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
