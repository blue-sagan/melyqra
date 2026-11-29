-- Regression test for destinations_updated trigger.
-- Runs in a transaction and leaves no rows behind.
begin;

do $$
declare
  v_merchant_id uuid;
  v_status text;
  v_updated_at timestamptz;
begin
  select id into v_merchant_id from public.merchants order by created_at limit 1;
  if v_merchant_id is null then
    raise exception 'No merchant fixture available';
  end if;

  insert into public.destinations (id, merchant_id, type, shortcode, passkey_encrypted)
  values ('TEST-DESTINATION-UPDATED-AT', v_merchant_id, 'paybill', '999999', 'test-envelope');

  update public.destinations
     set status = 'disabled'
   where id = 'TEST-DESTINATION-UPDATED-AT';

  select status, updated_at into v_status, v_updated_at
    from public.destinations
   where id = 'TEST-DESTINATION-UPDATED-AT';

  if v_status <> 'disabled' or v_updated_at is null then
    raise exception 'Destination status/update timestamp regression';
  end if;
end;
$$;

rollback;
