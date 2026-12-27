// Envía las notificaciones pendientes a los móviles.
// La base de datos la llama cuando llega un mensaje. No recibe datos: solo vacía la cola,
// así que llamarla desde fuera no sirve para enviar nada ni para leer mensajes.
// Desactiva "Verify JWT" en los ajustes de esta función.
import webpush from 'npm:web-push@3.6.7';

const base = Deno.env.get('SUPABASE_URL')!;
const clave = (() => {
  try { return Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')!))[0] as string; }
  catch { return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!; }
})();
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function rpc(nombre: string, args: Record<string, unknown> = {}) {
  const r = await fetch(`${base}/rest/v1/rpc/${nombre}`, {
    method: 'POST',
    headers: { apikey: clave, Authorization: `Bearer ${clave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${nombre}: ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

type Envio = { id: number; msg: string; titulo: string; cuerpo: string; endpoint: string | null; p256dh: string; auth: string };

// true: entregado o ya no tiene sentido. false: hay que volver a intentarlo.
async function envia(e: Envio, k: { publica: string; privada: string }, muertos: string[]) {
  if (!e.endpoint) return true;
  try {
    const d = webpush.generateRequestDetails(
      { endpoint: e.endpoint, keys: { p256dh: e.p256dh, auth: e.auth } },
      JSON.stringify({ titulo: e.titulo, cuerpo: e.cuerpo, msg: e.msg }),
      { vapidDetails: { subject: base.replace(/^http:/, 'https:'), publicKey: k.publica, privateKey: k.privada }, TTL: 86400, urgency: 'high' },
    );
    const r = await fetch(d.endpoint, {
      method: d.method, headers: d.headers as HeadersInit, body: d.body as BodyInit,
      signal: AbortSignal.timeout(8000), redirect: 'error',
    });
    await r.body?.cancel();
    if (r.ok) return true;
    console.error('aviso rechazado', r.status, new URL(e.endpoint).host);
    if (r.status === 404 || r.status === 410) { muertos.push(e.endpoint); return true; }
    return r.status < 500 && r.status !== 429;
  } catch (x) {
    console.error('aviso sin enviar', (x as Error).message);
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    // La primera vez crea las claves de notificación y las guarda en la base de datos
    const nuevas = webpush.generateVAPIDKeys();
    const k = await rpc('avisos_inicio', { p_url: base, p_publica: nuevas.publicKey, p_privada: nuevas.privateKey });
    let n = 0;
    for (let vuelta = 0; vuelta < 5; vuelta++) {
      const envios: Envio[] = await rpc('avisos_tomar');
      if (!envios.length) break;
      const muertos: string[] = [];
      const bien = await Promise.all(envios.map((e) => envia(e, k, muertos)));
      const falla = new Set(envios.filter((_, i) => !bien[i]).map((e) => e.id));
      const hechos = [...new Set(envios.map((e) => e.id))].filter((id) => !falla.has(id));
      await rpc('avisos_hecho', { p_ids: hechos, p_muertos: muertos });
      n += hechos.length;
    }
    return Response.json({ enviados: n }, { headers: cors });
  } catch (e) {
    console.error((e as Error).message);
    return Response.json({ error: 'No se han podido enviar los avisos' }, { status: 500, headers: cors });
  }
});
