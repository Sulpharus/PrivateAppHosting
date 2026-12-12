-- CAD G-code workspace: the person's own machine profiles and the G-code files of a project.
-- Private per person (data mode `private`). The program text lives in mn.files under
-- `projects/<project id>/gcode-<file id>.<ext>` (so purging a project removes it); the row keeps
-- what the app lists and filters by.

create table app_cad.machines (
  id uuid primary key,
  owner_id uuid references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  dialect text not null
    check (dialect in ('bambu', 'marlin', 'klipper', 'fluidnc', 'grbl', 'linuxcnc', 'fanuc')),
  -- Limits, heads and blocks as normalised by the app (js/gcode/machines.js).
  profile jsonb not null default '{}' check (jsonb_typeof(profile) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger machines_touch before update on app_cad.machines
  for each row execute function platform.touch_updated_at();
select platform.secure_table('cad', 'machines', 'private');

create table app_cad.gcode_files (
  id uuid primary key,
  owner_id uuid references auth.users (id) on delete cascade,
  project_id uuid not null references app_cad.projects (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  dialect text not null
    check (dialect in ('bambu', 'marlin', 'klipper', 'fluidnc', 'grbl', 'linuxcnc', 'fanuc')),
  machine_id uuid references app_cad.machines (id) on delete set null,
  -- A built-in profile (js/gcode/machines.js) has no row; at most one of the two is set.
  builtin_machine text check (builtin_machine in ('bambu-a2l', 'lowrider-v4-fluidnc')),
  size_bytes integer not null default 0 check (size_bytes >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (machine_id is null or builtin_machine is null)
);
create trigger gcode_files_touch before update on app_cad.gcode_files
  for each row execute function platform.touch_updated_at();
select platform.secure_table('cad', 'gcode_files', 'private');
create index gcode_files_project_id_idx on app_cad.gcode_files (project_id);
create index gcode_files_machine_id_idx on app_cad.gcode_files (machine_id);
