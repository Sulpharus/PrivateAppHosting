-- Sculta: a project is one Sculta-Pipe script plus the unit it is written in; the chat with the
-- assistant is a table of messages per project. Everything is private per person (data mode
-- `private`). The model itself is never stored: the script is the source of truth and the engine
-- rebuilds the geometry from it. Exports go to mn.files under `models/<project id>/`.

select platform.create_app_schema('sculta');

create table app_sculta.projects (
  id uuid primary key,
  owner_id uuid references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  script text not null default '' check (char_length(script) <= 100000),
  unit text not null default 'mm' check (unit in ('mm', 'cm', 'm', 'in')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger projects_touch before update on app_sculta.projects
  for each row execute function platform.touch_updated_at();
select platform.secure_table('sculta', 'projects', 'private');

create table app_sculta.messages (
  id uuid primary key,
  owner_id uuid references auth.users (id) on delete cascade,
  project_id uuid not null references app_sculta.projects (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  text text not null default '' check (char_length(text) <= 20000),
  -- The script an assistant answer produced (null for questions and for the person's messages).
  script text check (script is null or char_length(script) <= 100000),
  -- true when no round of the answer ran in the engine: the script is a draft, not applied.
  failed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger messages_touch before update on app_sculta.messages
  for each row execute function platform.touch_updated_at();
select platform.secure_table('sculta', 'messages', 'private');
create index messages_project_id_idx on app_sculta.messages (project_id, created_at);
