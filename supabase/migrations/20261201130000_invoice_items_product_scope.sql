-- invoice_items.product_id is a foreign key to products. A service or procedure
-- line carries its own catalog identity in item_type and the stored description;
-- its UUID is not a product UUID. The desk used to send the service/procedure id
-- in product_id, so the FK refused the whole invoice. Normalise every writer,
-- including clients that are still on the old bundle.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public._tg_invoice_items_product_scope()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if NEW.item_type <> 'product'::public.invoice_item_type then
    NEW.product_id := null;
  end if;
  return NEW;
end;
$function$;

revoke all on function public._tg_invoice_items_product_scope()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_invoice_items_product_scope on public.invoice_items;
create trigger trg_invoice_items_product_scope
before insert or update of item_type, product_id on public.invoice_items
for each row execute function public._tg_invoice_items_product_scope();

commit;
