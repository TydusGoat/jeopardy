-- Run this entire script again to upgrade an existing installation, including room cleanup.
-- Also enable anonymous sign-ins in Authentication > Sign In / Providers.

begin;

create table if not exists public.game_rooms (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique,
  host_id uuid not null references auth.users(id) on delete cascade,
  board_name text not null,
  state jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.game_room_members (
  room_id uuid not null references public.game_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

alter table public.game_rooms add column if not exists board_data jsonb;
alter table public.game_room_members add column if not exists member_role text not null default 'player'
  check (member_role in ('player', 'display'));

-- Buzz times and order are readable only by the room host.
create table if not exists public.game_buzzes (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.game_rooms(id) on delete cascade,
  clue_token uuid not null,
  player_id uuid not null references auth.users(id) on delete cascade,
  elapsed_ms numeric not null check (elapsed_ms >= 0),
  unique (room_id, clue_token, player_id)
);
alter table public.game_buzzes enable row level security;
revoke all on public.game_buzzes from anon, authenticated;
grant select on public.game_buzzes to authenticated;
drop policy if exists "Only room host can read buzz times" on public.game_buzzes;
create policy "Only room host can read buzz times"
on public.game_buzzes for select to authenticated
using (exists (select 1 from public.game_rooms where id = room_id and host_id = auth.uid()));

alter table public.game_rooms enable row level security;
alter table public.game_room_members enable row level security;

create or replace function public.is_game_room_member(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.game_room_members as member
    where member.room_id = p_room_id
      and member.user_id = auth.uid()
  );
$function$;

revoke all on function public.is_game_room_member(uuid) from public, anon;
grant execute on function public.is_game_room_member(uuid) to authenticated;

create or replace function public.join_game_room(p_room_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  found_room_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in before joining a room.';
  end if;

  select room.id into found_room_id
  from public.game_rooms as room
  where room.room_code = upper(btrim(p_room_code)) for update;

  if found_room_id is null then
    raise exception 'Room code not found.';
  end if;

  insert into public.game_room_members (room_id, user_id, member_role)
  values (found_room_id, auth.uid(), 'display')
  on conflict (room_id, user_id) do update set member_role = 'display';

  return found_room_id;
end;
$function$;

revoke all on function public.join_game_room(text) from public, anon;
grant execute on function public.join_game_room(text) to authenticated;

drop policy if exists "Room host and members can read" on public.game_rooms;
create policy "Room host and members can read"
on public.game_rooms
for select
to authenticated
using (host_id = auth.uid() or public.is_game_room_member(id));

drop policy if exists "Users can create rooms as host" on public.game_rooms;
create policy "Users can create rooms as host"
on public.game_rooms
for insert
to authenticated
with check (host_id = auth.uid());

drop policy if exists "Only host can update room state" on public.game_rooms;
create policy "Only host can update room state"
on public.game_rooms
for update
to authenticated
using (host_id = auth.uid())
with check (host_id = auth.uid());

revoke all on public.game_rooms from anon, authenticated;
revoke update (state) on public.game_rooms from anon, authenticated;
grant select on public.game_rooms to authenticated;
grant insert (room_code, host_id, board_name, board_data, state) on public.game_rooms to authenticated;
-- All changes now use the functions below, so joins and host actions cannot overwrite each other.
revoke all on public.game_room_members from anon, authenticated;
grant usage on schema public to authenticated;

do $publication$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'game_rooms'
  ) then
    alter publication supabase_realtime add table public.game_rooms;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'game_buzzes'
  ) then
    alter publication supabase_realtime add table public.game_buzzes;
  end if;
end;
$publication$;

-- Replace the old signature; the optional third argument also supports old callers.
drop function if exists public.join_player_room(text, text);
create or replace function public.join_player_room(p_room_code text, p_name text, p_avatar text default 'fox.svg')
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  game public.game_rooms;
  player_name text := btrim(p_name);
  player_index integer;
begin
  if auth.uid() is null then raise exception 'Sign in before joining.'; end if;
  if player_name is null or length(player_name) < 1 or length(player_name) > 24 then
    raise exception 'Enter a name between 1 and 24 characters.';
  end if;
  if p_room_code !~ '^[0-9]{8}$' then raise exception 'Enter the 8-digit game code.'; end if;
  if p_avatar is null or length(p_avatar) > 180 or p_avatar !~* '^[a-z0-9][a-z0-9_. -]*\.(png|jpe?g|svg|webp)$' then
    raise exception 'Choose a valid local avatar image.';
  end if;

  select * into game from public.game_rooms
  where room_code = p_room_code for update;
  if not found then raise exception 'Game code not found.'; end if;
  if game.host_id = auth.uid() then raise exception 'Open the player screen on a different device or private browser window.'; end if;

  -- Returning players keep their identity and score, including after the game starts.
  if not exists (select 1 from jsonb_array_elements(game.state->'players') as player
                 where player->>'id' = auth.uid()::text) then
    if game.state->>'phase' <> 'lobby' then raise exception 'This game has already started.'; end if;
    if exists (select 1 from jsonb_array_elements(game.state->'players') as player
               where lower(player->>'name') = lower(player_name)) then
      raise exception 'That name is already in the lobby. Choose another name.';
    end if;
    game.state := jsonb_set(game.state, '{players}', (game.state->'players') ||
      jsonb_build_array(jsonb_build_object('id', auth.uid()::text, 'name', player_name, 'avatar', p_avatar, 'score', 0)));
    game.state := jsonb_set(game.state, '{revision}', to_jsonb(coalesce((game.state->>'revision')::bigint, 0) + 1));
    update public.game_rooms set state = game.state where id = game.id;
  elsif game.state->>'phase' = 'lobby' then
    select (position - 1)::integer into player_index
    from jsonb_array_elements(game.state->'players') with ordinality as entry(player, position)
    where player->>'id' = auth.uid()::text;
    game.state := jsonb_set(game.state, array['players', player_index::text, 'avatar'], to_jsonb(p_avatar));
    game.state := jsonb_set(game.state, '{revision}', to_jsonb(coalesce((game.state->>'revision')::bigint, 0) + 1));
    update public.game_rooms set state = game.state where id = game.id;
  end if;

  insert into public.game_room_members(room_id, user_id, member_role) values(game.id, auth.uid(), 'player')
  on conflict (room_id, user_id) do update set member_role = 'player';
  return game.id;
end;
$function$;

revoke all on function public.join_player_room(text, text, text) from public, anon;
grant execute on function public.join_player_room(text, text, text) to authenticated;

create or replace function public.host_game_action(p_room_id uuid, p_action text, p_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  game public.game_rooms;
  next_state jsonb;
  ci integer;
  ri integer;
  amount numeric;
  player_index integer;
  player_name text;
  player_avatar text;
  direction integer;
begin
  select * into game from public.game_rooms where id = p_room_id for update;
  if not found or game.host_id is distinct from auth.uid() then
    raise exception 'Only the host can control this game.';
  end if;
  next_state := game.state;
  if p_action = 'set_buzzers' then
    if next_state->>'phase' <> 'lobby' then raise exception 'Change buzzer settings in the lobby.'; end if;
    if jsonb_typeof(p_args->'enabled') is distinct from 'boolean' then raise exception 'Choose On or Off.'; end if;
    next_state := jsonb_set(next_state, '{buzzersEnabled}', p_args->'enabled');
  elsif p_action = 'add_player' then
    if next_state->>'phase' <> 'lobby' then raise exception 'Players can only be added in the lobby.'; end if;
    player_name := btrim(p_args->>'name');
    player_avatar := coalesce(p_args->>'avatar', 'fox.svg');
    if length(player_avatar) > 180 or player_avatar !~* '^[a-z0-9][a-z0-9_. -]*\.(png|jpe?g|svg|webp)$' then
      raise exception 'Choose a valid local avatar image.';
    end if;
    if player_name is null or length(player_name) < 1 or length(player_name) > 24 then raise exception 'Enter a name between 1 and 24 characters.'; end if;
    if exists (select 1 from jsonb_array_elements(next_state->'players') as player
               where lower(player->>'name') = lower(player_name)) then raise exception 'That name is already in the lobby.'; end if;
    next_state := jsonb_set(next_state, '{players}', (next_state->'players') ||
      jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'name', player_name, 'avatar', player_avatar, 'score', 0)));
  elsif p_action = 'start' then
    if next_state->>'phase' <> 'lobby' then raise exception 'Game already started.'; end if;
    if jsonb_array_length(next_state->'players') = 0 then raise exception 'Add at least one player to start.'; end if;
    next_state := jsonb_set(next_state, '{phase}', '"board"'::jsonb);
  elsif p_action = 'open' then
    if next_state->>'phase' <> 'board' then raise exception 'Return to the board first.'; end if;
    ci := (p_args->>'categoryIndex')::integer;
    ri := (p_args->>'row')::integer;
    if ci is null or ri is null or ci not between 0 and 5 or ri not between 0 and 4 then raise exception 'Invalid clue.'; end if;
    if (next_state #>> array['answered', ci::text, ri::text])::boolean then raise exception 'This clue has already been used.'; end if;
    delete from public.game_buzzes where room_id = game.id;
    next_state := next_state || jsonb_build_object('phase', 'clue', 'activeClue', jsonb_build_object('categoryIndex', ci, 'row', ri),
      'answerRevealed', false, 'clueToken', gen_random_uuid(), 'questionOpenedAt', clock_timestamp());
  elsif p_action in ('reveal', 'back', 'score') then
    if next_state->>'phase' <> 'clue' then raise exception 'Open a clue first.'; end if;
    ci := (next_state #>> '{activeClue,categoryIndex}')::integer;
    ri := (next_state #>> '{activeClue,row}')::integer;
    if p_action = 'reveal' then
      next_state := jsonb_set(next_state, '{answerRevealed}', 'true'::jsonb);
      next_state := jsonb_set(next_state, array['answered', ci::text, ri::text], 'true'::jsonb);
      next_state := next_state || jsonb_build_object('clueToken', null, 'questionOpenedAt', null);
      delete from public.game_buzzes where room_id = game.id;
    elsif p_action = 'back' then
      next_state := next_state || jsonb_build_object('phase', 'board', 'activeClue', null, 'answerRevealed', false,
        'clueToken', null, 'questionOpenedAt', null);
      delete from public.game_buzzes where room_id = game.id;
    else
      direction := (p_args->>'direction')::integer;
      if direction is null or direction not in (-1, 1) then raise exception 'Invalid score direction.'; end if;
      amount := (game.board_data #>> array['categories', ci::text, 'questions', ri::text, 'value'])::numeric;
      if amount is null or amount <= 0 then raise exception 'Clue value unavailable. Create a new lobby.'; end if;
      select (position - 1)::integer into player_index
      from jsonb_array_elements(next_state->'players') with ordinality as entry(player, position)
      where player->>'id' = p_args->>'playerId';
      if player_index is null then raise exception 'Player not found.'; end if;
      amount := (next_state #>> array['players', player_index::text, 'score'])::numeric + amount * direction;
      next_state := jsonb_set(next_state, array['players', player_index::text, 'score'], to_jsonb(amount));
    end if;
  else
    raise exception 'Unknown game action.';
  end if;
  next_state := jsonb_set(next_state, '{revision}', to_jsonb(coalesce((next_state->>'revision')::bigint, 0) + 1));
  update public.game_rooms set state = next_state where id = game.id returning * into game;
  return to_jsonb(game);
end;
$function$;

revoke all on function public.host_game_action(uuid, text, jsonb) from public, anon;
grant execute on function public.host_game_action(uuid, text, jsonb) to authenticated;

-- Each call locks the room so simultaneous buzzes receive a definite server order.
-- The round token prevents a delayed request from buzzing into a different question.
create or replace function public.buzz_in(p_room_id uuid, p_clue_token uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  game public.game_rooms;
  elapsed numeric;
begin
  if auth.uid() is null then raise exception 'Join the game before buzzing.'; end if;
  select * into game from public.game_rooms where id = p_room_id for update;
  if not found then raise exception 'This game has ended.'; end if;
  if not exists (
    select 1 from public.game_room_members
    where room_id = p_room_id and user_id = auth.uid() and member_role = 'player'
  ) or not exists (
    select 1 from jsonb_array_elements(game.state->'players') as player where player->>'id' = auth.uid()::text
  ) then raise exception 'Only joined players can buzz.'; end if;
  if not coalesce((game.state->>'buzzersEnabled')::boolean, false)
     or game.state->>'phase' is distinct from 'clue'
     or coalesce((game.state->>'answerRevealed')::boolean, false)
     or p_clue_token is null
     or (game.state->>'clueToken')::uuid is distinct from p_clue_token then
    raise exception 'The buzzer is off for this question.';
  end if;
  elapsed := greatest(0, extract(epoch from (clock_timestamp() - (game.state->>'questionOpenedAt')::timestamptz)) * 1000);
  insert into public.game_buzzes(room_id, clue_token, player_id, elapsed_ms)
  values (p_room_id, p_clue_token, auth.uid(), elapsed)
  on conflict (room_id, clue_token, player_id) do nothing;
end;
$function$;
revoke all on function public.buzz_in(uuid, uuid) from public, anon;
grant execute on function public.buzz_in(uuid, uuid) to authenticated;

-- A player may check only their own yes/no result, with no rank or timing data.
create or replace function public.has_buzzed_in(p_room_id uuid, p_clue_token uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (select 1 from public.game_buzzes
    where room_id = p_room_id and clue_token = p_clue_token and player_id = auth.uid());
$function$;
revoke all on function public.has_buzzed_in(uuid, uuid) from public, anon;
grant execute on function public.has_buzzed_in(uuid, uuid) to authenticated;

-- Ending a room removes its state and all associated membership rows via cascade.
create or replace function public.end_game_room(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  game public.game_rooms;
begin
  if auth.uid() is null then raise exception 'Sign in before ending a game.'; end if;
  select * into game from public.game_rooms where id = p_room_id for update;
  if not found then return; end if;
  if game.host_id is distinct from auth.uid() and not exists (
    select 1 from public.game_room_members
    where room_id = p_room_id and user_id = auth.uid() and member_role = 'display'
  ) then
    raise exception 'Only the host or a joined display can end this game.';
  end if;
  delete from public.game_rooms where id = p_room_id;
end;
$function$;

revoke all on function public.end_game_room(uuid) from public, anon;
grant execute on function public.end_game_room(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
