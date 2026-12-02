// A small CalDAV client (RFC 4791, sync-collection RFC 6578) for iCloud calendars (ADR 0033).
// Workers have no DOM, so responses are read with a tiny namespace-aware XML reader. Every
// request goes through `take()` (the sync's subrequest budget). Redirects are followed by hand:
// fetch drops the Authorization header on a cross-origin redirect (caldav.icloud.com sends each
// account to its partition host, e.g. p42-caldav.icloud.com).

export const ICLOUD_URL = 'https://caldav.icloud.com/';
const DAV = 'DAV:';
const CALDAV = 'urn:ietf:params:xml:ns:caldav';
const APPLE = 'http://apple.com/ns/ical/';

/**
 * Hosts the credentials may go to: iCloud only. A redirect or a discovered address elsewhere
 * would hand the Apple ID and password to a stranger.
 */
export const icloudHost = (url: URL) =>
  url.protocol === 'https:' &&
  (url.hostname === 'icloud.com' || url.hostname.endsWith('.icloud.com'));

/** decodeURIComponent that skips malformed escapes instead of throwing. */
export function safeDecode(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** ETags compare without weak marker and quotes (servers write them differently). */
export const sameEtag = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b) &&
  String(a).replace(/^W\//, '').replace(/"/g, '') ===
    String(b).replace(/^W\//, '').replace(/"/g, '');

// ---------- XML ----------
export interface XmlNode {
  ns: string;
  name: string;
  text: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === '#')
      return String.fromCodePoint(
        e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)),
      );
    return ENTITIES[e] ?? whole;
  });

/** Parses XML into nodes with resolved namespaces (enough for WebDAV multistatus answers). */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { ns: '', name: '#root', text: '', attrs: {}, children: [] };
  const stack: { node: XmlNode; scope: Map<string, string> }[] = [
    { node: root, scope: new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]) },
  ];
  const re =
    /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const top = stack.at(-1);
    if (!top) break;
    if (m[1] !== undefined) top.node.text += m[1];
    else if (m[6] !== undefined) top.node.text += decode(m[6]);
    else if (m[3] !== undefined) {
      const [prefix, local] = m[3].includes(':') ? m[3].split(':', 2) : ['', m[3]];
      if (m[2] === '/') {
        stack.pop();
        continue;
      }
      const scope = new Map(top.scope);
      const attrs: Record<string, string> = {};
      const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      for (let a = attrRe.exec(m[4] ?? ''); a; a = attrRe.exec(m[4] ?? '')) {
        const name = a[1] ?? '';
        const value = decode(a[2] ?? a[3] ?? '');
        if (name === 'xmlns') scope.set('', value);
        else if (name.startsWith('xmlns:')) scope.set(name.slice(6), value);
        else attrs[name.includes(':') ? (name.split(':')[1] ?? name) : name] = value;
      }
      const node: XmlNode = {
        ns: scope.get(prefix ?? '') ?? '',
        name: local ?? '',
        text: '',
        attrs,
        children: [],
      };
      top.node.children.push(node);
      if (m[5] !== '/') stack.push({ node, scope });
    }
  }
  return root;
}

export const child = (n: XmlNode | undefined, ns: string, name: string) =>
  n?.children.find((c) => c.ns === ns && c.name === name);
export const children = (n: XmlNode | undefined, ns: string, name: string) =>
  n?.children.filter((c) => c.ns === ns && c.name === name) ?? [];
/** All descendants with this name, depth first. */
export function find(n: XmlNode, ns: string, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of n.children) {
    if (c.ns === ns && c.name === name) out.push(c);
    find(c, ns, name, out);
  }
  return out;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- client ----------
export class CalDavError extends Error {
  constructor(
    /** `apple_auth_invalid`: wrong or revoked app-specific password; `apple_error`: anything else. */
    readonly code: 'apple_auth_invalid' | 'apple_error',
    message: string = code,
    readonly status = 0,
  ) {
    super(message);
  }
}

export interface DavResponse {
  href: string;
  status: number;
  props: XmlNode | undefined;
}

