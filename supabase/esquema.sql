-- Mis 300 horas: datos, permisos, notificaciones y resumen semanal.
-- Pégalo entero en Supabase > SQL Editor y pulsa Run. Se puede repetir sin perder datos.

create extension if not exists pg_net;
create extension if not exists pg_cron;
create schema if not exists privado;

/* ===== Tablas ===== */

-- Quién es quién. Sin fila aquí, una cuenta no ve nada.
create table if not exists public.personas (
  user_id uuid primary key references auth.users (id) on delete cascade,
  rol text not null check (rol in ('intern', 'tutor'))
);

-- Todo lo que guarda la app: días, ajustes, confirmaciones y mensajes.
create table if not exists public.docs (
  col text not null check (col in ('days', 'cfg', 'ok', 'msgs')),
  id text not null check (length(id) between 1 and 100),
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 200000),
  updated_at timestamptz not null default now(),
  primary key (col, id)
);

-- Cada cambio queda copiado aquí, también lo que se sobrescribe o se borra.
create table if not exists privado.historial (
  n bigint generated always as identity primary key,
  cuando timestamptz not null default now(),
  por uuid, op text not null, col text not null, id text not null, antes jsonb, despues jsonb
);

-- Móviles que reciben notificaciones, cola de envío y claves.
create table if not exists privado.moviles (
  endpoint text primary key, user_id uuid not null references auth.users (id) on delete cascade,
  p256dh text not null, auth text not null, creado timestamptz not null default now()
);
create table if not exists privado.cola (
  id bigint generated always as identity primary key, para uuid not null, msg text not null,
  titulo text not null, cuerpo text not null, creado timestamptz not null default now(),
  tomado timestamptz, enviado timestamptz, intentos int not null default 0
);
create table if not exists privado.claves (
  uno boolean primary key default true check (uno), url text not null, publica text not null, privada text not null
);

/* ===== Permisos ===== */

create or replace function privado.mi_rol() returns text
language sql stable security definer set search_path = ''
as $$ select rol from public.personas where user_id = (select auth.uid()) $$;

-- intern: días y ajustes. tutor: solo su propia confirmación. ambos: mensajes firmados con su cuenta y su papel.
create or replace function privado.puede(c text, i text, d jsonb) returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(case
    when c in ('days', 'cfg') then privado.mi_rol() = 'intern'
    when c = 'ok' then privado.mi_rol() = 'tutor' and i = (select auth.uid())::text
    when c = 'msgs' then d ->> 'by' = (select auth.uid())::text and d ->> 'role' = privado.mi_rol()
  end, false)
$$;

alter table public.personas enable row level security;
alter table public.docs enable row level security;
alter table privado.historial enable row level security;
alter table privado.moviles enable row level security;
alter table privado.cola enable row level security;
alter table privado.claves enable row level security;

revoke all on public.personas, public.docs from anon, authenticated;
grant select on public.personas to authenticated;
grant select, insert, update, delete on public.docs to authenticated;

drop policy if exists "ver mi rol" on public.personas;
create policy "ver mi rol" on public.personas for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "ver" on public.docs;
create policy "ver" on public.docs for select to authenticated using ((select privado.mi_rol()) is not null);
drop policy if exists "crear" on public.docs;
create policy "crear" on public.docs for insert to authenticated with check (privado.puede(col, id, data));
drop policy if exists "cambiar" on public.docs;
create policy "cambiar" on public.docs for update to authenticated
  using (privado.puede(col, id, data)) with check (privado.puede(col, id, data));
drop policy if exists "borrar" on public.docs;
create policy "borrar" on public.docs for delete to authenticated using (col <> 'msgs' and privado.puede(col, id, data));

/* ===== No perder datos ===== */

create or replace function privado.antes() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- Un cambio antiguo que llega tarde (móvil sin conexión) no pisa uno más nuevo
    if new.col in ('days', 'cfg')
       and coalesce((new.data ->> 'at')::numeric, 0) < coalesce((old.data ->> 'at')::numeric, 0) then return null; end if;
    if new.col = 'ok' then
      new.data := jsonb_set(new.data, '{d}', coalesce(old.data -> 'd', '{}') || coalesce(new.data -> 'd', '{}'));
    end if;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;

