-- =====================================================================
-- ORDERBOOK BOT — payment submissions table
-- Run once in Supabase: Dashboard > SQL Editor > New query > paste > Run.
-- Safe to run again: everything uses "if not exists" / "or replace".
--
-- Security model
--   * Row Level Security is ON and there are NO policies, so the public
--     anon/publishable key and signed-in users (role "authenticated")
--     can't read or write this table at all, even if they call the
--     Supabase API directly.
--   * Only the Node server touches it, using the secret / service_role
--     key kept in Render's environment variables (never in the browser).
--   * The server checks the customer's login itself and only ever shows
--     a customer their own submissions.
-- =====================================================================

create table if not exists public.payment_submissions (
  id              text primary key,                         -- e.g. OB-7FD5D2BEF3
  user_id         uuid references auth.users (id) on delete set null,
  email           text,
  username        text,
  method          text not null check (method in ('usdt-trc20', 'usdt-bep20', 'btc')),
  network         text not null,
  address         text not null,                            -- the address shown to the customer
  txid            text not null check (char_length(txid) between 64 and 66),
  price_usd       numeric(12, 2) not null,
  expected_amount numeric(24, 8),
  btc_rate        numeric(20, 2),
  quoted_amount   numeric(24, 8),
  status          text not null default 'pending'
                  check (status in ('pending', 'approved', 'rejected', 'superseded')),
  ip_hash         text,
  chain_check     jsonb,
  history         jsonb not null default '[]'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.payment_submissions is
  'ORDERBOOK BOT crypto payment submissions. Written only by the Node server (service role). Submitting never means paid: only status = approved does.';

-- A transaction ID can be live (waiting or approved) on only one submission.
create unique index if not exists payment_submissions_live_txid
  on public.payment_submissions (txid)
  where status in ('pending', 'approved');

create index if not exists payment_submissions_user_created
  on public.payment_submissions (user_id, created_at desc);

create index if not exists payment_submissions_status_created
  on public.payment_submissions (status, created_at desc);

-- Lock the table down: RLS on, no policies, no grants for public roles.
alter table public.payment_submissions enable row level security;
revoke all on table public.payment_submissions from anon, authenticated;
grant select, insert, update, delete on table public.payment_submissions to service_role;

-- ---------------------------------------------------------------------
-- create_payment_submission: one atomic step that retires the customer's
-- earlier pending submission and records the new one. If the transaction
-- ID is already live elsewhere, the unique index raises error 23505 and
-- nothing changes.
-- ---------------------------------------------------------------------
create or replace function public.create_payment_submission(p jsonb)
returns public.payment_submissions
language plpgsql
security invoker
set search_path = public
as $$
declare
  r public.payment_submissions;
begin
  update public.payment_submissions
     set status = 'superseded',
         updated_at = now(),
         history = history || jsonb_build_array(jsonb_build_object(
           'at', now(), 'status', 'superseded', 'by', 'customer',
           'note', 'replaced by ' || (p ->> 'id')))
   where user_id = (p ->> 'user_id')::uuid
     and status = 'pending';

  insert into public.payment_submissions (
    id, user_id, email, username, method, network, address, txid,
    price_usd, expected_amount, btc_rate, quoted_amount, ip_hash, history,
    created_at, updated_at
  ) values (
    p ->> 'id',
    (p ->> 'user_id')::uuid,
    p ->> 'email',
    p ->> 'username',
    p ->> 'method',
    p ->> 'network',
    p ->> 'address',
    p ->> 'txid',
    (p ->> 'price_usd')::numeric,
    (p ->> 'expected_amount')::numeric,
    (p ->> 'btc_rate')::numeric,
    (p ->> 'quoted_amount')::numeric,
    p ->> 'ip_hash',
    jsonb_build_array(jsonb_build_object('at', now(), 'status', 'pending', 'by', 'customer')),
    now(), now()
  )
  returning * into r;

  return r;
end;
$$;

revoke execute on function public.create_payment_submission(jsonb) from public, anon, authenticated;
grant execute on function public.create_payment_submission(jsonb) to service_role;
