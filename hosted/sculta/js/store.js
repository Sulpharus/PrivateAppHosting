// Data of the app: projects and chat messages as tables (mn.table, offline like kv), settings in
// mn.kv, exports in mn.files under models/<project id>/.

export const DEFAULT_SETTINGS = { model: 'gemini-flash', view: 'iso', unit: 'mm', format: 'glb' };

const PROJECT_COLUMNS = ['id', 'name', 'script', 'unit', 'created_at', 'updated_at'];
const MESSAGE_COLUMNS = [
  'id',
  'project_id',
  'role',
  'text',
  'script',
  'failed',
  'created_at',
  'updated_at',
];

const pick = (row, columns) => Object.fromEntries(columns.map((c) => [c, row[c] ?? null]));
const now = () => new Date().toISOString();
const byDate = (field) => (a, b) => String(a[field] ?? '').localeCompare(String(b[field] ?? ''));

export function createStore(mn) {
  const projects = mn.table('projects');
  const messages = mn.table('messages');

  return {
    settings: { ...DEFAULT_SETTINGS },

    async loadSettings() {
      this.settings = { ...DEFAULT_SETTINGS, ...((await mn.kv.get('settings')) ?? {}) };
      return this.settings;
    },
    async saveSettings(patch) {
      this.settings = { ...this.settings, ...patch };
      await mn.kv.set('settings', this.settings);
    },

    async projects() {
      return (await projects.list()).sort(byDate('updated_at')).reverse();
    },
    newProject({ name, script = '', unit = this.settings.unit }) {
      return { id: projects.newId(), name, script, unit, created_at: now(), updated_at: now() };
    },
    async saveProject(project) {
      const row = pick({ ...project, updated_at: now() }, PROJECT_COLUMNS);
      await projects.upsert(row);
      return row;
    },
    async removeProject(id) {
      for (const m of await this.messages(id)) await messages.remove(m.id);
      await projects.remove(id);
    },

    async messages(projectId) {
      return (await messages.list())
        .filter((m) => m.project_id === projectId)
        .sort(byDate('created_at'));
    },
    async addMessage(projectId, { role, text, script = null, failed = false }) {
      const row = pick(
        {
          id: messages.newId(),
          project_id: projectId,
          role,
          text: text.slice(0, 20000),
          script,
          failed,
          created_at: now(),
          updated_at: now(),
        },
        MESSAGE_COLUMNS,
      );
      await messages.upsert(row);
      return row;
    },

    async saveExport(projectId, name, blob) {
      const path = `models/${projectId}/${name}`;
      await mn.files.upload(path, blob);
      return path;
    },
  };
}