create or replace function privado.anota() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    insert into privado.historial (por, op, col, id, antes) values (auth.uid(), tg_op, old.col, old.id, old.data);
  elsif tg_op = 'INSERT' then
    insert into privado.historial (por, op, col, id, despues) values (auth.uid(), tg_op, new.col, new.id, new.data);
  elsif old.data is distinct from new.data then
    insert into privado.historial (por, op, col, id, antes, despues) values (auth.uid(), tg_op, new.col, new.id, old.data, new.data);
  end if;
  return null;
end $$;

/* ===== Notificaciones ===== */

create or replace function privado.llama() returns void
language plpgsql security definer set search_path = ''
as $$
declare u text;
begin
  select url into u from privado.claves;
  if u is not null then
    perform net.http_post(url := u || '/functions/v1/avisar', body := '{}'::jsonb,
      headers := '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds := 15000);
  end if;
end $$;

create or replace function privado.al_mensaje() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare r text := new.data ->> 'role'; nombre text;
begin
  select nullif(trim(data ->> 'name'), '') into nombre from public.docs where col = 'cfg' and id = 'main';
  insert into privado.cola (para, msg, titulo, cuerpo)
  select p.user_id, new.id,
    case r when 'intern' then coalesce(nombre, 'Intern') when 'tutor' then 'Tu tutor'
      else 'Resumen semanal' || coalesce(' de ' || nombre, '') end,
    left(new.data ->> 'text', 180)
  from public.personas p where p.rol = case when r = 'tutor' then 'intern' else 'tutor' end;
  perform privado.llama();
  return null;
exception when others then
  raise warning 'aviso no encolado: %', sqlerrm; -- el mensaje se guarda igualmente
  return null;
end $$;

-- Si un envío falla, se repite cada minuto hasta seis veces
create or replace function privado.reintenta() returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from privado.cola where enviado is null and intentos < 6
             and creado < now() - interval '20 seconds' and creado > now() - interval '1 day') then
    perform privado.llama();
  end if;
end $$;

