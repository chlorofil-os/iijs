-- The engine emits one untaxed difference line when the displayed amounts do
-- not add up to the payable premium. Keep ordinary tax groups mandatory.
create function quotes.premium_lines_match(lines jsonb, policy text, net numeric, tax numeric, payable numeric)
returns boolean language plpgsql immutable strict parallel safe as $$
declare
  item jsonb;
  line_total numeric := 0;
  adjustment numeric := 0;
  count_taxed integer := 0;
begin
  if not platform.jsonb_array_of_objects_ok(lines, array['code','amount'], array['amount','base'], 2) then
    return false;
  end if;
  for item in select value from jsonb_array_elements(lines) loop
    if not platform.jsonb_is_decimal_string(item->'amount', 2)
      or jsonb_typeof(item->'code') is distinct from 'string' then
      return false;
    end if;
    if item->>'code' = 'round_off' then
      if adjustment <> 0 or item ? 'tax_group' or item->>'section' is distinct from 'OTHER'
        or policy = 'LINE_HALF_UP' then return false; end if;
      adjustment := (item->>'amount')::numeric;
      if adjustment = 0 then return false; end if;
    else
      if jsonb_typeof(item->'tax_group') is distinct from 'string'
        or btrim(item->>'tax_group') = '' then return false; end if;
      count_taxed := count_taxed + 1;
      line_total := line_total + (item->>'amount')::numeric;
    end if;
  end loop;
  return count_taxed > 0 and net = line_total and payable = net + tax + adjustment
    and (policy <> 'WHOLE_RUPEE_HALF_UP' or payable = round(net + tax))
    and (policy <> 'END_HALF_UP' or abs(adjustment) <= 0.01 * count_taxed);
end $$;
comment on function quotes.premium_lines_match(jsonb, text, numeric, numeric, numeric) is
  'Reconcile displayed premium lines, GST and one optional untaxed rounding adjustment with the declared payable amount.';
grant execute on function quotes.premium_lines_match(jsonb, text, numeric, numeric, numeric) to calc_app, calc_readonly;

alter table quotes.quotes
  drop constraint ck_quotes_premium_lines,
  drop constraint ck_quotes_final_premium,
  add constraint ck_quotes_final_premium check (
    quotes.premium_lines_match(premium_lines, rounding_policy, net_premium_amount, gst_total_amount, final_premium_amount)),
  add column gst_groups jsonb,
  add constraint ck_quotes_gst_groups check (gst_groups is null or jsonb_typeof(gst_groups) = 'array');
comment on constraint ck_quotes_final_premium on quotes.quotes is
  'Displayed priced lines sum to net. Payable equals net plus GST plus any permitted untaxed rounding adjustment.';
comment on column quotes.quotes.final_premium_amount is 'Payable premium in INR including GST and the declared rounding adjustment.';
comment on column quotes.quotes.gst_groups is 'Ordered tax groups at calculation time. NULL for earlier snapshots that stored the GST total alone.';
comment on constraint ck_quotes_gst_groups on quotes.quotes is 'A saved tax breakdown is an ordered JSON array.'
