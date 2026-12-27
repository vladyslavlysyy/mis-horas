// Conecta la app con Supabase: sesión, datos en vivo, envío sin pérdidas y notificaciones.
// index.html solo conoce claude.use('db' | 'user' | 'downloads'); aquí se le da eso mismo.
{
const cfg = window.CONFIG || {}, listo = !!(cfg.url && cfg.clave);
const secreta = /^sb_secret_/.test(cfg.clave || '') || (() => { try { return JSON.parse(atob(cfg.clave.split('.')[1])).role === 'service_role' } catch { return false } })();
const COPIA = 'horas-copia', PEND = 'horas-p:';
let sb = null, rol = null, uid = null, subs = [], abrir, saliendo = false;
const filas = new Map(); // 'col/id' -> { data, u }
let hay = false;         // ya hay algo que enseñar (copia local o servidor)
const dentro = new Promise(r => abrir = r);
const di = d => dispatchEvent(new CustomEvent('nube', { detail: d }));
const guarda = (k, v) => { try { localStorage.setItem(k, v); return true } catch { return false } };
const lee = k => { try { return JSON.parse(localStorage.getItem(k)) } catch { return null } };
const olvida = k => { try { localStorage.removeItem(k) } catch {} };

/* ---------- ventanas ---------- */
const el = (t, p = {}, ...h) => { const e = Object.assign(document.createElement(t), p); e.append(...h); return e };
const caja = el('dialog', { id: 'acceso' }); caja.setAttribute('aria-label', 'Tu cuenta'); document.body.append(caja);
let fija = false;
caja.addEventListener('cancel', e => { if (fija) e.preventDefault() });
function ventana(titulo, obligatoria, ...h) {
  fija = obligatoria;
  const cab = el('div', { className: 'dh' }, el('h2', { textContent: titulo }));
  if (!obligatoria) cab.append(el('button', { type: 'button', textContent: 'Cerrar', onclick: () => caja.close() }));
  caja.replaceChildren(cab, el('div', { className: 'db' }, ...h));
  if (!caja.open) caja.showModal();
}
const campo = (t, p) => { const i = el('input', p); return [el('label', {}, t, i), i] };

function entrar(aviso) {
  const [lm, m] = campo('Correo', { type: 'email', id: 'a-correo', required: true, autocomplete: 'username' });
  const [lc, c] = campo('Contraseña', { type: 'password', id: 'a-clave', required: true, autocomplete: 'current-password' });
  const er = el('p', { className: 'er', textContent: aviso || '', hidden: !aviso }); er.setAttribute('role', 'alert');
  const b = el('button', { className: 'p', textContent: 'Entrar' });
  const f = el('form', { className: 'db', style: 'padding:0' }, lm, lc, er, el('div', { className: 'row' }, b));
  f.onsubmit = async e => {
    e.preventDefault(); b.disabled = true; er.hidden = true;
    const { data, error } = await sb.auth.signInWithPassword({ email: m.value.trim(), password: c.value }).catch(error => ({ error }));
    if (error) {
      er.textContent = error.status === 400 ? 'El correo o la contraseña no son correctos.' : 'No hay conexión con el servidor. Prueba otra vez.';
      er.hidden = false; b.disabled = false; return;
    }
    await conSesion(data.session);
  };
  ventana('Entra en tu cuenta', true, f);
}

function cuenta() {
  const [ln, n] = campo('Contraseña nueva (mínimo 10 caracteres)', { type: 'password', id: 'a-nueva', minLength: 10, required: true, autocomplete: 'new-password' });
  const er = el('p', { hidden: true }); er.setAttribute('role', 'status');
  const f = el('form', { className: 'db', style: 'padding:0' }, ln, er, el('div', { className: 'row' }, el('button', { className: 'p', textContent: 'Cambiar contraseña' })));
  f.onsubmit = async e => {
    e.preventDefault(); const { error } = await sb.auth.updateUser({ password: n.value }).catch(error => ({ error }));
    er.textContent = error ? 'No se ha podido cambiar. Usa otra contraseña o prueba más tarde.' : 'Contraseña cambiada.'; er.hidden = false; if (!error) n.value = '';
  };
  const av = el('p', { textContent: { si: 'Notificaciones activadas en este dispositivo.', no: 'Las notificaciones están bloqueadas. Actívalas en los ajustes del teléfono, en Notificaciones > Mis horas.', instala: 'Para recibir notificaciones, abre la app en Safari y pulsa Compartir > Añadir a pantalla de inicio.', pide: 'Las notificaciones están apagadas en este dispositivo.', nada: 'Este navegador no admite notificaciones.' }[estado()] });
  const fila = el('div', { className: 'row' });
  if (estado() === 'pide') fila.append(el('button', { type: 'button', textContent: 'Activar notificaciones', onclick: () => { caja.close(); activa() } }));
  fila.append(el('button', { type: 'button', textContent: 'Cerrar sesión', onclick: salir }));
  ventana('Tu cuenta', false, av, f, fila);
}
async function salir() {
  await envia();
  const n = pendientes().length;
  if (n) return ventana('Hay cambios sin enviar', false, el('p', { textContent: 'Conéctate a internet antes de cerrar sesión. Si sales ahora, se pierden ' + n + ' cambios.' }));
  saliendo = true;
  try { const s = await (await navigator.serviceWorker.ready).pushManager.getSubscription(); if (s) { await sb.rpc('quitar_movil', { p_endpoint: s.endpoint }); await s.unsubscribe() } } catch {}
  olvida(COPIA); await sb.auth.signOut({ scope: 'local' }); location.reload();
}

/* ---------- sesión ---------- */
async function empieza() {
  const { data, error } = await sb.auth.getSession().catch(error => ({ data: {}, error })), g = lee(COPIA);
  if (data?.session) return conSesion(data.session);
  if (error && g?.uid) { deCopia(g); return setTimeout(empieza, 5000) } // sin red: se sigue con la copia
  entrar();
}
function deCopia(g) {
  if (hay) return; uid = g.uid; rol = g.rol; for (const [k, v] of g.filas) filas.set(k, v);
  hay = true; if (caja.open && fija) caja.close(); abrir(); avisa(); nota();
}
async function conSesion(s) {
  const g = lee(COPIA); if (g?.uid === s.user.id && Array.isArray(g.filas)) deCopia(g); // se ve al momento, sin esperar a la red
  uid = s.user.id;
  const { data, error } = await sb.from('personas').select('rol').eq('user_id', uid).maybeSingle();
  if (error) { if (!hay) entrar('No hay conexión con el servidor. Prueba otra vez.'); else setTimeout(() => conSesion(s), 5000); return nota(true) }
  if (!data) { olvida(COPIA); await sb.auth.signOut({ scope: 'local' }); return entrar('Esta cuenta todavía no tiene un papel asignado en Supabase.') }
  if (rol && rol !== data.rol) { olvida(COPIA); return location.reload() }
  rol = data.rol; if (caja.open && fija) caja.close();
  escucha(); await trae(); abrir(); envia(); barra(); if (estado() === 'si') suscribe().catch(() => {});
}

/* ---------- datos en vivo ---------- */
const pendientes = () => { const o = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(PEND)) { const v = lee(k); if (v?.uid === uid) o.push([k.slice(PEND.length), v]) } } } catch {} return o.sort((a, b) => a[1].t - b[1].t) };
const ram = new Map(); // si el navegador no deja guardar, la cola vive en memoria
const cola = () => [...pendientes(), ...ram];
function foto(c) {
  const m = new Map(), p = new Set();
  for (const [k, v] of filas) if (k.startsWith(c + '/')) m.set(k, v.data);
  for (const [k, v] of cola()) if (k.startsWith(c + '/')) { if (v.data) { m.set(k, v.data); p.add(k) } else m.delete(k) }
  return { metadata: { fromCache: false }, docs: [...m].map(([k, d]) => ({ id: k.slice(c.length + 1), data: () => d, metadata: { hasPendingWrites: p.has(k) } })) };
}
const avisa = c => { if (hay) for (const s of subs) if (!c || s.c === c) s.f(foto(s.c)) };
let tc; const copia = () => { clearTimeout(tc); tc = setTimeout(() => guarda(COPIA, JSON.stringify({ uid, rol, filas: [...filas] })), 300) };
function pon(r) { const k = r.col + '/' + r.id, v = filas.get(k); if (v && v.u > r.updated_at) return; filas.set(k, { data: r.data, u: r.updated_at }); copia(); avisa(r.col) }

