
-- TrustWeave: users table
create table if not exists public.users (
    id uuid primary key default gen_random_uuid(),
    email varchar(254) not null,
    name varchar(80) not null,
    password_hash text not null,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    constraint users_email_key unique (email),
    constraint users_email_lowercase check (email = lower(email))
);

alter table public.users enable row level security;
revoke all on public.users from anon, authenticated;
