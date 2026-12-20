// intervals.icu and Google Drive clients. Keys come from settings saved in this browser only.

const ICU = 'https://intervals.icu/api/v1';

function icuHeaders(s) {
  return { Authorization: 'Basic ' + btoa('API_KEY:' + s.apiKey.trim()) };
}

async function icuGet(s, path, as = 'json') {
  const res = await fetch(ICU + path, { headers: icuHeaders(s) });
  if (res.status === 401 || res.status === 403) throw new Error('intervals.icu refused the API key. Check it in Settings.');
  if (!res.ok) throw new Error(`intervals.icu ${res.status} on ${path}`);
  return as === 'json' ? res.json() : res.arrayBuffer();
}

const athlete = (s) => encodeURIComponent((s.athleteId || '0').trim() || '0');

export const icu = {
  me: (s) => icuGet(s, `/athlete/${athlete(s)}`),
  activities: (s, oldest, newest) =>
    icuGet(s, `/athlete/${athlete(s)}/activities?oldest=${oldest}&newest=${newest}`),
  wellness: (s, oldest, newest) =>
    icuGet(s, `/athlete/${athlete(s)}/wellness?oldest=${oldest}&newest=${newest}`),
  async streams(s, id) {
    const arr = await icuGet(s, `/activity/${encodeURIComponent(id)}/streams.json?types=time,watts,heartrate,cadence`);
    const out = {};
    for (const st of arr || []) out[st.type] = st.data;
    return out;
  },
  /** Original uploaded file (FIT from Zwift/Wahoo). Unzips gzip if needed. */
  async originalFile(s, id) {
    const buf = await icuGet(s, `/activity/${encodeURIComponent(id)}/file`, 'buffer');
    const b = new Uint8Array(buf);
    if (b[0] === 0x1f && b[1] === 0x8b && 'DecompressionStream' in window) {
      const ds = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Uint8Array(await new Response(ds).arrayBuffer());
    }
    return b;
  },
};

// ---------------- Google Drive ----------------
const SCOPE = 'https://www.googleapis.com/auth/drive';
let token = null, tokenExp = 0, tokenClient = null;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((ok, fail) => {
    const sc = document.createElement('script');
    sc.src = 'https://accounts.google.com/gsi/client';
    sc.onload = ok; sc.onerror = () => fail(new Error('Could not load Google sign-in.'));
    document.head.appendChild(sc);
  });
}

export const drive = {
  signedIn: () => token && Date.now() < tokenExp,
  async signIn(s, interactive = true) {
    if (drive.signedIn()) return token;
    if (!s.googleClientId) throw new Error('Add your Google OAuth client ID in Settings first.');
    await loadGis();
    return new Promise((ok, fail) => {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: s.googleClientId.trim(),
        scope: SCOPE,
        callback: (r) => {
          if (r.error) return fail(new Error('Google sign-in: ' + r.error));
          token = r.access_token; tokenExp = Date.now() + (r.expires_in - 60) * 1000;
          ok(token);
        },
        error_callback: (e) => fail(new Error('Google sign-in closed: ' + (e?.type || 'unknown'))),
      });
      tokenClient.requestAccessToken({ prompt: interactive ? '' : 'none' });
    });
  },
  async req(url, opts = {}) {
    const res = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
    if (!res.ok) throw new Error(`Drive ${res.status}: ${(await res.text()).slice(0, 160)}`);
    return res.json();
  },
  async find(name, parentId, folder) {
    const q = [`name = '${name.replace(/'/g, "\\'")}'`, 'trashed = false'];
    if (parentId) q.push(`'${parentId}' in parents`);
    if (folder) q.push(`mimeType = 'application/vnd.google-apps.folder'`);
    const r = await drive.req(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q.join(' and '))}&fields=files(id,name)&pageSize=10`);
    return r.files?.[0] || null;
  },
  async folder(name, parentId) {
    const f = await drive.find(name, parentId, true);
    if (f) return f.id;
    const r = await drive.req('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: parentId ? [parentId] : undefined }),
    });
    return r.id;
  },
  /** Create or overwrite a file by name in a folder. */
  async put(name, parentId, data, mime) {
    const f = await drive.find(name, parentId, false);
    if (!f) return drive.upload(name, parentId, data, mime, true);
    const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${f.id}?uploadType=media`, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': mime }, body: data,
    });
    if (!res.ok) throw new Error(`Drive ${res.status}`);
    return 'updated';
  },
  async readText(id) {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error(`Drive ${res.status}`);
    return res.text();
  },
  async upload(name, parentId, data, mime, force = false) {
    if (!force && await drive.find(name, parentId, false)) return 'exists';
    const boundary = 'tt' + Math.random().toString(36).slice(2);
    const meta = JSON.stringify({ name, parents: [parentId] });
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`,
      `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`, data, `\r\n--${boundary}--`,
    ]);
    await drive.req('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
    });
    return 'uploaded';
  },
};