let turno = 0;
async function trae() {
  const mio = ++turno, inicio = new Map(filas), todo = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from('docs').select('col,id,data,updated_at').order('col').order('id').range(i, i + 999);
    if (error) { nota(true); return false }
    todo.push(...data); if (data.length < 1000) break;
  }
  if (mio !== turno) return true;
  const visto = new Set();
  for (const r of todo) { const k = r.col + '/' + r.id, v = filas.get(k); visto.add(k); if (!v || !(v.u > r.updated_at)) filas.set(k, { data: r.data, u: r.updated_at }) }
  for (const [k, v] of inicio) if (!visto.has(k) && filas.get(k) === v) filas.delete(k); // borrado en otro dispositivo
  hay = true; copia(); avisa(); nota(false); return true;
}
let canal = null;
function escucha() {
  if (canal) return;
  canal = sb.channel('docs').on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, p => {
    if (p.eventType === 'DELETE') { if (filas.delete(p.old.col + '/' + p.old.id)) { copia(); avisa(p.old.col) } }
    else if (p.new?.col && p.new.data) pon(p.new); else trae();
  }).subscribe(e => { if (e === 'SUBSCRIBED') trae() });
  const vuelve = () => { if (!document.hidden) { trae(); envia() } }; // iOS corta la conexión en segundo plano
  document.addEventListener('visibilitychange', vuelve); addEventListener('online', vuelve); addEventListener('pageshow', e => e.persisted && vuelve());
  setInterval(() => { if (!document.hidden) trae() }, 45000);
}

