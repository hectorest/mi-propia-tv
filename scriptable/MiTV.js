// Mi TV — script para Scriptable (iPhone) · v2
//
// La app Mi TV lo abre al tocar un canal:
//   scriptable:///run/MiTV?url=<url del canal>&name=<nombre>
//
// 1. Pide el canal con una firma de reproductor aceptada (AppleCoreMedia) desde tu propia
//    conexión y lee la redirección con el token, sin seguirla.
// 2. Reproduce ese stream aquí mismo, en un visor con AirPlay. Así hay un único cliente
//    (Safari abría la URL dos veces: como navegador y como reproductor).
// 3. Si la imagen se para unos segundos, pide un token nuevo y continúa sola.
//
// Con &mode=safari se usa el comportamiento anterior (abrir la URL con token en Safari).

const UA = 'AppleCoreMedia/1.0.0';
const STALL_SECONDS = 8;      // segundos sin avanzar antes de renovar el token
const MAX_RENEWALS = 30;      // tope de renovaciones por sesión

const params = args.queryParameters || {};
const url = params.url;
const name = params.name || 'Mi TV';
const mode = params.mode || 'player';

const sleep = (ms) => new Promise((r) => Timer.schedule(ms, false, r));

async function alert(msg) {
  const a = new Alert();
  a.title = 'Mi TV';
  a.message = msg;
  a.addAction('Vale');
  await a.presentAlert();
}

function absolute(loc, base) {
  if (/^https?:\/\//i.test(loc)) return loc;
  const origin = (base.match(/^https?:\/\/[^/]+/i) || [''])[0];
  return loc.startsWith('/') ? origin + loc : base.replace(/[^/]*$/, '') + loc;
}

// Devuelve la URL con token, o lanza un error con el código del servidor.
async function resolveToken(u) {
  let target = null;
  const req = new Request(u);
  req.headers = { 'User-Agent': UA };
  req.timeoutInterval = 15;
  req.onRedirect = (next) => { target = next.url; return null; };
  await req.load();
  const res = req.response || {};
  const h = res.headers || {};
  const loc = target || h.Location || h.location;
  if (loc) return absolute(loc, u);
  if (res.statusCode === 200) return u;
  const err = new Error(`El servidor respondió ${res.statusCode || 'sin código'}`);
  err.code = res.statusCode;
  throw err;
}

// Reintenta unas cuantas veces: con 1 sola conexión, el servidor puede tardar en liberar la anterior.
async function resolveWithRetry(u, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await resolveToken(u); }
    catch (e) { last = e; await sleep(2000 + i * 1500); }
  }
  throw last;
}

function playerHtml(title) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>
  html,body{margin:0;height:100%;background:#000;color:#cfd5e0;font:14px -apple-system,sans-serif}
  video{position:fixed;inset:0;width:100%;height:100%;background:#000}
  #bar{position:fixed;left:0;right:0;top:0;padding:calc(10px + env(safe-area-inset-top)) 14px 10px;
       background:linear-gradient(#000c,#0000);pointer-events:none}
  #t{font-weight:600;font-size:16px;color:#fff}
  #s{font-size:12.5px;opacity:.85;margin-top:2px}
  #tap{position:fixed;left:50%;bottom:calc(40px + env(safe-area-inset-bottom));transform:translateX(-50%);
       background:#4f8cff;color:#fff;border:0;border-radius:22px;padding:12px 20px;font-size:15px;font-weight:600;display:none}
</style></head><body>
<video id="v" controls playsinline autoplay x-webkit-airplay="allow"></video>
<div id="bar"><div id="t">${esc(title)}</div><div id="s">Conectando…</div></div>
<button id="tap">🔊 Activar sonido</button>
<script>
  const v = document.getElementById('v'), s = document.getElementById('s'), tap = document.getElementById('tap');
  let lastT = 0, lastMove = Date.now(), stalledFlag = null, renewals = 0, airplay = false;
  const status = (m) => { s.textContent = m + (renewals ? ' · tokens renovados: ' + renewals : '') + (airplay ? ' · AirPlay' : ''); };
  function start() {
    lastMove = Date.now();
    v.muted = false;
    const p = v.play();
    if (p && p.catch) p.catch(() => { v.muted = true; v.play().catch(() => {}); tap.style.display = 'block'; });
  }
  tap.onclick = () => { v.muted = false; tap.style.display = 'none'; };
  window.setSrc = (u, n) => { renewals = n || 0; stalledFlag = null; v.src = u; start(); status('Cargando…'); return true; };
  window.stopVideo = () => { v.pause(); v.removeAttribute('src'); v.load(); return true; };
  v.addEventListener('timeupdate', () => {
    if (v.currentTime > lastT + 0.2) { lastT = v.currentTime; lastMove = Date.now(); if (!stalledFlag) status('Reproduciendo'); }
  });
  v.addEventListener('waiting', () => status('Cargando…'));
  v.addEventListener('error', () => { stalledFlag = 'error ' + (v.error ? v.error.code : ''); });
  v.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => { airplay = !!v.webkitCurrentPlaybackTargetIsWireless; status(s.textContent.split(' · ')[0]); });
  // Avisa a Scriptable cuando la imagen lleva un rato sin avanzar (o hay error), o a los 25 s para que compruebe si se cerró el visor.
  window.waitForStall = () => new Promise((resolve) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const idle = (Date.now() - lastMove) / 1000;
      if (stalledFlag) { clearInterval(iv); resolve(stalledFlag); }
      else if (v.src && !v.paused && idle > ${STALL_SECONDS}) { clearInterval(iv); resolve('parado ' + Math.round(idle) + ' s'); }
      else if (Date.now() - t0 > 25000) { clearInterval(iv); resolve('ok'); }
    }, 1000);
  });
