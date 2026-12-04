import { FIREBASE_CONFIG } from './firebase-config.js';

export const mode = FIREBASE_CONFIG.apiKey ? 'firebase' : 'local';
const LS = 'arriversed_data_v1', AU = 'arriversed_user';
const DEMO = { email: 'admin@arriversed.com', password: 'admin123' };

function localApi() {
  const L = new Set(), A = new Set();
  const read = () => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; } };
  const get = (o, p) => p.split('/').reduce((a, k) => (a == null ? undefined : a[k]), o);
  const fire = () => { const d = read(); L.forEach(l => l.cb(get(d, l.p) ?? null)); };
  addEventListener('storage', e => { if (e.key === LS) fire(); });
  const user = () => { try { const e = sessionStorage.getItem(AU); return e ? { email: e } : null; } catch (x) { return null; } };
  return {
    watch(p, cb) { L.add({ p, cb }); cb(get(read(), p) ?? null); },
    async write(p, v) {
      const d = read(), ks = p.split('/'); let o = d;
      ks.slice(0, -1).forEach(k => { o = o[k] = o[k] || {}; });
      if (v === null) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = v;
      try { localStorage.setItem(LS, JSON.stringify(d)); } catch (e) {}
      fire();
    },
    async get(p) { return get(read(), p) ?? null; },
    async login(e, pw) {
      if (e !== DEMO.email || pw !== DEMO.password) throw new Error('Wrong email or password.');
      try { sessionStorage.setItem(AU, e); } catch (x) {}
      A.forEach(f => f({ email: e }));
    },
    async logout() { try { sessionStorage.removeItem(AU); } catch (x) {} A.forEach(f => f(null)); },
    onAuth(cb) { A.add(cb); cb(user()); }
  };
}

async function fbApi() {
  const V = 'https://www.gstatic.com/firebasejs/10.12.0/';
  const [{ initializeApp }, D, Au] = await Promise.all([import(V + 'firebase-app.js'), import(V + 'firebase-database.js'), import(V + 'firebase-auth.js')]);
  const app = initializeApp(FIREBASE_CONFIG), db = D.getDatabase(app), au = Au.getAuth(app);
  return {
    watch: (p, cb) => D.onValue(D.ref(db, p), s => cb(s.val())),
    write: (p, v) => (v === null ? D.remove(D.ref(db, p)) : D.set(D.ref(db, p), v)),
    get: async p => (await D.get(D.ref(db, p))).val(),
    login: (e, pw) => Au.signInWithEmailAndPassword(au, e, pw),
    logout: () => Au.signOut(au),
    onAuth: cb => Au.onAuthStateChanged(au, cb)
  };
}

const api = mode === 'firebase' ? await fbApi() : localApi();
export const watch = (p, cb) => api.watch(p, cb);
export const write = (p, v) => api.write(p, v);
export const get = p => api.get(p);
export const login = (e, pw) => api.login(e, pw);
export const logout = () => api.logout();
export const onAuth = cb => api.onAuth(cb);
export const push = (p, v) => api.write(p + '/' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), v);

/* Routes and four empty bays are created once. Vehicles start empty: add them in the console. */
export async function seedIfEmpty() {
  if ((await api.get('meta/seeded')) !== null) return;
  await api.write('routes/calamba_to_batangas', { name: 'Calamba to Batangas City', olat: 14.2059, olng: 121.1566, dlat: 13.7885, dlng: 121.0617 });
  await api.write('routes/batangas_to_calamba', { name: 'Batangas City to Calamba', olat: 13.7885, olng: 121.0617, dlat: 14.2059, dlng: 121.1566 });
  for (let i = 1; i <= 4; i++) await api.write('bays/bay_' + i, { name: 'Bay ' + i, occupied: 0, status: 'QUEUED' });
  await api.write('meta/seeded', true);
}
if (mode === 'local') await seedIfEmpty();