/* ---------- envío sin pérdidas ---------- */
// Cada cambio se guarda primero en el dispositivo y se borra de ahí solo cuando el servidor lo confirma.
async function escribe(p, data) {
  const v = { data, uid, t: Date.now(), n: Math.random() };
  if (!guarda(PEND + p, JSON.stringify(v))) ram.set(p, v);
  avisa(p.split('/')[0]); envia();
}
const quita = (p, v) => { if (ram.get(p)?.n === v.n) ram.delete(p); if (lee(PEND + p)?.n === v.n) olvida(PEND + p) };
let enviando = null, espera = 2000, rel;
const envia = () => enviando ||= (async () => {
  await null; // para que 'enviando' quede asignado antes de terminar
  clearTimeout(rel); let otra = false;
  try {
    for (let l; (l = cola()).length;) {
      const [p, v] = l[0], i = p.indexOf('/'), col = p.slice(0, i), id = p.slice(i + 1);
      const { data: r, error, status } = await (v.data
        ? sb.from('docs').upsert({ col, id, data: v.data }).select('col,id,data,updated_at')
        : sb.from('docs').delete().eq('col', col).eq('id', id).select('id')).then(x => x, error => ({ error, status: 0 }));
      if (error) {
        const no = status >= 400 && status < 500 && ![401, 408, 429].includes(status) && !(status === 403 && !/42501/.test(error.code || ''));
        if (!no) { otra = true; break }
        quita(p, v); avisa(col); di({ aviso: 'El servidor no ha aceptado un cambio y se ha deshecho.' }); continue;
      }
      espera = 2000;
      if (v.data && r[0]) filas.set(p, { data: r[0].data, u: r[0].updated_at }); else if (!v.data) filas.delete(p); else otra = 'trae'; // había algo más nuevo
      quita(p, v); copia(); avisa(col);
    }
  } finally { enviando = null }
  nota(otra === true); if (otra === 'trae') trae();
  if (otra === true) { rel = setTimeout(envia, espera); espera = Math.min(espera * 2, 30000) }
})();
let caida = false;
function nota(x) {
  if (x !== undefined) caida = x; const n = cola().length;
  di({ nota: caida || !navigator.onLine ? (n ? 'Sin conexión. ' + (n === 1 ? 'Hay 1 cambio guardado' : 'Hay ' + n + ' cambios guardados') + ' en este dispositivo y se enviará solo al volver la red.' : 'Sin conexión. Ves los últimos datos guardados; puedes seguir apuntando.') : '' });
}
addEventListener('offline', () => nota(true));