</script></body></html>`;
}

async function runPlayer() {
  let tokenUrl;
  try { tokenUrl = await resolveWithRetry(url); }
  catch (e) { await alert(`No se pudo abrir el canal: ${e.message}.`); return; }

  const wv = new WebView();
  await wv.loadHTML(playerHtml(name), 'http://localhost/');
  let closed = false;
  wv.present(true).then(() => { closed = true; });
  await wv.evaluateJavaScript(`setSrc(${JSON.stringify(tokenUrl)}, 0)`);

  let renewals = 0;
  while (!closed) {
    let reason;
    try { reason = await wv.evaluateJavaScript('waitForStall().then(completion)', true); }
    catch (_) { break; }
    if (closed) break;
    if (reason === 'ok') continue;

    if (++renewals > MAX_RENEWALS) {
      await wv.evaluateJavaScript(`document.getElementById('s').textContent = 'Demasiados cortes seguidos. Cierra y vuelve a abrir el canal.'`);
      break;
    }
    // Libera la conexión actual antes de pedir otra (la cuenta solo admite 1).
    const msg = `Se ha parado (${reason}). Renovando token…`;
    await wv.evaluateJavaScript(`stopVideo(); document.getElementById('s').textContent = ${JSON.stringify(msg)}; true`).catch(() => {});
    await sleep(1500);
    try {
      tokenUrl = await resolveWithRetry(url);
      await wv.evaluateJavaScript(`setSrc(${JSON.stringify(tokenUrl)}, ${renewals})`);
    } catch (e) {
      await wv.evaluateJavaScript(`document.getElementById('s').textContent = ${JSON.stringify('No se pudo renovar: ' + e.message + '. Reintentando…')}`).catch(() => {});
      await sleep(4000);
    }
  }
  Script.complete();
}

// ---------- Diagnóstico de cortes ----------
// Imita a un reproductor: pide la lista del canal cada pocos segundos con el mismo token y apunta
// qué responde el servidor, para ver en qué momento y por qué deja de servir el directo.
const IPHONE_ACM = 'AppleCoreMedia/1.0.0.22H31 (iPhone; U; CPU OS 18_7 like Mac OS X; es_es)';

function maskUrl(u) {
  return String(u)
    .replace(/\/[A-Za-z0-9_\-=.%]{20,}/g, '/TOKEN')
    .replace(/([?&][^=]+=)[^&]{12,}/g, '$1TOKEN');
}

async function getPlaylist(u, ua) {
  const req = new Request(u);
  req.headers = { 'User-Agent': ua };
  req.timeoutInterval = 10;
  let finalUrl = u;
  req.onRedirect = (next) => { finalUrl = next.url; return next; };
  let text = '';
  try { text = await req.loadString(); } catch (e) { return { code: 'ERR ' + e, text: '' }; }
  return { code: (req.response || {}).statusCode, text, finalUrl };
}

function summarize(text, base) {
  if (!text || !text.startsWith('#EXTM3U')) return 'no es m3u8' + (text ? ': ' + text.slice(0, 60).replace(/\s+/g, ' ') : '');
  const seq = (text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1];
  const segs = text.split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
  const master = /#EXT-X-STREAM-INF/.test(text);
  const end = /#EXT-X-ENDLIST/.test(text) ? ' ENDLIST' : '';
  return `${master ? 'maestra' : 'seq=' + seq} trozos=${segs.length}${end}` + (segs[0] ? ` 1º=${maskUrl(absolute(segs[0], base))}` : '');
}

async function pollTest(title, firstUa, ua, rounds, report) {
  report.push(`\n== ${title} ==`);
  let tokenUrl;
  try { tokenUrl = await resolveWithRetry(url, 3); }
  catch (e) { report.push('No se obtuvo token: ' + e.message); return; }
  report.push('Token: ' + maskUrl(tokenUrl));
  const t0 = Date.now();
  let playlistUrl = tokenUrl;
  if (firstUa) {
    const r = await getPlaylist(tokenUrl, firstUa);
    report.push(`  t=0s [${firstUa.slice(0, 18)}] ${r.code} ${summarize(r.text, r.finalUrl)}`);
  }
  for (let i = 0; i < rounds; i++) {
    const r = await getPlaylist(playlistUrl, ua);
    let line = `  t=${Math.round((Date.now() - t0) / 1000)}s ${r.code} ${summarize(r.text, r.finalUrl || playlistUrl)}`;
    // Si es una lista maestra, sigue la variante como haría el reproductor.
    if (r.text && /#EXT-X-STREAM-INF/.test(r.text)) {
      const v = r.text.split(/\r?\n/).find((l) => l && !l.startsWith('#'));
      if (v) { playlistUrl = absolute(v, r.finalUrl || playlistUrl); line += ' → variante'; }
    }
    // En la primera vuelta, comprueba también que un trozo de vídeo se descarga.
    if (i === 1 && r.text) {
      const seg = r.text.split(/\r?\n/).filter((l) => l && !l.startsWith('#')).pop();
      if (seg && !/\.m3u8/i.test(seg)) {
        const sr = new Request(absolute(seg, r.finalUrl || playlistUrl));
        sr.headers = { 'User-Agent': ua }; sr.timeoutInterval = 10;
        try { const d = await sr.load(); line += ` | trozo ${(sr.response || {}).statusCode} ${d ? Math.round(d.length / 1024) + 'KB' : ''}`; }
        catch (e) { line += ' | trozo ERR'; }
      }
    }
    report.push(line);
    await sleep(4000);
  }
}

async function runDiag() {
  const a = new Alert();
  a.title = 'Diagnóstico de cortes';
  a.message = 'Tardará unos 2 minutos. No cierres Scriptable ni bloquees el iPhone, y no reproduzcas nada en otros dispositivos mientras tanto.';
  a.addAction('Empezar'); a.addCancelAction('Cancelar');
  if ((await a.presentAlert()) === -1) { Script.complete(); return; }

  const report = [`Diagnóstico Mi TV — ${new Date().toISOString()}`, `Canal: ${name}`];
  await pollTest('A · firma corta de reproductor, cada 4 s', null, UA, 9, report);
  await sleep(8000);
  await pollTest('B · firma completa de iPhone (como el visor)', null, IPHONE_ACM, 9, report);
  await sleep(8000);
  await pollTest('C · primero como navegador, luego reproductor (como Safari)', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', IPHONE_ACM, 6, report);

  const text = report.join('\n');
  Pasteboard.copy(text);
  const done = new Alert();
  done.title = 'Informe copiado';
  done.message = 'Pégalo en la conversación.\n\n' + text.slice(0, 1500);
  done.addAction('Vale');
  await done.presentAlert();
  Script.complete();
}

async function runSafari() {
  try { Safari.open(await resolveToken(url)); }
  catch (e) { await alert(`No se pudo abrir el canal: ${e.message}.`); }
  Script.complete();
}

if (!url) {
  await alert('Este script se abre desde la app Mi TV al tocar un canal.');
  Script.complete();
} else if (mode === 'safari') {
  await runSafari();
} else if (mode === 'diag') {
  await runDiag();
} else {
  await runPlayer();
}