-- Las tres siguientes solo las puede usar la función "avisar"
create or replace function public.avisos_inicio(p_url text, p_publica text, p_privada text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  insert into privado.claves (url, publica, privada) values (p_url, p_publica, p_privada) on conflict (uno) do nothing;
  return (select jsonb_build_object('publica', publica, 'privada', privada) from privado.claves);
end $$;

create or replace function public.avisos_tomar()
returns table (id bigint, msg text, titulo text, cuerpo text, endpoint text, p256dh text, auth text)
language sql security definer set search_path = ''
as $$
  with t as (
    update privado.cola c set tomado = now(), intentos = c.intentos + 1
    where c.id in (
      select x.id from privado.cola x
      where x.enviado is null and x.intentos < 6 and x.creado > now() - interval '1 day'
        and (x.tomado is null or x.tomado < now() - interval '20 seconds')
      order by x.id limit 50 for update skip locked)
    returning c.*)
  select t.id, t.msg, t.titulo, t.cuerpo, m.endpoint, m.p256dh, m.auth
  from t left join privado.moviles m on m.user_id = t.para order by t.id
$$;

create or replace function public.avisos_hecho(p_ids bigint[], p_muertos text[]) returns void
language sql security definer set search_path = ''
as $$
  update privado.cola set enviado = now() where id = any (p_ids);
  delete from privado.moviles where endpoint = any (p_muertos);
$$;

-- Estas las usa la app con la sesión iniciada
create or replace function public.clave_avisos() returns text
language sql stable security definer set search_path = ''
as $$ select publica from privado.claves where privado.mi_rol() is not null $$;

create or replace function public.guardar_movil(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if privado.mi_rol() is null then raise exception 'sin permiso' using errcode = '42501'; end if;
  if length(p_endpoint) > 1000 or p_endpoint !~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|googleapis\.com|mozilla\.com|windows\.com)/'
    then raise exception 'direccion no valida' using errcode = '22023'; end if;
  insert into privado.moviles (endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;

create or replace function public.quitar_movil(p_endpoint text) returns void
language sql security definer set search_path = ''
as $$ delete from privado.moviles where endpoint = p_endpoint and user_id = auth.uid() $$;

/* ===== Resumen semanal: viernes a las 15:00, hora de Madrid ===== */

create or replace function privado.hm(m int) returns text language sql immutable set search_path = ''
as $$ select case when m % 60 = 0 then (m / 60) || ' h' else (m / 60) || ' h ' || (m % 60) || ' min' end $$;

create or replace function privado.resumen(p_ahora timestamptz default now()) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  l timestamp := p_ahora at time zone 'Europe/Madrid';
  lun date := date_trunc('week', l)::date;
  c jsonb; sem int; dias int; total int; faltas int;
  meses text[] := '{enero,febrero,marzo,abril,mayo,junio,julio,agosto,septiembre,octubre,noviembre,diciembre}';
begin
  -- Sale el viernes a las 15:00; si a esa hora algo falló, lo intenta hasta medianoche
  if l < lun + interval '4 days 15 hours' or l >= lun + interval '5 days' then return; end if;
  if exists (select 1 from public.docs where col = 'msgs' and id = 'semana-' || lun) then return; end if;
  if not exists (select 1 from public.personas where rol = 'tutor') then return; end if;

  select data into c from public.docs where col = 'cfg' and id = 'main';
  c := '{"goal": 300, "start": "2026-12-14", "end": "2027-04-04"}'::jsonb || coalesce(c, '{}');

  with d as (
    select id::date as dia, data ->> 't' as t,
      case when data ->> 't' = 'work' and data ->> 's' ~ '^\d\d:\d\d$' and data ->> 'e' ~ '^\d\d:\d\d$'
        then greatest(0, extract(epoch from (data ->> 'e')::time - (data ->> 's')::time)::int / 60) else 0 end as m
    from public.docs where col = 'days' and id ~ '^\d{4}-\d\d-\d\d$' and data ->> 'done' = 'true')
  select coalesce(sum(m) filter (where dia between lun and lun + 6), 0),
    count(*) filter (where t = 'work' and dia between lun and lun + 6),
    count(*) filter (where t = 'off' and dia between lun and lun + 6), coalesce(sum(m), 0)
  into sem, dias, faltas, total from d;

  if dias + faltas = 0 and (lun > (c ->> 'end')::date or lun + 6 < (c ->> 'start')::date) then return; end if;

  insert into public.docs (col, id, data) values ('msgs', 'semana-' || lun, jsonb_build_object(
    'role', 'auto', 'by', '', 'at', (extract(epoch from p_ahora) * 1000)::bigint,
    'text', 'Semana del ' || extract(day from lun) || ' de ' || meses[extract(month from lun)::int] || ': '
      || privado.hm(sem) || ' en ' || dias || case when dias = 1 then ' día' else ' días' end
      || case when faltas > 0 then ', con ' || faltas || case when faltas = 1 then ' falta' else ' faltas' end else '' end
      || '. En total: ' || privado.hm(total) || ' de ' || (c ->> 'goal') || ' h.'
  )) on conflict do nothing;
end $$;

/* ===== Disparadores, permisos de funciones y tareas ===== */

drop trigger if exists antes on public.docs;
create trigger antes before insert or update on public.docs for each row execute function privado.antes();
drop trigger if exists anota on public.docs;
create trigger anota after insert or update or delete on public.docs for each row execute function privado.anota();
drop trigger if exists al_mensaje on public.docs;
create trigger al_mensaje after insert on public.docs for each row when (new.col = 'msgs') execute function privado.al_mensaje();

revoke all on all functions in schema privado from public, anon, authenticated;
grant usage on schema privado to authenticated;
grant execute on function privado.mi_rol(), privado.puede(text, text, jsonb) to authenticated;

revoke all on function public.avisos_inicio(text, text, text), public.avisos_tomar(), public.avisos_hecho(bigint[], text[]),
  public.clave_avisos(), public.guardar_movil(text, text, text), public.quitar_movil(text) from public, anon, authenticated;
grant execute on function public.avisos_inicio(text, text, text), public.avisos_tomar(), public.avisos_hecho(bigint[], text[]) to service_role;
grant execute on function public.clave_avisos(), public.guardar_movil(text, text, text), public.quitar_movil(text) to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'docs')
  then alter publication supabase_realtime add table public.docs; end if;
end $$;

select cron.schedule('horas-resumen', '*/5 * * * *', 'select privado.resumen()');
select cron.schedule('horas-avisos', '* * * * *', 'select privado.reintenta()');
select cron.schedule('horas-limpieza', '30 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '3 days'; delete from privado.cola where creado < now() - interval '7 days'$$);