const db = {
  doc: p => ({ set: d => escribe(p, d), delete: () => escribe(p, null) }),
  collection: c => ({ onSnapshot: f => { subs.push({ c, f }); if (hay) setTimeout(() => f(foto(c))) } })
};
const user = { isOwner: async () => rol === 'intern', id: async () => uid, can: async () => true };
const downloads = {
  async save({ filename, data }) {
    const a = new File([data], filename, { type: 'application/json' });
    if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [a] })) {
      try { await navigator.share({ files: [a] }); return } catch (e) { if (e.name === 'AbortError') throw { code: 'declined' } }
    }
    const u = URL.createObjectURL(a); el('a', { href: u, download: filename }).click(); setTimeout(() => URL.revokeObjectURL(u), 30000);
  }
};

/* ---------- notificaciones ---------- */
function estado() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && !navigator.standalone) return 'instala';
  if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) return 'nada';
  return { granted: 'si', denied: 'no', default: 'pide' }[Notification.permission];
}
const bytes = u => Uint8Array.from(atob(u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - u.length % 4) % 4)), c => c.charCodeAt(0));
async function clave() {
  let { data } = await sb.rpc('clave_avisos');
  if (!data) { // la primera vez, la función "avisar" crea las claves
    await fetch(cfg.url + '/functions/v1/avisar', { method: 'POST', headers: { apikey: cfg.clave, 'Content-Type': 'application/json' }, body: '{}' });
    ({ data } = await sb.rpc('clave_avisos'));
  }
  if (!data) throw new Error('sin clave'); return bytes(data);
}
async function suscribe() {
  const reg = await navigator.serviceWorker.ready, k = await clave(); let s = await reg.pushManager.getSubscription();
  const v = s?.options?.applicationServerKey && new Uint8Array(s.options.applicationServerKey);
  if (s && v && v.join() !== k.join()) { await s.unsubscribe(); s = null }
  s ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k });
  const j = s.toJSON(), { error } = await sb.rpc('guardar_movil', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
  if (error) throw error;
}
async function activa() {
  const p = await Notification.requestPermission(); // lo primero: iOS exige que sea dentro del toque
  if (p === 'granted') try { await suscribe(); di({ aviso: 'Notificaciones activadas' }) } catch { di({ aviso: 'No se han podido activar. Revisa la conexión y prueba otra vez.' }) }
  barra();
}
const franja = el('div', { className: 'note', id: 'avisos', hidden: true });
document.querySelector('#stat').after(franja);
function barra() {
  const e = estado(); franja.hidden = !['pide', 'instala'].includes(e) || Date.now() - (lee('horas-luego') || 0) < 3 * 864e5; if (franja.hidden) return;
  const b = el('div', { className: 'row' }); if (e === 'pide') b.append(el('button', { type: 'button', id: 'activa', textContent: 'Activar', onclick: activa }));
  b.append(el('button', { type: 'button', className: 'l', textContent: 'Ahora no', onclick: () => { guarda('horas-luego', Date.now()); barra() } }));
  franja.replaceChildren(el('div', { className: 'w' }, el('span', { textContent: e === 'pide' ? 'Activa las notificaciones para enterarte de los mensajes.' : 'Para recibir notificaciones, pulsa Compartir > Añadir a pantalla de inicio y abre la app desde ahí.' }), b));
}

/* ---------- arranque ---------- */
window.claude = {
  async use(n) {
    if (n === 'downloads') return downloads;
    if ((n !== 'db' && n !== 'user') || !listo || secreta) return null; // sin configurar: modo de prueba
    await dentro; return n === 'db' ? db : user;
  }
};
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.abre === 'mensajes') { if (location.hash === '#mensajes') dispatchEvent(new Event('hashchange')); else location.hash = 'mensajes'; if (listo && uid) trae() } });
}
if (secreta) ventana('Clave equivocada', true, el('p', { textContent: 'En config.js has puesto la clave secreta de Supabase. Cámbiala por la "publishable" y anula la secreta en Supabase, porque ya ha sido pública.' }));
else if (listo) {
  navigator.storage?.persist?.().catch(() => {});
  sb = supabase.createClient(cfg.url, cfg.clave);
  document.querySelector('#cfgb').after(el('button', { type: 'button', id: 'cuenta', textContent: 'Cuenta', onclick: cuenta }));
  sb.auth.onAuthStateChange(e => { if (e === 'SIGNED_OUT' && !saliendo && hay) setTimeout(() => entrar('La sesión ha caducado. Vuelve a entrar; lo que no se había enviado sigue guardado.')) });
  empieza();
}
}