export interface DavCalendar {
  href: string;
  name: string;
  color: string | null;
  writable: boolean;
}

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export class CalDav {
  private readonly auth: string;
  constructor(
    email: string,
    password: string,
    private readonly take: () => void,
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
    private readonly trusted: (url: URL) => boolean = icloudHost,
  ) {
    const bytes = new TextEncoder().encode(`${email}:${password}`);
    this.auth = `Basic ${btoa(String.fromCharCode(...bytes))}`;
  }

  /** One request; follows up to three redirects with the credentials, maps 401 to auth errors. */
  async request(
    method: string,
    url: string,
    options: { body?: string; headers?: Record<string, string>; depth?: '0' | '1' } = {},
  ): Promise<{ response: Response; url: string }> {
    let target = url;
    for (let hop = 0; hop < 4; hop++) {
      if (!this.trusted(new URL(target)))
        throw new CalDavError('apple_error', 'address outside iCloud');
      this.take();
      const response = await this.fetcher(target, {
        method,
        redirect: 'manual',
        headers: {
          Authorization: this.auth,
          // iCloud treats requests without a client name less kindly than named CalDAV clients
          'User-Agent': 'MiniNode-CalDAV/1.0',
          ...(options.body
            ? {
                'Content-Type':
                  method === 'PUT'
                    ? 'text/calendar; charset=utf-8'
                    : 'application/xml; charset=utf-8',
              }
            : {}),
          ...(options.depth ? { Depth: options.depth } : {}),
          ...options.headers,
        },
        ...(options.body ? { body: options.body } : {}),
      });
      if ([301, 302, 307, 308].includes(response.status)) {
        const next = response.headers.get('Location');
        if (!next) break;
        const resolved = new URL(next, target);
        if (!this.trusted(resolved))
          throw new CalDavError('apple_error', 'redirect outside iCloud');
        target = resolved.toString();
        continue;
      }
      if (response.status === 401)
        throw new CalDavError('apple_auth_invalid', 'Apple refused the password', 401);
      return { response, url: target };
    }
    throw new CalDavError('apple_error', 'too many redirects');
  }

  private async multistatus(
    method: string,
    url: string,
    body: string,
    depth: '0' | '1',
  ): Promise<{ responses: DavResponse[]; root: XmlNode; url: string }> {
    const { response, url: at } = await this.request(method, url, { body, depth });
    if (response.status !== 207) {
      const text = await response.text().catch(() => '');
      throw new CalDavError(
        'apple_error',
        `${method} ${response.status}: ${text.slice(0, 200)}`,
        response.status,
      );
    }
    const root = parseXml(await response.text());
    const responses: DavResponse[] = [];
    for (const r of find(root, DAV, 'response')) {
      const href = safeDecode(child(r, DAV, 'href')?.text.trim() ?? '');
      if (href === null) continue;
      const okStat = children(r, DAV, 'propstat').find((p) =>
        / 200 /.test(child(p, DAV, 'status')?.text ?? ''),
      );
      const status = Number(
        / (\d{3}) /.exec(child(r, DAV, 'status')?.text ?? '')?.[1] ?? (okStat ? 200 : 0),
      );
      responses.push({ href, status, props: child(okStat, DAV, 'prop') });
    }
    return { responses, root, url: at };
  }

  /** Principal and calendar home of the account, starting at iCloud's well-known entry. */
  async discover(start = ICLOUD_URL): Promise<{ principal: string; home: string }> {
    const one = await this.multistatus(
      'PROPFIND',
      start,
      `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`,
      '0',
    );
    const principalHref = find(one.root, DAV, 'current-user-principal')
      .map((n) => child(n, DAV, 'href')?.text.trim())
      .find(Boolean);
    if (!principalHref) throw new CalDavError('apple_error', 'no principal');
    const principalUrl = new URL(principalHref, one.url);
    if (!this.trusted(principalUrl))
      throw new CalDavError('apple_error', 'principal outside iCloud');
    const principal = principalUrl.toString();
    const two = await this.multistatus(
      'PROPFIND',
      principal,
      `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="${CALDAV}"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`,
      '0',
    );
    const homeHref = find(two.root, CALDAV, 'calendar-home-set')
      .map((n) => child(n, DAV, 'href')?.text.trim())
      .find(Boolean);
    if (!homeHref) throw new CalDavError('apple_error', 'no calendar home');
    const home = new URL(homeHref, two.url);
    if (!this.trusted(home)) throw new CalDavError('apple_error', 'calendar home outside iCloud');
    return { principal, home: home.toString() };
  }

  /** The event calendars in the home (reminder lists and the inbox/outbox are left out). */
  async calendars(home: string): Promise<DavCalendar[]> {
    const { responses } = await this.multistatus(
      'PROPFIND',
      home,
      `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="${CALDAV}" xmlns:a="${APPLE}"><d:prop><d:resourcetype/><d:displayname/><a:calendar-color/><c:supported-calendar-component-set/><d:current-user-privilege-set/></d:prop></d:propfind>`,
      '1',
    );
    const out: DavCalendar[] = [];
    for (const r of responses) {
      if (!r.props || !child(child(r.props, DAV, 'resourcetype'), CALDAV, 'calendar')) continue;
      const comps = children(
        child(r.props, CALDAV, 'supported-calendar-component-set'),
        CALDAV,
        'comp',
      );
      if (comps.length && !comps.some((c) => c.attrs.name?.toUpperCase() === 'VEVENT')) continue;
      const privileges = find(
        child(r.props, DAV, 'current-user-privilege-set') ?? r.props,
        DAV,
        'privilege',
      ).flatMap((p) => p.children.map((c) => c.name));
      out.push({
        href: new URL(r.href, home).pathname,
        name: child(r.props, DAV, 'displayname')?.text.trim() ?? '',
        color: child(r.props, APPLE, 'calendar-color')?.text.trim() || null,
        writable:
          privileges.length === 0 ||
          privileges.some((p) => ['write', 'write-content', 'all'].includes(p)),
      });
    }
    return out;
  }

  /**
   * Changes since `token` (all resources when null). `invalid` means the server forgot the
   * token: list everything again.
   */
  async syncCollection(
    url: string,
    token: string | null,
  ): Promise<{
    changed: { href: string; etag: string }[];
    removed: string[];
    token: string | null;
    invalid?: boolean;
  }> {
    const body = `<?xml version="1.0" encoding="utf-8"?><d:sync-collection xmlns:d="DAV:"><d:sync-token>${esc(token ?? '')}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`;
    // RFC 6578 §3.2: sync-collection is defined for Depth 0 only (the scope is sync-level) and
    // other values get a 400; the likely reason the first real Apple syncs never got to push.
    const { response } = await this.request('REPORT', url, { body, depth: '0' });
    if (token && (response.status === 403 || response.status === 409 || response.status === 410)) {
      await response.text().catch(() => '');
      return { changed: [], removed: [], token: null, invalid: true };
    }
    if (response.status !== 207) {
      const text = await response.text().catch(() => '');
      throw new CalDavError(
        'apple_error',
        `sync ${response.status}: ${text.slice(0, 200)}`,
        response.status,
      );
    }
    const root = parseXml(await response.text());
    const changed: { href: string; etag: string }[] = [];
    const removed: string[] = [];
    const base = new URL(url);
    for (const r of find(root, DAV, 'response')) {
      const decoded = safeDecode(child(r, DAV, 'href')?.text.trim() ?? '');
      if (decoded === null) continue;
      const href = new URL(decoded, base).pathname;
      if (!href.endsWith('.ics')) continue;
      if (/ (404|410) /.test(child(r, DAV, 'status')?.text ?? '')) {
        removed.push(href);
        continue;
      }
      const etag = find(r, DAV, 'getetag')[0]?.text.trim() ?? '';
      changed.push({ href, etag });
    }
    return { changed, removed, token: find(root, DAV, 'sync-token')[0]?.text.trim() || null };
  }

  /** Calendar data of several resources in one request. */
  async multiget(
    url: string,
    hrefs: string[],
  ): Promise<{ href: string; etag: string; status: number; data: string | null }[]> {
    if (!hrefs.length) return [];
    const body = `<?xml version="1.0" encoding="utf-8"?><c:calendar-multiget xmlns:d="DAV:" xmlns:c="${CALDAV}"><d:prop><d:getetag/><c:calendar-data/></d:prop>${hrefs
      .map((h) => `<d:href>${esc(h)}</d:href>`)
      .join('')}</c:calendar-multiget>`;
    const { responses } = await this.multistatus('REPORT', url, body, '1');
    const base = new URL(url);
    // `data` null: gone (404/410) only when `status` says so; anything else is unreadable now
    return responses.map((r) => ({
      href: new URL(r.href, base).pathname,
      etag: child(r.props, DAV, 'getetag')?.text.trim() ?? '',
      status: r.status,
      data: r.status === 200 ? (child(r.props, CALDAV, 'calendar-data')?.text ?? null) : null,
    }));
  }

  /** A resource and its etag; null when gone. */
  async get(url: string): Promise<{ data: string; etag: string } | null> {
    const { response } = await this.request('GET', url);
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok)
      throw new CalDavError('apple_error', `GET ${response.status}`, response.status);
    return { data: await response.text(), etag: response.headers.get('ETag') ?? '' };
  }

  /**
   * Writes a resource: `etag` null creates it (fails if it exists), otherwise only over that
   * version. Returns the new etag (may be empty: iCloud sometimes leaves it out), or `conflict`.
   */
  async put(
    url: string,
    ics: string,
    etag: string | null,
  ): Promise<{ etag: string } | 'conflict' | 'refused'> {
    const { response } = await this.request('PUT', url, {
      body: ics,
      headers: etag === null ? { 'If-None-Match': '*' } : etag ? { 'If-Match': etag } : {},
    });
    await response.text().catch(() => '');
    if (response.status === 412) return 'conflict';
    if (response.status === 403 || response.status === 400 || response.status === 415)
      return 'refused';
    if (!response.ok)
      throw new CalDavError('apple_error', `PUT ${response.status}`, response.status);
    return { etag: response.headers.get('ETag') ?? '' };
  }

  async remove(url: string): Promise<void> {
    const { response } = await this.request('DELETE', url);
    await response.text().catch(() => '');
    if (!response.ok && ![403, 404, 410].includes(response.status))
      throw new CalDavError('apple_error', `DELETE ${response.status}`, response.status);
  }

  /**
   * Creates a calendar for events; returns its path. Extended MKCOL (RFC 5689) instead of
   * MKCALENDAR: the Workers runtime refuses MKCALENDAR as a method ("Invalid HTTP method string"),
   * which stopped every Apple sync before anything else.
   */
  async mkcalendar(home: string, name: string, slug: string): Promise<string> {
    const url = new URL(`${slug}/`, home.endsWith('/') ? home : `${home}/`).toString();
    const { response } = await this.request('MKCOL', url, {
      body: `<?xml version="1.0" encoding="utf-8"?><d:mkcol xmlns:d="DAV:" xmlns:c="${CALDAV}"><d:set><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>${esc(name)}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></d:mkcol>`,
    });
    const text = await response.text().catch(() => '');
    // only 201 is a new calendar: the slug is random, so a 405 means MKCOL is not allowed here
    if (response.status !== 201)
      throw new CalDavError(
        'apple_error',
        `MKCOL ${response.status}: ${text.slice(0, 200)}`,
        response.status,
      );
    // a server that ignores the body makes a plain collection: that is no calendar, remove it
    if (!(await this.isCalendar(url))) {
      await this.remove(url).catch(() => undefined);
      throw new CalDavError('apple_error', 'MKCOL made a plain collection, not a calendar', 415);
    }
    return new URL(url).pathname;
  }

  /** Whether the collection at `url` is a calendar (resourcetype CalDAV calendar). */
  async isCalendar(url: string): Promise<boolean> {
    const { responses } = await this.multistatus(
      'PROPFIND',
      url,
      `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>`,
      '0',
    );
    return responses.some((r) =>
      Boolean(child(child(r.props, DAV, 'resourcetype'), CALDAV, 'calendar')),
    );
  }

  /** Whether a collection exists (the target calendar may have been deleted on the iPhone). */
  async exists(url: string): Promise<boolean> {
    const { response } = await this.request('PROPFIND', url, {
      depth: '0',
      body: `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>`,
    });
    await response.text().catch(() => '');
    if (response.status === 404 || response.status === 410) return false;
    if (response.status !== 207)
      throw new CalDavError('apple_error', `PROPFIND ${response.status}`, response.status);
    return true;
  }
}
