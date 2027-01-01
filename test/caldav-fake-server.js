/**
 * Ein CalDAV/CardDAV-Server auf 127.0.0.1, gerade so viel, wie tsdav anfragt.
 *
 * Wozu, wo es doch Attrappen gibt: jede Attrappe in den CalDAV-Suiten ersetzt
 * den CLIENT (`createClient`-Factory) und antwortet, wie ihr Autor glaubt, dass
 * tsdav antwortet - sie gelingt oder sie wirft. Das echte tsdav tut bei einer
 * Absage keins von beiden: `createCalendarObject`, `updateCalendarObject` und
 * `deleteCalendarObject` lösen mit `ok: false` auf, `fetchCalendars` mit `[]`.
 * Dieser Unterschied war der Fehler, und eine Attrappe am Client kann ihn nicht
 * zeigen. Hier läuft deshalb das echte tsdav gegen echtes HTTP; ersetzt ist nur
 * der Server.
 *
 * Kein Testfile (kein `test-`-Präfix), sondern Werkzeug wie `server-ready.js`.
 *
 * Ablehnen lässt sich jede Anfrage über `server.refuse(rule)`:
 *   server.refuse({ method: 'PUT', status: 403 })
 *   server.refuse({ method: 'PROPFIND', path: '/cal/', status: 503 })
 *   server.refuse({ method: 'PUT', status: 412, when: (req) => !req.headers['if-match'] })
 *   server.refuse({ method: 'PUT', status: 500, commit: true, once: true })   // gespeichert, Antwort verloren
 *   server.refuse({ method: 'PUT', commit: true, drop: true, once: true })     // gespeichert, Verbindung abgerissen
 *   server.refuse({ method: 'PUT', drop: true, once: true, defer: (run) => { late = run; } })  // wird erst bei late() gespeichert
 *   server.refuse({ method: 'PROPFIND', path: '/cal/', status: 207, contentType: 'application/xml', body: ... })
 * `server.allowAll()` nimmt alle Regeln zurück.
 *
 * `addCollection(slug, { privileges: ['read'] })` nennt im PROPFIND die Rechte
 * (`current-user-privilege-set`) und weist einen PUT ohne Schreibrecht mit 403
 * ab - eine nur lesbar geteilte Collection (#1840).
 */

import http from 'node:http';

const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" '
  + 'xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/"';

const xmlEscape = (value) => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Dateiname → Pfadsegment einer href. `@` und `:` bleiben stehen, wie bei
 * sabre/dav (Nextcloud, Baikal): unsere eigenen Objektnamen enthalten ein `@`,
 * und der Sofortversuch ordnet Objekte über den Wortlaut ihrer URL zu.
 */
const encodeSegment = (name) => encodeURIComponent(name).replace(/%40/g, '@').replace(/%3A/gi, ':');

function multistatus(responses) {
  return `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus ${NS}>${responses.join('')}</d:multistatus>`;
}

function propResponse(href, props) {
  return `<d:response><d:href>${xmlEscape(href)}</d:href><d:propstat><d:prop>${props}</d:prop>`
    + '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
}

/**
 * GET auf ein Objekt und PROPFIND nach seinen Bytes. Mit `converts` wie
 * sabre/dav (Nextcloud): GET liefert die Karte in der Fassung, die `Accept`
 * verlangt (3.0 ohne Angabe), nur das PROPFIND `address-data` gibt sie, wie sie
 * gespeichert ist.
 */
function sendObject(
  /** @type {any} */ { collection, filename }, /** @type {any} */ req, /** @type {any} */ res,
  /** @type {boolean} */ announceEtags, /** @type {boolean} */ converts,
) {
  const existing = collection?.objects.get(filename);
  if (!existing) { res.writeHead(404); return res.end(); }
  if (req.method === 'PROPFIND') {
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    const data = xmlEscape(existing.data).replace(/\r/g, '&#13;');
    return res.end(multistatus([propResponse(new URL(req.url, 'http://fake.invalid').pathname, `<card:address-data>${data}</card:address-data>`)]));
  }
  let { data } = existing;
  if (converts) {
    const wanted = /version=4\.0/.test(req.headers.accept ?? '') ? '4.0' : '3.0';
    // Eine Umwandlung verliert, was die Zielfassung nicht kennt.
    if (!String(data).includes(`VERSION:${wanted}`)) data = String(data).replace(/VERSION:\d\.\d/, `VERSION:${wanted}`).replace(/X-[^\r\n]*\r?\n/g, '');
  }
  res.writeHead(200, { 'Content-Type': 'text/vcard; charset=utf-8', ...(announceEtags ? { ETag: existing.etag } : {}) });
  return res.end(data);
}

/**
 * @returns {Promise<object>} laufender Server; `close()` beendet ihn
 */
export async function startFakeDavServer() {
  /** Pfad der Collection → { name, kind, components, objects: Map<Dateiname, {etag, data}> } */
  const collections = new Map();
  const requests = [];
  let rules = [];
  let etagCounter = 0;
  // Ein Server, der kein getetag nennt: der Client kennt dann keinen Stand.
  let announceEtags = true;
  // Wie nennt ein Multiget einen fehlenden Namen? `false`: gar nicht.
  let missingAs404 = false;
  // Wandelt ein GET die Karte um, wie sabre/dav? (`sendObject`)
  let converts = false;
  // Was antwortet ein DELETE mit If-Match, dessen Objekt fehlt? 404, oder 412:
  // eine Vorbedingung an etwas, das es nicht gibt, ist nicht erfüllt (RFC 9110 13.1.1).
  let missingMatchAs412 = false;
  const etagProp = (obj) => (announceEtags ? `<d:getetag>${xmlEscape(obj.etag)}</d:getetag>` : '');
  const nextEtag = () => `"e${++etagCounter}"`;

  const principalPath = '/principals/u/';
  const homePath      = '/cal/';

  function locate(pathname) {
    const cut = pathname.lastIndexOf('/');
    const collection = collections.get(pathname.slice(0, cut + 1));
    return { collection, filename: decodeURIComponent(pathname.slice(cut + 1)) };
  }

  function collectionProps(col) {
    const type = col.kind === 'addressbook' ? '<card:addressbook/>' : '<c:calendar/>';
    const comps = col.kind === 'addressbook' ? '' : '<c:supported-calendar-component-set>'
      + col.components.map((name) => `<c:comp name="${name}"/>`).join('')
      + '</c:supported-calendar-component-set>';
    return `<d:resourcetype><d:collection/>${type}</d:resourcetype>`
      + `<d:displayname>${xmlEscape(col.name)}</d:displayname>${comps}`
      + '<d:supported-report-set><d:supported-report><d:report><c:calendar-multiget/></d:report></d:supported-report></d:supported-report-set>'
      + privilegeProps(col);
  }

  // Rechte (#1840): nur, wenn der Test sie nennt - ohne Angabe schweigt der
  // Server dazu, wie manche echten.
  function privilegeProps(col) {
    if (!Array.isArray(col.privileges)) return '';
    return '<d:current-user-privilege-set>'
      + col.privileges.map((name) => `<d:privilege><d:${name}/></d:privilege>`).join('')
      + '</d:current-user-privilege-set>';
  }

  function objectResponse(collectionPath, filename, obj, dataTag) {
    return propResponse(
      `${collectionPath}${encodeSegment(filename)}`,
      `${etagProp(obj)}<${dataTag}>${xmlEscape(obj.data)}</${dataTag}>`
    );
  }

  function handle(req, body, res) {
    const url = new URL(req.url, 'http://fake.invalid');
    const pathname = url.pathname;
    const sendXml = (text) => {
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(text);
    };
    const plain = (status, headers = {}) => { res.writeHead(status, headers); res.end(); };

    if (pathname.startsWith('/.well-known/')) return plain(404);

    if (req.method === 'PROPFIND') {
      if (pathname === '/') {
        return sendXml(multistatus([propResponse('/',
          `<d:current-user-principal><d:href>${principalPath}</d:href></d:current-user-principal>`)]));
      }
      if (pathname === principalPath) {
        return sendXml(multistatus([propResponse(principalPath,
          `<c:calendar-home-set><d:href>${homePath}</d:href></c:calendar-home-set>`
          + `<card:addressbook-home-set><d:href>${homePath}</d:href></card:addressbook-home-set>`)]));
      }
      if (pathname === homePath) {
        return sendXml(multistatus([
          propResponse(homePath, '<d:resourcetype><d:collection/></d:resourcetype>'),
          // Nur, was im Home-Ordner liegt: ein echter Server nennt an dieser
          // Stelle keine Collection aus einem fremden Pfad (#2529).
          ...[...collections].filter(([path]) => path.startsWith(homePath))
            .map(([path, col]) => propResponse(path, collectionProps(col))),
        ]));
      }
      const col = collections.get(pathname);
      if (col) {
        const members = req.headers.depth === '1'
          ? [...col.objects].map(([filename, obj]) => propResponse(
            `${pathname}${encodeSegment(filename)}`,
            // Wie sabre/dav: auch eine Datei traegt einen (leeren) resourcetype -
            // tsdavs Discovery-Absicherung verlangt ihn an JEDEM Eintrag.
            '<d:resourcetype/>' + (etagProp(obj) || '<d:getcontenttype>text/calendar</d:getcontenttype>')))
          : [];
        return sendXml(multistatus([propResponse(pathname, collectionProps(col)), ...members]));
      }
      return plain(404);
    }

    if (req.method === 'REPORT') {
      const col = collections.get(pathname);
      if (!col) return plain(404);
      const dataTag = col.kind === 'addressbook' ? 'card:address-data' : 'c:calendar-data';
      // multiget nennt seine Objekte, eine Query will alle.
      const wanted = [...body.matchAll(/<(?:\w+:)?href[^>]*>([^<]+)<\/(?:\w+:)?href>/g)]
        .map((m) => decodeURIComponent(new URL(m[1].trim(), 'http://fake.invalid').pathname.split('/').pop()));
      const isMultiget = /multiget/.test(body);
      const entries = [...col.objects].filter(([filename]) => !isMultiget || wanted.includes(filename));
      // Ein Name, der fehlt: ausgelassen, oder - wie regelkonforme Server
      // (RFC 4791 §7.9, sabre/dav) - als eigener Eintrag mit 404.
      const missing = isMultiget && missingAs404 ? wanted.filter((name) => !col.objects.has(name)) : [];
      return sendXml(multistatus([
        ...entries.map(([filename, obj]) => objectResponse(pathname, filename, obj, dataTag)),
        ...missing.map((name) => `<d:response><d:href>${xmlEscape(`${pathname}${encodeSegment(name)}`)}</d:href>`
          + '<d:status>HTTP/1.1 404 Not Found</d:status></d:response>'),
      ]));
    }

    if (req.method === 'PUT') {
      const { collection, filename } = locate(pathname);
      if (!collection || !filename) return plain(404);
      if (Array.isArray(collection.privileges)
          && !collection.privileges.some((name) => ['all', 'write', 'bind', 'write-content'].includes(name))) {
        return plain(403);
      }
      const existing = collection.objects.get(filename);
      if (req.headers['if-none-match'] === '*' && existing) return plain(412);
      if (req.headers['if-match'] && (!existing || existing.etag !== req.headers['if-match'])) return plain(412);
      const etag = nextEtag();
      collection.objects.set(filename, { etag, data: body });
      return plain(existing ? 204 : 201, { ETag: etag });
    }

    if (req.method === 'DELETE') {
      const { collection, filename } = locate(pathname);
      const existing = collection?.objects.get(filename);
      if (!existing) return plain(missingMatchAs412 && req.headers['if-match'] ? 412 : 404);
      if (req.headers['if-match'] && existing.etag !== req.headers['if-match']) return plain(412);
      collection.objects.delete(filename);
      return plain(204);
    }

    return plain(405);
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const pathname = new URL(req.url, 'http://fake.invalid').pathname;
      const entry = { method: req.method, path: pathname, headers: req.headers, body, status: null };
      requests.push(entry);
      res.on('finish', () => { entry.status = res.statusCode; });

      const rule = rules.find((r) => (!r.method || r.method === req.method)
        && (!r.path || r.path === pathname)
        && (!r.when || r.when(entry)));
      if (rule) {
        // `commit`: die Anfrage wird AUSGEFÜHRT, nur die Antwort ist die
        // Absage - der PUT, der ankam, dessen Antwort aber verloren ging.
        if (rule.commit) handle(req, body, { writeHead() {}, end() {} });
        // `defer`: die Anfrage wird SPÄTER ausgeführt, wenn der Test es sagt -
        // der PUT, den der Server noch verarbeitet, während der Client längst
        // aufgegeben hat.
        if (rule.defer) rule.defer(() => handle(req, body, { writeHead() {}, end() {} }));
        if (rule.once) rules = rules.filter((r) => r !== rule);
        // `drop`: gar keine Antwort - die Verbindung reisst ab. Der Client
        // sieht einen Netzfehler ohne Status.
        if (rule.drop) { req.socket.destroy(); return; }
        res.writeHead(rule.status, { 'Content-Type': rule.contentType || 'text/plain' });
        res.end(rule.body ?? 'refused');
        return;
      }
      const object = locate(pathname);
      if (req.method === 'GET' || (converts && req.method === 'PROPFIND' && object.collection?.objects.has(object.filename))) {
        return sendObject(object, req, res, announceEtags, converts);
      }
      handle(req, body, res);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  return {
    /** Adresse für `caldav_url` / `carddav_url`. */
    url: `${origin}/`,
    origin,
    requests,
    /** Legt eine Collection an und gibt ihre absolute URL zurück. */
    addCollection(slug, { name = slug, kind = 'calendar', components = ['VEVENT'], privileges = null } = {}) {
      const path = `${homePath}${slug}/`;
      collections.set(path, { name, kind, components, privileges, objects: new Map() });
      return `${origin}${path}`;
    },
    /** Legt eine Collection an einem beliebigen Pfad an - etwa eine öffentliche
     *  Collection ausserhalb des Home-Ordners des Benutzers (#2529) - und gibt
     *  ihre absolute URL zurück.
     *  @param {string} path */
    addCollectionAt(path, { name = path, kind = 'calendar', components = ['VEVENT'], privileges = null } = {}) {
      const normalized = path.endsWith('/') ? path : `${path}/`;
      collections.set(normalized, { name, kind, components, privileges, objects: new Map() });
      return `${origin}${normalized}`;
    },
    /** Legt ein Objekt direkt ab (als hätte es ein anderer Client geschrieben). */
    putObject(collectionUrl, filename, data) {
      const col = collections.get(new URL(collectionUrl).pathname);
      const etag = nextEtag();
      col.objects.set(filename, { etag, data });
      return { url: `${collectionUrl}${filename}`, etag };
    },
    getObject(collectionUrl, filename) {
      return collections.get(new URL(collectionUrl).pathname)?.objects.get(filename) ?? null;
    },
    /** Nimmt ein Objekt fort, als hätte es ein anderer Client gelöscht. */
    removeObject(collectionUrl, filename) {
      return collections.get(new URL(collectionUrl).pathname)?.objects.delete(filename) ?? false;
    },
    objectNames(collectionUrl) {
      return [...(collections.get(new URL(collectionUrl).pathname)?.objects.keys() ?? [])];
    },
    /** Nimmt eine Collection samt Inhalt fort, als hätte sie jemand auf dem Server gelöscht. */
    removeCollection(collectionUrl) {
      return collections.delete(new URL(collectionUrl).pathname);
    },
    /** Stellt eine Collection ans Ende der Auflistung: Server sagen keine Reihenfolge zu. */
    moveToEnd(collectionUrl) {
      const path = new URL(collectionUrl).pathname;
      const col = collections.get(path);
      collections.delete(path);
      collections.set(path, col);
    },
    /** Nennt der Server ETags? `false`: weder im Abruf noch in der Auflistung. */
    announceEtags(on) { announceEtags = !!on; },
    /** Wandelt ein GET die vCard in die verlangte Fassung um (sabre/dav, Nextcloud)? */
    convertsCards(/** @type {boolean} */ on) { converts = !!on; },
    /** Nennt ein Multiget fehlende Namen als 404-Eintrag? `false` (Vorgabe): er lässt sie aus. */
    missingAs404(on) { missingAs404 = !!on; },
    /** Antwortet ein DELETE mit If-Match auf ein fehlendes Objekt mit 412? `false` (Vorgabe): 404. */
    missingMatchAs412(/** @type {boolean} */ on) { missingMatchAs412 = !!on; },
    refuse(rule) { rules.push(rule); },
    /** Ein Multistatus, der nur die Home-Collection nennt - gültig, aber leer. */
    homeOnlyListing: () => multistatus([propResponse(homePath, '<d:resourcetype><d:collection/></d:resourcetype>')]),
    /** Ein Multistatus, der jede Ressource mit 403 quittiert. */
    forbiddenListing: () => multistatus([homePath, ...collections.keys()].map((path) =>
      `<d:response><d:href>${xmlEscape(path)}</d:href><d:status>HTTP/1.1 403 Forbidden</d:status></d:response>`)),
    /** Fehlerkörper, wie ihn sabre-basierte Server schicken: XML, kein Multistatus. */
    xmlError: (message = 'Service unavailable') =>
      `<?xml version="1.0" encoding="utf-8"?>\n<d:error xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns">`
      + `<s:exception>Sabre\\DAV\\Exception</s:exception><s:message>${xmlEscape(message)}</s:message></d:error>`,
    allowAll() { rules = []; },
    /** Alles zurück auf leer: Collections, Regeln, Protokoll. */
    reset() { collections.clear(); rules = []; requests.length = 0; announceEtags = true; missingAs404 = false; missingMatchAs412 = false; converts = false; },
    /** Anfragen einer Methode seit dem letzten `reset()`. */
    seen(method) { return requests.filter((r) => r.method === method); },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}
