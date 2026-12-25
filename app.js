/* AMSN - Action Missionnaire de Salut des Nations - site communautaire */
(function () {
'use strict';
const CFG = window.AMSN_CONFIG || {};
const $ = (s, r) => (r || document).querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => (/^https?:\/\//i.test(u || '') ? u : '');
const nl = s => esc(s).replace(/\n/g, '<br>');
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const lsDel = k => { try { localStorage.removeItem(k); } catch (e) {} };

/* ---------- API : tout passe par une seule fonction Edge (aucune clé dans le site) ---------- */
async function api(action, args) {
  let r, j = null;
  try {
    r = await fetch(CFG.api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, args || {})) });
  } catch (e) { throw new Error('Connexion impossible'); }
  try { j = await r.json(); } catch (e) {}
  if (!r.ok) throw new Error((j && j.message) || 'Une erreur est survenue');
  return j;
}
const rpc = (fn, args) => api('rpc', { fn, args: args || {} });

/* ---------- état ---------- */
const DEFAULT_SITE = { name: 'Action Missionnaire de Salut des Nations', short: 'AMSN', motto: 'Vie éternelle', leader_name: 'Edgard Brieuc NTSIE', leader_title: 'Visionnaire', leader_initials: 'AP' };
let DB = { cities: [], groups: [], posts: [], site: {}, rem: [] };
let S = lsGet('amsn_session', null);           // { token, account }
let P = Object.assign({ mode: 'all', groups: [], cities: [], seen: null, alerts: false }, lsGet('amsn_prefs', {}));
if (!P.seen) { P.seen = new Date().toISOString(); lsSet('amsn_prefs', P); }
let G = {}, C = {};
let loaded = false, loadErr = false;
const site = () => {
  const o = Object.assign({}, DEFAULT_SITE, DB.site || {});
  if (/^Edgar\b/.test(o.leader_name || '')) o.leader_name = o.leader_name.replace(/^Edgar\b/, 'Edgard');   // ancienne orthographe enregistrée
  if (!o.leader_title || o.leader_title === 'Dirigeant') o.leader_title = 'Visionnaire';
  return o;
};
let pushT;
const savePrefs = () => { lsSet('amsn_prefs', P); clearTimeout(pushT); if (P.alerts && P.push) pushT = setTimeout(() => syncPush(false), 1500); };

function index() {
  G = {}; C = {};
  DB.groups.forEach(g => G[g.id] = g);
  DB.cities.forEach(c => C[c.id] = c);
}
async function loadAll() {
  const d = await api('public');
  DB.cities = d.cities || []; DB.groups = (d.groups || []).filter(g => g.kind !== 'cellule'); DB.posts = d.posts || []; DB.rem = d.reminders || [];
  DB.site = (d.site && d.site.value) || {};
  index();
}
async function reloadPosts() { const d = await api('posts'); DB.posts = d.posts || []; DB.rem = d.reminders || []; }

/* ---------- utilitaires ---------- */
const toastEl = () => $('#toast');
let toastT;
function toast(msg, err) {
  const t = toastEl(); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, err ? 4500 : 2600);
}
function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'à l’instant';
  if (s < 3600) return 'il y a ' + Math.floor(s / 60) + ' min';
  if (s < 86400) return 'il y a ' + Math.floor(s / 3600) + ' h';
  if (s < 86400 * 2) return 'hier';
  if (s < 86400 * 30) return 'il y a ' + Math.floor(s / 86400) + ' jours';
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}
const fdate = iso => new Date(iso).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const ftime = iso => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h');
const digits = s => String(s || '').replace(/\D/g, '');
function waNumber(p) { const d = digits(p); if (!d) return ''; return d.length === 9 ? '242' + d : d; }
function phoneLinks(p) {
  const d = digits(p); if (!d) return '';
  return `<a class="lnk" href="tel:${esc(d)}">${esc(p)}</a> · <a class="lnk" href="https://wa.me/${esc(waNumber(p))}" target="_blank" rel="noopener">WhatsApp</a>`;
}
const groupName = id => (G[id] ? G[id].name : 'Groupe');
function postTag(p) {
  if (p.scope === 'all') return '<span class="tag r">Pour tous</span>';
  const g = G[p.group_id]; if (!g) return '';
  return `<span class="tag ${g.kind === 'cellule' ? 'g' : ''}">${esc(g.name)}</span>`;
}
function sortPosts(a, b) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return new Date(b.created_at) - new Date(a.created_at);
}
function progressHtml(g) {
  if (!g.progress_pct && !g.progress_title) return '';
  return `<div class="bar"><i style="width:${Math.max(0, Math.min(100, g.progress_pct || 0))}%"></i></div><div class="row"><span>${esc(g.progress_title || 'Avancement')}</span><b>${g.progress_pct || 0} %</b></div>`;
}

/* ---------- abonnements / notifications ---------- */
function relevant(p) {
  if (p.scope === 'all') return true;
  const g = G[p.group_id]; if (!g) return false;
  if (g.is_general) return true;              // l'assemblée générale arrive toujours
  if (P.mode === 'all') return true;
  if (P.groups.includes(g.id)) return true;
  if (g.parent_id && P.groups.includes(g.parent_id)) return true;
  if (g.city_id && P.cities.includes(g.city_id)) return true;
  return false;
}
const unread = () => DB.posts.filter(p => p.type !== 'predication' && relevant(p) && new Date(p.created_at) > new Date(P.seen));
function markSeen() { P.seen = new Date().toISOString(); savePrefs(); renderTop(); }
let known = new Set();
let lastCheck = Date.now();
async function checkNew(first) {
  if (!first && Date.now() - lastCheck < 60000) return;
  lastCheck = Date.now();
  try {
    const before = new Set(DB.posts.map(p => p.id));
    await reloadPosts();
    if (!first) {
      const fresh = DB.posts.filter(p => !before.has(p.id) && relevant(p) && p.type !== 'predication');
      if (fresh.length && P.alerts && !P.push) fresh.slice(0, 3).forEach(notify);
      if (fresh.length) { renderTop(); if (/^#\/(annonces)?$|^$|^#\/$/.test(location.hash) || !location.hash) route(true); }
    }
  } catch (e) {}
}
async function notify(p) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const title = p.scope === 'all' ? 'Annonce pour tous' : groupName(p.group_id);
  const opts = { body: p.title, icon: 'icon-192.png', badge: 'icon-192.png', tag: p.id, data: { url: './index.html#/annonces' } };
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) return reg.showNotification(title, opts);
  } catch (e) {}
  try { new Notification(title, opts); } catch (e) {}
}
/* ---------- alertes : vraie notification, même site fermé (Web Push) ---------- */
const pushOk = () => !!(CFG.vapid && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
function b64u8(b) {
  const p = '='.repeat((4 - b.length % 4) % 4), r = atob((b + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(r, c => c.charCodeAt(0));
}
async function syncPush(ask) {
  if (!pushOk()) return false;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    if (!ask && Notification.permission !== 'granted') return false;
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u8(CFG.vapid) });
  }
  await api('push_subscribe', { subscription: sub.toJSON(), prefs: { mode: P.mode, groups: P.groups, cities: P.cities } });
  P.push = true; lsSet('amsn_prefs', P);
  return true;
}
async function enableAlerts() {
  if (!('Notification' in window)) { toast('Votre navigateur ne gère pas les alertes', true); return; }
  if (isIOS() && !isStandalone()) { toast('Sur iPhone : ajoutez d’abord le site à l’écran d’accueil', true); return; }
  const r = await Notification.requestPermission();
  P.alerts = r === 'granted'; savePrefs();
  if (P.alerts && pushOk()) {
    try { await syncPush(true); toast('Alertes activées : vous serez prévenu même site fermé'); }
    catch (e) { P.push = false; lsSet('amsn_prefs', P); toast('Alertes activées (site ouvert seulement)', true); }
  } else toast(P.alerts ? 'Alertes activées sur cet appareil' : 'Alertes refusées', !P.alerts);
  route(true);
}
async function disableAlerts() {
  P.alerts = false; const had = P.push; P.push = false; lsSet('amsn_prefs', P);
  try {
    if (had && pushOk()) {
      const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
      if (sub) { const ep = sub.endpoint; await sub.unsubscribe(); await api('push_unsubscribe', { endpoint: ep }); }
    }
  } catch (e) {}
  route(true);
}

/* ---------- squelette ---------- */
function renderTop() {
  const s = site(), n = unread().length;
  $('#top').innerHTML = `<a class="home" href="#/"><img src="logo.png" alt=""><b>${esc((s.name || '').toUpperCase())}</b></a>
  <button class="bell" id="bellBtn" aria-label="Notifications">🔔${n ? `<em>${n > 99 ? '99+' : n}</em>` : ''}</button>
  <button class="bg" id="burger" aria-label="Menu"><i></i><i></i><i></i></button>`;
  $('#bellBtn').onclick = () => { location.hash = '#/notifications'; };
  $('#burger').onclick = toggleDrawer;
  document.title = s.name;
}
function renderNav() {
  const h = (location.hash || '#/').split('/')[1] || '';
  const items = [['', '🏠', 'Accueil'], ['annonces', '📣', 'Annonces'], ['groupes', '⛪', 'Groupes'], ['cultes', '📅', 'Cultes'], ['dons', '🙏', 'Dons']];
  $('#nav').innerHTML = items.map(i => `<a href="#/${i[0]}" class="${h === i[0] || (i[0] === 'groupes' && h === 'groupe') ? 'on' : ''}"><span>${i[1]}</span>${i[2]}</a>`).join('');
}
function toggleDrawer(force) {
  const d = $('#drawer');
  if (force === false || !d.hidden) { d.hidden = true; return; }
  const links = [['', 'Accueil'], ['annonces', 'Annonces'], ['groupes', 'Assemblées'], ['cultes', 'Cultes et événements'], ['dons', 'Dons'], ['contact', 'Contact'], ['notifications', 'Notifications'], [S ? 'espace' : 'connexion', S ? 'Mon espace' : 'Espace responsables']];
  d.innerHTML = '<nav>' + links.map(l => `<a href="#/${l[0]}">${l[1]}</a>`).join('') + '</nav>';
  d.hidden = false;
  d.onclick = e => { if (e.target === d || e.target.closest('a')) d.hidden = true; };
}

/* ---------- vues publiques ---------- */
function postCard(p, opts) {
  opts = opts || {};
  const u = safeUrl(p.url);
  let when = '';
  if (p.event_date) when = `<p><b>📅 ${esc(fdate(p.event_date))} à ${esc(ftime(p.event_date))}</b>${p.place ? ' · 📍 ' + esc(p.place) : ''}</p>`;
  else if (p.place) when = `<p>📍 ${esc(p.place)}</p>`;
  const typ = p.type === 'evenement' ? '<span class="tag r">Événement</span> ' : p.type === 'predication' ? '<span class="tag">Prédication</span> ' : '';
  return `<div class="card"><div>${typ}${postTag(p)}${p.pinned ? ' <span class="tag">📌 Épinglé</span>' : ''}</div>
  <h3>${esc(p.title)}</h3>${when}${p.body ? `<p>${nl(p.body)}</p>` : ''}
  ${u ? `<div class="btns2"><a class="btn sm p" href="${esc(u)}" target="_blank" rel="noopener">${p.type === 'predication' ? '▶ Écouter / regarder' : 'Ouvrir le lien'}</a></div>` : ''}
  <div class="m">Publié par ${esc(p.author_name || '—')} · ${esc(ago(p.created_at))}</div>${opts.extra || ''}</div>`;
}
function groupCard(g) {
  const city = g.city_id && C[g.city_id] ? C[g.city_id].name : '';
  return `<a href="#/groupe/${g.id}" style="text-decoration:none;color:inherit"><div class="card"><span class="tag ${g.kind === 'cellule' ? 'g' : ''}">${g.kind === 'cellule' ? 'Cellule' : 'Assemblée'}</span>
  <h3>${esc(g.name)}</h3><p>${esc([city, g.responsable].filter(Boolean).join(' · ') || g.description || '')}</p>${progressHtml(g)}</div></a>`;
}
function nextEvent() {
  const now = Date.now() - 3 * 3600e3;
  return DB.posts.filter(p => p.type === 'evenement' && p.event_date && new Date(p.event_date).getTime() >= now && relevant(p))
    .sort((a, b) => new Date(a.event_date) - new Date(b.event_date))[0];
}
function vHome() {
  const s = site(), words = (s.name || '').split(' '), a = words.slice(0, 2).join(' '), b = words.slice(2).join(' ');
  const ev = nextEvent();
  let culte = '';
  if (ev) {
    const d = new Date(ev.event_date);
    culte = `<div class="culte"><div class="d"><small>${esc(d.toLocaleDateString('fr-FR', { weekday: 'short' }).toUpperCase().replace('.', ''))}</small><span>${d.getDate()}</span></div><div><h3>${esc(ev.title)}</h3><p>${esc(ftime(ev.event_date))} · ${esc(ev.scope === 'all' ? 'Toute la communauté' : groupName(ev.group_id))}</p>${ev.place ? `<p>📍 ${esc(ev.place)}</p>` : ''}</div></div>`;
  } else if (s.cultes) {
    culte = `<div class="culte"><div class="d"><span>⛪</span></div><div><h3>Nos cultes</h3><p>${nl(s.cultes)}</p></div></div>`;
  }
  const posts = DB.posts.filter(p => p.type !== 'predication' && relevant(p)).sort(sortPosts).slice(0, 3);
  const gens = DB.groups.slice().sort((x, y) => (y.is_general - x.is_general) || (x.kind === y.kind ? 0 : x.kind === 'assemblee' ? -1 : 1)).slice(0, 4);
  const mtn = s.mtn_number, air = s.airtel_number;
  return `<div class="hero"><img src="logo.png" alt="Logo"><h1><span class="a">${esc(a)}</span>${b ? `<span class="b">${esc(b)}</span>` : ''}</h1><div class="arc"></div>${s.motto ? `<p>${esc(s.motto)}</p>` : ''}
  <div class="btns"><a class="btn p" href="#/groupes">Nous rejoindre</a><a class="btn s" href="#/annonces">Les annonces</a></div></div>
  ${culte}
  <section><h2>Dernières annonces</h2>${posts.length ? posts.map(p => postCard(p)).join('') : '<div class="empty">Aucune annonce pour le moment.</div>'}
  ${posts.length ? '<div class="btns2"><a class="btn sm ghost" href="#/annonces">Toutes les annonces</a></div>' : ''}</section>
  ${gens.length ? `<section><h2>Nos assemblées</h2><div class="grid">${gens.map(groupCard).join('')}</div><div class="btns2"><a class="btn sm ghost" href="#/groupes">Voir tout${DB.cities.length ? ' · par ville' : ''}</a></div></section>` : ''}
  ${s.about ? `<section><h2>Qui sommes-nous</h2><div class="card"><p>${nl(s.about)}</p></div></section>` : ''}
  ${s.leader_name ? `<section><h2>Le mot du visionnaire</h2><div class="card lead"><div class="av">${esc((s.leader_initials || 'AP').toUpperCase())}</div><div><h3>${esc(s.leader_name)}</h3><p>${esc(s.leader_title || '')}</p>${s.leader_message ? `<p style="margin-top:6px">${nl(s.leader_message)}</p>` : ''}</div></div></section>` : ''}
  ${(mtn || air) ? `<section style="padding-top:20px"><div class="don"><h2>Soutenir l’œuvre</h2>${s.dons_text ? `<p style="font-size:13.5px;opacity:.9">${nl(s.dons_text)}</p>` : ''}<div class="mm">${mtn ? `<div>MTN Mobile Money<b>${esc(mtn)}</b></div>` : ''}${air ? `<div>Airtel Money<b>${esc(air)}</b></div>` : ''}</div></div></section>` : ''}
  ${footerHtml()}`;
}
function footerHtml() {
  const s = site();
  const lines = [s.address, s.phone ? 'WhatsApp : ' + s.phone : '', s.email].filter(Boolean);
  return `<footer><b>${esc(s.name)}</b><br>${lines.map(esc).join('<br>')}<br>© ${esc(s.short || 'AMSN')}</footer>`;
}
let annFilter = { mine: true, type: '' };
function vAnnonces() {
  let list = DB.posts.filter(p => annFilter.mine ? relevant(p) : true).filter(p => !annFilter.type ? p.type !== 'predication' : p.type === annFilter.type).sort(sortPosts);
  return `<div class="pg"><h1>Annonces</h1><div class="lead2">${annFilter.mine ? 'Selon vos abonnements (' + (P.mode === 'all' ? 'tout recevoir' : 'sélection') + ').' : 'Toutes les annonces de la communauté.'}</div>
  <div class="chips"><button class="chip ${annFilter.mine ? 'on' : ''}" data-a="ann-mine">Pour moi</button><button class="chip ${!annFilter.mine ? 'on' : ''}" data-a="ann-all">Toutes</button>
  <button class="chip ${!annFilter.type ? 'on' : ''}" data-a="ann-t" data-v="">Tout</button><button class="chip ${annFilter.type === 'annonce' ? 'on' : ''}" data-a="ann-t" data-v="annonce">Annonces</button><button class="chip ${annFilter.type === 'evenement' ? 'on' : ''}" data-a="ann-t" data-v="evenement">Événements</button></div>
  ${list.length ? list.map(p => postCard(p)).join('') : '<div class="empty">Rien à afficher pour le moment.</div>'}</div>`;
}
let grpFilter = { city: '', q: '' };
function vGroupes() {
  const q = grpFilter.q.trim().toLowerCase();
  const ok = g => (!grpFilter.city || g.city_id === grpFilter.city) && (!q || (g.name + ' ' + (g.responsable || '')).toLowerCase().includes(q));
  const ass = DB.groups.filter(g => g.kind === 'assemblee' && ok(g)).sort((a, b) => b.is_general - a.is_general);
  const cityOpts = '<option value="">Toutes les villes</option>' + DB.cities.map(c => `<option value="${c.id}" ${c.id === grpFilter.city ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  return `<div class="pg"><h1>Assemblées</h1><div class="lead2">Trouvez la communauté la plus proche de vous.</div>
  ${DB.cities.length ? `<label for="fcity">Ville</label><select id="fcity">${cityOpts}</select>` : ''}
  <label for="fq">Rechercher</label><input id="fq" type="search" placeholder="Nom ou responsable" value="${esc(grpFilter.q)}">
  <div style="height:12px"></div>
  ${ass.length ? `<h2>Assemblées</h2>${ass.map(groupCard).join('')}` : ''}
  ${!ass.length ? '<div class="empty">Aucun résultat pour cette recherche.</div>' : ''}</div>`;
}
function vGroupe(id) {
  const g = G[id]; if (!g) return '<div class="pg"><div class="empty">Groupe introuvable.</div></div>';
  const ids = [g.id];
  const posts = DB.posts.filter(p => p.type !== 'predication' && p.group_id && ids.includes(p.group_id)).sort(sortPosts);
  const city = g.city_id && C[g.city_id] ? C[g.city_id].name : '';
  const following = P.mode === 'all' || P.groups.includes(g.id) || g.is_general;
  const kv = [['Ville', city], ['Responsable', g.responsable], ['Contact', phoneLinks(g.phone), 1], ['Adresse', g.address], ['Réunions', g.schedule], ['Membres', g.members_count]].filter(r => r[1] !== '' && r[1] != null);
  return `<div class="pg"><div class="card"><span class="tag ${g.kind === 'cellule' ? 'g' : ''}">${g.kind === 'cellule' ? 'Cellule' : 'Assemblée'}${g.is_general ? ' générale' : ''}</span>
  <h3 style="font-size:22px">${esc(g.name)}</h3>${g.description ? `<p>${nl(g.description)}</p>` : ''}
  ${kv.length ? `<div class="kv">${kv.map(r => `<b>${r[0]}</b><span>${r[2] ? r[1] : esc(r[1])}</span>`).join('')}</div>` : ''}
  ${progressHtml(g)}${g.progress_note ? `<p style="margin-top:8px">${nl(g.progress_note)}</p>` : ''}
  <div class="btns2">${g.is_general ? '<span class="hint">🔔 Les annonces de l’assemblée générale vous parviennent toujours.</span>' : `<button class="btn sm ${P.groups.includes(g.id) ? 'warn' : 'p'}" data-a="follow" data-v="${g.id}">${P.groups.includes(g.id) ? 'Ne plus suivre' : '🔔 Suivre ce groupe'}</button>`}</div>
  ${!g.is_general && P.mode === 'all' ? '<div class="hint">Vous recevez déjà tout. Choisissez « Sélection » dans Notifications pour ne suivre que certains groupes.</div>' : ''}</div>
  <h2 style="margin-top:10px">Annonces</h2>${posts.length ? posts.slice(0, 20).map(p => postCard(p)).join('') : '<div class="empty">Pas encore d’annonce.</div>'}</div>`;
}
function vCultes() {
  const s = site(), now = Date.now() - 3 * 3600e3;
  const ev = DB.posts.filter(p => p.type === 'evenement' && p.event_date);
  const up = ev.filter(p => new Date(p.event_date).getTime() >= now).sort((a, b) => new Date(a.event_date) - new Date(b.event_date));
  const past = ev.filter(p => new Date(p.event_date).getTime() < now).sort((a, b) => new Date(b.event_date) - new Date(a.event_date)).slice(0, 5);
  return `<div class="pg"><h1>Cultes et événements</h1>
  ${s.cultes ? `<div class="card"><span class="tag">Horaires des cultes</span><p style="color:var(--ink);font-size:15px">${nl(s.cultes)}</p></div>` : ''}
  <h2>À venir</h2>${up.length ? up.map(p => postCard(p)).join('') : '<div class="empty">Aucun événement programmé.</div>'}
  ${past.length ? `<h2 style="margin-top:14px">Passés</h2>${past.map(p => postCard(p)).join('')}` : ''}</div>`;
}
function vDons() {
  const s = site();
  const box = (n, v) => v ? `<div class="card"><span class="tag">${n}</span><h3 style="font-size:24px;letter-spacing:1px">${esc(v)}</h3>${n === 'MTN Mobile Money' && s.mtn_name ? `<p>Nom : ${esc(s.mtn_name)}</p>` : ''}${n === 'Airtel Money' && s.airtel_name ? `<p>Nom : ${esc(s.airtel_name)}</p>` : ''}<div class="btns2"><button class="btn sm p" data-a="copy" data-v="${esc(v)}">Copier le numéro</button></div></div>` : '';
  const any = s.mtn_number || s.airtel_number;
  return `<div class="pg"><h1>Soutenir l’œuvre</h1>${s.dons_text ? `<div class="lead2">${nl(s.dons_text)}</div>` : '<div class="lead2">Vos dons permettent d’avancer la mission.</div>'}
  ${any ? box('MTN Mobile Money', s.mtn_number) + box('Airtel Money', s.airtel_number) : '<div class="empty">Les moyens de don seront bientôt disponibles.</div>'}</div>`;
}
function vContact() {
  const s = site();
  const rows = [['Visionnaire', s.leader_name], ['WhatsApp / Téléphone', s.phone ? phoneLinks(s.phone) : '', 1], ['E-mail', s.email ? `<a class="lnk" href="mailto:${esc(s.email)}">${esc(s.email)}</a>` : '', 1], ['Adresse', s.address], ['Facebook', safeUrl(s.facebook) ? `<a class="lnk" href="${esc(s.facebook)}" target="_blank" rel="noopener">Notre page</a>` : '', 1], ['YouTube', safeUrl(s.youtube) ? `<a class="lnk" href="${esc(s.youtube)}" target="_blank" rel="noopener">Notre chaîne</a>` : '', 1]].filter(r => r[1]);
  return `<div class="pg"><h1>Contact</h1><div class="card"><div class="kv">${rows.map(r => `<b>${r[0]}</b><span>${r[2] ? r[1] : esc(r[1])}</span>`).join('')}</div></div>
  ${DB.cities.length ? `<h2 style="margin-top:12px">Villes où nous sommes présents</h2><div class="card"><p style="color:var(--ink)">${DB.cities.map(c => `<a class="lnk" href="#/groupes" data-a="city" data-v="${c.id}">${esc(c.name)}</a>`).join(' · ')}</p></div>` : ''}</div>`;
}
function vNotifs() {
  const list = DB.posts.filter(p => p.type !== 'predication' && relevant(p)).sort(sortPosts).slice(0, 15);
  const ass = DB.groups.filter(g => g.kind === 'assemblee' && !g.is_general);
  const chk = (a, id, label, on) => `<label class="fol"><input type="checkbox" data-a="pref-${a}" data-v="${id}" ${on ? 'checked' : ''}><span>${esc(label)}</span></label>`;
  return `<div class="pg"><h1>Notifications</h1>
  <div class="card"><h3>Que voulez-vous recevoir ?</h3>
  <div class="chips" style="margin-bottom:0"><button class="chip ${P.mode === 'all' ? 'on' : ''}" data-a="mode" data-v="all">Tout recevoir</button><button class="chip ${P.mode === 'custom' ? 'on' : ''}" data-a="mode" data-v="custom">Ma sélection</button></div>
  <p class="hint">👉 Les annonces de l’assemblée générale et celles « pour tous » vous parviennent <b>toujours</b>, quel que soit votre choix.</p>
  ${P.mode === 'custom' ? `<h3 style="margin-top:12px">Villes</h3>${DB.cities.length ? DB.cities.map(c => chk('city', c.id, c.name, P.cities.includes(c.id))).join('') : '<p>Aucune ville pour le moment.</p>'}
  <h3 style="margin-top:12px">Assemblées</h3>${ass.length ? ass.map(g => chk('grp', g.id, g.name, P.groups.includes(g.id))).join('') : '<p>Aucune autre assemblée.</p>'}` : ''}</div>
  <div class="card"><h3>Alertes sur ce téléphone</h3><p>${P.alerts ? (P.push ? '✅ Activées : vous recevez les nouvelles annonces même quand le site est fermé.' : '✅ Activées : alertes quand le site est ouvert ou en arrière-plan.') : 'Activez les alertes pour être prévenu des nouvelles annonces, même site fermé.'}</p>
  ${isIOS() && !isStandalone() ? '<p class="hint">🍎 <b>iPhone</b> : appuyez sur <b>Partager</b> puis <b>« Sur l’écran d’accueil »</b>, ouvrez le site depuis cette icône, puis activez les alertes.</p>' : ''}
  <div class="btns2">${P.alerts ? '<button class="btn sm warn" data-a="alerts-off">Désactiver</button>' : '<button class="btn sm p" data-a="alerts-on">🔔 Activer les alertes</button>'}</div></div>
  <h2 style="margin-top:6px">Pour vous</h2>${list.length ? list.map(p => postCard(p)).join('') : '<div class="empty">Aucune annonce.</div>'}</div>`;
}

/* ---------- connexion & espace ---------- */
function vConnexion() {
  if (S) { location.hash = '#/espace'; return ''; }
  return `<div class="pg"><h1>Espace responsables</h1><div class="lead2">Réservé aux responsables d’assemblée et au dirigeant. Votre identifiant et votre code vous ont été remis par le dirigeant.</div>
  <form id="loginForm" class="card" autocomplete="off"><label for="lc">Identifiant</label><input id="lc" autocapitalize="characters" placeholder="Ex : ASM-1234" required>
  <label for="lp">Code secret</label><input id="lp" type="password" inputmode="text" required><button class="btn p full" type="submit">Se connecter</button>
  <p class="hint">Code oublié ? Demandez un nouveau code au dirigeant.</p></form></div>`;
}
async function doLogin(e) {
  e.preventDefault();
  const btn = e.target.querySelector('button'); btn.disabled = true;
  try {
    const r = await rpc('app_login', { p_code: $('#lc').value.replace(/\s+/g, '').toUpperCase(), p_pin: $('#lp').value.trim() });
    if (r && r.error) { toast(r.error, true); return; }
    S = { token: r.token, account: r.account }; lsSet('amsn_session', S); touch();
    toast('Bienvenue ' + r.account.display_name); loadAvatars(); location.hash = '#/espace';
  } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
}
/* ---------- photos de profil ---------- */
let AV = {};                                   // id du compte -> version de la photo
const SBU = String(CFG.api || '').split('/functions/')[0];
function avatar(a, size) {
  const ini = String(a.display_name || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  const st = `width:${size}px;height:${size}px;font-size:${Math.round(size / 3)}px`;
  return `<span class="av2" style="${st}">${esc(ini)}${AV[a.id] ? `<img src="${SBU}/storage/v1/object/public/avatars/${esc(a.id)}.jpg?v=${AV[a.id]}" alt="" onerror="this.remove()">` : ''}</span>`;
}
async function loadAvatars() {
  if (!S) return;
  try { const r = await api('avatar_list', { p_token: S.token }); AV = (r && r.photos) || {}; route(true); } catch (e) { /* sans photos */ }
}
async function resizeImg(file) {
  const url = URL.createObjectURL(file), img = new Image();
  try { await new Promise((ok, ko) => { img.onload = ok; img.onerror = () => ko(new Error('Image illisible')); img.src = url; }); }
  finally { URL.revokeObjectURL(url); }
  const n = 256, m = Math.min(img.width, img.height), c = document.createElement('canvas');
  c.width = c.height = n;
  c.getContext('2d').drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, n, n);
  return c.toDataURL('image/jpeg', 0.82);
}
function pickPhoto(id) {
  const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
  i.onchange = () => { if (i.files && i.files[0]) act(async () => {
    toast('Envoi de la photo…');
    const r = await api('avatar_set', { p_token: S.token, account_id: id, image: await resizeImg(i.files[0]) });
    AV[id] = r.v; toast('Photo enregistrée'); route(true);
  }); };
  i.click();
}
function removePhoto(id) {
  if (!confirm('Retirer cette photo ?')) return;
  act(async () => { await api('avatar_set', { p_token: S.token, account_id: id, remove: true }); delete AV[id]; toast('Photo retirée'); route(true); });
}
async function ensureCity(txt) {
  const norm = x => String(x || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  txt = String(txt || '').trim(); if (!txt) return '';
  let c = DB.cities.find(x => norm(x.name) === norm(txt));
  if (!c) { await call('admin_save_city', { p_id: null, p_name: txt }); await loadAll(); c = DB.cities.find(x => norm(x.name) === norm(txt)); }
  return c ? c.id : '';
}
async function call(fn, args) {
  try { return await rpc(fn, Object.assign({ p_token: S && S.token }, args)); }
  catch (e) {
    if (/session|expir|suspendu|non autoris|invalide/i.test(e.message)) { S = null; lsDel('amsn_session'); lsDel('amsn_last'); toast('Session fermée : ce compte s’est connecté sur un autre téléphone ou a été suspendu.', true); location.hash = '#/connexion'; }
    throw e;
  }
}
const isAdmin = () => S && S.account.role === 'admin';
function manageIds() {
  if (!S) return [];
  const a = S.account;
  if (a.role === 'admin') return DB.groups.map(g => g.id);
  if (a.role === 'assemblee') return [a.group_id].concat(DB.groups.filter(g => g.parent_id === a.group_id).map(g => g.id));
  return [a.group_id];
}
const roleLabel = r => ({ admin: 'Visionnaire', assemblee: 'Responsable d’assemblée', cellule: 'Responsable de cellule' }[r] || r);
let tabState = {};
function tabsFor() {
  const t = [['publier', 'Publier'], ['publications', 'Mes publications']];
  if (isAdmin()) t.unshift(['accueil', 'Accueil']);
  if (isAdmin()) t.push(['comptes', 'Comptes'], ['groupes', 'Groupes'], ['villes', 'Villes'], ['site', 'Site']);
  else t.push(['groupe', 'Mon groupe']);
  t.push(['profil', 'Mon profil']);
  return t;
}
function field(label, name, val, o) {
  o = o || {};
  const id = 'f_' + name;
  if (o.type === 'textarea') return `<label for="${id}">${label}</label><textarea id="${id}" name="${name}" ${o.ph ? `placeholder="${esc(o.ph)}"` : ''}>${esc(val || '')}</textarea>`;
  if (o.type === 'select') return `<label for="${id}">${label}</label><select id="${id}" name="${name}">${o.opts.map(x => `<option value="${esc(x[0])}" ${String(x[0]) === String(val == null ? '' : val) ? 'selected' : ''}>${esc(x[1])}</option>`).join('')}</select>`;
  if (o.type === 'checkbox') return `<label class="chk"><input type="checkbox" id="${id}" name="${name}" ${val ? 'checked' : ''}> ${label}</label>`;
  return `<label for="${id}">${label}</label><input id="${id}" name="${name}" type="${o.type || 'text'}" value="${esc(val == null ? '' : val)}" ${o.ph ? `placeholder="${esc(o.ph)}"` : ''} ${o.req ? 'required' : ''} ${o.inputmode ? `inputmode="${o.inputmode}"` : ''}>`;
}
function formData(form) {
  const o = {};
  form.querySelectorAll('input,select,textarea').forEach(el => {
    if (!el.name) return;
    o[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return o;
}
function destOptions() {
  const out = [];
  if (isAdmin()) out.push(['all', '📢 Toute la communauté']);
  manageIds().forEach(id => { if (G[id]) out.push([id, '⛪ ' + G[id].name]); });
  return out;
}
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function vPublier(editId) {
  const e = editId ? DB.posts.find(p => p.id === editId) : null;
  const dest = destOptions();
  return `<form id="postForm" class="card" data-id="${esc(editId || '')}"><h3>${e ? 'Modifier la publication' : 'Nouvelle publication'}</h3>
  ${field('Type', 'type', e ? e.type : 'annonce', { type: 'select', opts: [['annonce', 'Annonce'], ['evenement', 'Événement (culte, réunion…)']] })}
  ${field('Pour qui ?', 'dest', e ? (e.scope === 'all' ? 'all' : e.group_id) : dest[0][0], { type: 'select', opts: dest })}
  ${field('Titre', 'title', e && e.title, { req: 1 })}
  ${field('Message', 'body', e && e.body, { type: 'textarea' })}
  ${field('Date et heure (pour un événement)', 'event_date', e && toLocalInput(e.event_date), { type: 'datetime-local' })}
  ${field('Lieu', 'place', e && e.place)}
  ${field('Lien (YouTube, Facebook, audio…)', 'url', e && e.url, { ph: 'https://' })}
  ${field('📌 Épingler en haut', 'pinned', e && e.pinned, { type: 'checkbox' })}
  ${field('🔔 Rappeler tous les 2 jours', 'remind', e && DB.rem.includes(e.id), { type: 'checkbox' })}
  ${field('Fin des rappels (si pas de date d’événement)', 'remind_until', '', { type: 'date' })}
  <p class="hint">Un rappel part tous les 2 jours. Pour un événement avec une date, ils s’arrêtent le jour J ; sinon à la date de fin que vous choisissez (30 jours par défaut, 60 au maximum).</p>
  <button class="btn p full" type="submit">${e ? 'Enregistrer les changements' : 'Publier'}</button>
  ${e ? '<button class="btn ghost full" type="button" data-a="cancel-edit">Annuler</button>' : ''}</form>`;
}
async function submitPost(e) {
  e.preventDefault();
  const f = e.target, d = formData(f), id = f.dataset.id || null;
  const payload = { type: d.type, scope: d.dest === 'all' ? 'all' : 'group', group_id: d.dest === 'all' ? null : d.dest, title: d.title, body: d.body, url: d.url, place: d.place, pinned: d.pinned, remind: !!d.remind, remind_until: d.remind_until || null, event_date: d.event_date ? new Date(d.event_date).toISOString() : null };
  if (payload.remind && !payload.event_date && !payload.remind_until && !(id && DB.rem.includes(id))) {
    if (!confirm('Vous n’avez pas fixé de date de fin pour les rappels.\n\nSans date, ils s’arrêteront automatiquement dans 30 jours.\n\nOK : continuer avec ces 30 jours.\nAnnuler : revenir pour choisir une date de fin.')) { const el = $('#f_remind_until'); if (el) el.focus(); return; }
  }
  const btn = f.querySelector('[type=submit]'); btn.disabled = true;
  try {
    await call('post_save', { p_id: id, p: payload });
    await reloadPosts(); renderTop();
    toast(id ? 'Publication modifiée' : 'Publié !');
    tabState.edit = null; location.hash = id ? '#/espace/publications' : '#/espace/publications';
    route(true);
  } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
}
function vPublications() {
  const ids = manageIds();
  const l = DB.posts.filter(p => p.scope === 'all' ? isAdmin() : ids.includes(p.group_id)).sort(sortPosts);
  return l.length ? l.map(p => postCard(p, { extra: `<div class="btns2"><button class="btn sm ghost" data-a="edit-post" data-v="${p.id}">✏️ Modifier</button><button class="btn sm warn" data-a="del-post" data-v="${p.id}">Supprimer</button></div>` })).join('') : '<div class="empty">Vous n’avez encore rien publié.</div>';
}
function groupForm(g, admin) {
  g = g || {};
  const curCity = g.city_id && C[g.city_id] ? C[g.city_id].name : '';
  return `<form id="groupForm" class="card" data-id="${esc(g.id || '')}"><h3>${g.id ? 'Modifier : ' + esc(g.name) : 'Nouvelle assemblée'}</h3>
  ${field('Nom', 'name', g.name, { req: 1 })}
  ${admin ? field('Ville (à saisir)', 'city_name', curCity, { ph: 'Ex : Brazzaville' }).replace('<input ', '<input list="cityList" autocomplete="off" ') + `<datalist id="cityList">${DB.cities.map(c => `<option value="${esc(c.name)}">`).join('')}</datalist>` : ''}
  ${admin ? field('Assemblée générale (siège)', 'is_general', g.is_general, { type: 'checkbox' }) : ''}
  ${field('Responsable', 'responsable', g.responsable)}
  ${field('Téléphone / WhatsApp', 'phone', g.phone, { inputmode: 'tel' })}
  ${field('Adresse / lieu de réunion', 'address', g.address)}
  ${field('Jours et heures de réunion', 'schedule', g.schedule, { ph: 'Ex : Dimanche 09h00' })}
  ${field('Description', 'description', g.description, { type: 'textarea' })}
  ${field('Nombre de membres', 'members_count', g.members_count, { type: 'number', inputmode: 'numeric' })}
  ${field('Progrès : titre', 'progress_title', g.progress_title, { ph: 'Ex : Construction de la salle' })}
  ${field('Progrès : pourcentage (0 à 100)', 'progress_pct', g.progress_pct || 0, { type: 'number', inputmode: 'numeric' })}
  ${field('Progrès : détails', 'progress_note', g.progress_note, { type: 'textarea' })}
  <button class="btn p full" type="submit">Enregistrer</button>
  ${g.id && admin ? '<button class="btn ghost full" type="button" data-a="cancel-edit">Annuler</button>' : ''}</form>`;
}
async function submitGroup(e) {
  e.preventDefault();
  const f = e.target, d = formData(f), id = f.dataset.id || null;
  d.kind = 'assemblee'; d.parent_id = '';
  const norm = x => String(x || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const cityTxt = String(d.city_name || '').trim(); delete d.city_name;
  const btn = f.querySelector('[type=submit]'); btn.disabled = true;
  try {
    if (f.querySelector('#f_city_name')) {
      if (!cityTxt) d.city_id = '';
      else {
        let c = DB.cities.find(x => norm(x.name) === norm(cityTxt));
        if (!c) { await call('admin_save_city', { p_id: null, p_name: cityTxt }); await loadAll(); c = DB.cities.find(x => norm(x.name) === norm(cityTxt)); }
        d.city_id = c ? c.id : '';
      }
    }
    await call('group_save', { p_id: id, p: d });
    await loadAll(); renderTop(); toast('Enregistré'); tabState.edit = null; route(true);
  } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
}
function vGroupesAdmin() {
  const edit = tabState.edit && tabState.edit.kind === 'group' ? (tabState.edit.id ? G[tabState.edit.id] : {}) : null;
  if (edit) return groupForm(edit, true);
  const list = DB.groups.slice().sort((a, b) => (b.is_general - a.is_general) || (a.kind === b.kind ? 0 : a.kind === 'assemblee' ? -1 : 1));
  return `<div class="btns2" style="margin:0 0 12px"><button class="btn p sm" data-a="new-group">＋ Ajouter une assemblée</button></div>` +
    list.map(g => `<div class="card"><span class="tag ${g.kind === 'cellule' ? 'g' : ''}">${g.kind === 'cellule' ? 'Cellule' : 'Assemblée'}${g.is_general ? ' générale' : ''}</span><h3>${esc(g.name)}</h3><p>${esc((g.city_id && C[g.city_id] ? C[g.city_id].name : 'Sans ville') + (g.parent_id && G[g.parent_id] ? ' · ' + G[g.parent_id].name : ''))}</p>
    <div class="btns2"><button class="btn sm ghost" data-a="edit-group" data-v="${g.id}">✏️ Modifier</button>${g.is_general ? '' : `<button class="btn sm warn" data-a="del-group" data-v="${g.id}">Supprimer</button>`}</div></div>`).join('');
}
function vVilles() {
  return `<form id="cityForm" class="card"><h3>Ajouter une ville</h3>${field('Nom de la ville', 'name', '', { req: 1 })}<button class="btn p full" type="submit">Ajouter</button></form>
  ${DB.cities.length ? DB.cities.map(c => `<div class="card"><h3>${esc(c.name)}</h3><p>${DB.groups.filter(g => g.city_id === c.id).length} assemblée(s)</p><div class="btns2"><button class="btn sm ghost" data-a="ren-city" data-v="${c.id}">✏️ Renommer</button><button class="btn sm warn" data-a="del-city" data-v="${c.id}">Supprimer</button></div></div>`).join('') : '<div class="empty">Aucune ville pour le moment.</div>'}`;
}
let ACC = null, newSecret = null;
async function loadAccounts() { try { ACC = await call('admin_list_accounts', {}); } catch (e) { ACC = []; toast(e.message, true); } route(true); }
function waShare(acc) {
  const s = site();
  const txt = `Bonjour ${acc.name},\nVotre espace ${s.short || 'AMSN'} est prêt.\nIdentifiant : ${acc.code}\nCode secret : ${acc.pin}\n\nConnectez-vous sur le site, rubrique « Espace responsables ». Pensez à changer votre code dans « Mon profil ».`;
  const n = waNumber(acc.phone);
  return 'https://wa.me/' + n + '?text=' + encodeURIComponent(txt);
}
function vComptes() {
  if (!ACC) { loadAccounts(); return '<div class="sk"></div><div class="sk"></div>'; }
  const roleOpts = [['assemblee', 'Responsable d’assemblée'], ['admin', 'Visionnaire (accès complet)']];
  const role = tabState.newRole || 'assemblee';
  const gopts = DB.groups.filter(g => g.kind === 'assemblee').map(g => [g.id, g.name + (g.city_id && C[g.city_id] ? ' · ' + C[g.city_id].name : '')]);
  return `${newSecret ? `<div class="secret"><p><b>Compte créé pour ${esc(newSecret.name)}</b></p><p>Identifiant : <b>${esc(newSecret.code)}</b></p><p>Code secret : <b>${esc(newSecret.pin)}</b></p><p class="hint">⚠️ Ce code ne s’affichera plus. Notez-le ou envoyez-le maintenant.</p><div class="btns2"><a class="btn sm p" href="${esc(waShare(newSecret))}" target="_blank" rel="noopener">Envoyer par WhatsApp</a><button class="btn sm ghost" data-a="copy" data-v="${esc('Identifiant : ' + newSecret.code + ' / Code : ' + newSecret.pin)}">Copier</button><button class="btn sm ghost" data-a="hide-secret">Fermer</button></div></div>` : ''}
  <form id="accForm" class="card"><h3>Créer un compte responsable</h3>
  <label for="f_role">Rôle</label><select id="f_role" name="role" data-a="newrole">${roleOpts.map(o => `<option value="${o[0]}" ${o[0] === role ? 'selected' : ''}>${o[1]}</option>`).join('')}</select>
  ${role !== 'admin' ? field('Assemblée (à saisir)', 'group_name', '', { req: 1, ph: 'Ex : Assemblée de Poto-Poto' }).replace('<input ', '<input list="grpList" autocomplete="off" ') + `<datalist id="grpList">${gopts.map(o => `<option value="${esc(DB.groups.find(g => g.id === o[0]).name)}">`).join('')}</datalist>` + field('Ville (seulement si l’assemblée est nouvelle)', 'city_name', '', { ph: 'Ex : Brazzaville' }).replace('<input ', '<input list="cityList" autocomplete="off" ') + `<datalist id="cityList">${DB.cities.map(c => `<option value="${esc(c.name)}">`).join('')}</datalist>` : ''}
  ${field('Nom du responsable', 'name', '', { req: 1 })}${field('Téléphone / WhatsApp', 'phone', '', { inputmode: 'tel' })}
  <button class="btn p full" type="submit">Créer le compte</button></form>
  <h2 style="margin-top:14px">Comptes (${ACC.length})</h2>
  ${ACC.map(a => `<div class="card"><span class="tag">${esc(roleLabel(a.role))}</span> <span class="st ${a.status === 'active' ? 'ok' : 'no'}">${a.status === 'active' ? 'Actif' : 'Suspendu'}</span>
  <div class="avrow" style="margin:6px 0">${avatar(a, 52)}<div><h3 style="margin:0">${esc(a.display_name)}</h3><p style="margin:0">${esc(a.code)}${a.group_name ? ' · ' + esc(a.group_name) : ''}${a.phone ? ' · ' + esc(a.phone) : ''}</p></div></div>
  ${S.account.id === a.id ? '<p class="hint">C’est vous.</p>' : `<div class="btns2"><button class="btn sm ghost" data-a="${a.status === 'active' ? 'suspend' : 'activate'}" data-v="${a.id}">${a.status === 'active' ? '⏸ Suspendre' : '▶ Réactiver'}</button><button class="btn sm ghost" data-a="reset-pin" data-v="${a.id}">🔑 Nouveau code</button><button class="btn sm ghost" data-a="photo-pick" data-v="${a.id}">📷 Photo</button>${AV[a.id] ? `<button class="btn sm ghost" data-a="photo-del" data-v="${a.id}">Retirer la photo</button>` : ''}<button class="btn sm warn" data-a="del-acc" data-v="${a.id}">Supprimer</button></div>`}</div>`).join('')}`;
}
const SITE_FIELDS = [
  ['name', 'Nom de la communauté'], ['short', 'Sigle'], ['motto', 'Devise'],
  ['leader_name', 'Nom du visionnaire'], ['leader_title', 'Titre du visionnaire'], ['leader_initials', 'Initiales affichées (ex : AP)'], ['leader_message', 'Mot du visionnaire', 'textarea'],
  ['about', 'Qui sommes-nous (présentation, vision)', 'textarea'], ['cultes', 'Horaires des cultes (une ligne par culte)', 'textarea'],
  ['address', 'Adresse du siège'], ['phone', 'WhatsApp / téléphone', 'tel'], ['email', 'E-mail'], ['facebook', 'Page Facebook (lien)'], ['youtube', 'Chaîne YouTube (lien)'],
  ['dons_text', 'Message pour les dons', 'textarea'], ['mtn_number', 'MTN Mobile Money : numéro', 'tel'], ['mtn_name', 'MTN Mobile Money : nom du titulaire'], ['airtel_number', 'Airtel Money : numéro', 'tel'], ['airtel_name', 'Airtel Money : nom du titulaire']
];
function vSite() {
  const s = site();
  return `<form id="siteForm" class="card"><h3>Informations du site</h3><p class="hint">Les champs vides ne s’affichent pas aux visiteurs.</p>
  ${SITE_FIELDS.map(f => field(f[1], f[0], s[f[0]] || '', { type: f[2] === 'textarea' ? 'textarea' : 'text', inputmode: f[2] === 'tel' ? 'tel' : undefined })).join('')}
  <button class="btn p full" type="submit">Enregistrer</button></form>`;
}
let STATS = null;
async function loadStats() {
  try { STATS = await api('stats', { p_token: S.token }); }
  catch (e) { STATS = { err: e.message }; if (/session|expir|refus/i.test(e.message)) { S = null; lsDel('amsn_session'); location.hash = '#/connexion'; return; } }
  route(true);
}
function vAccueilAdmin() {
  if (!STATS) { loadStats(); return '<div class="sk"></div><div class="sk"></div>'; }
  if (STATS.err) return `<div class="empty">${esc(STATS.err)}<br><br><button class="btn p sm" data-a="stats-refresh">Réessayer</button></div>`;
  const w = STATS.week, p = STATS.prev, a = STATS.abonnes, max = Math.max(1, ...STATS.days.map(d => d.visites));
  const evo = (n, o) => o ? (n >= o ? '▲ ' : '▼ ') + Math.abs(Math.round((n - o) * 100 / o)) + ' % vs semaine dernière' : 'semaine dernière : ' + o;
  return `<div class="stats">
  <div class="stat"><b>${w.visiteurs}</b><span>Visiteurs cette semaine</span></div>
  <div class="stat"><b>${w.visites}</b><span>Visites cette semaine<br>${esc(evo(w.visites, p.visites))}</span></div>
  <div class="stat"><b>${p.visiteurs}</b><span>Visiteurs la semaine dernière</span></div>
  <div class="stat"><b>${a.total}</b><span>Abonnés aux alertes<br>+${a.nouveaux7j} sur 7 jours</span></div></div>
  <div class="card"><h3>Visites des 7 derniers jours</h3><div class="spark">${STATS.days.map(d => `<div><i style="height:${Math.round(d.visites * 60 / max)}px"></i>${d.visites}<br>${esc(new Date(d.day + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short' }))}</div>`).join('')}</div></div>
  <div class="card"><h3>Abonnés aux alertes</h3><p>${a.tout} reçoivent tout · ${a.selection} ont choisi une sélection</p>
  <p class="hint">Un visiteur = un appareil, compté une fois par jour. Les abonnés sont les téléphones qui ont activé les alertes.</p>
  <div class="btns2"><button class="btn sm ghost" data-a="stats-refresh">↻ Actualiser</button></div></div>`;
}
function vProfil() {
  const a = S.account;
  return `<div class="card"><div class="avrow">${avatar(a, 84)}<div class="btns2"><button class="btn sm p" data-a="photo-pick" data-v="${a.id}">📷 ${AV[a.id] ? 'Changer ma photo' : 'Ajouter ma photo'}</button>${AV[a.id] ? `<button class="btn sm ghost" data-a="photo-del" data-v="${a.id}">Retirer</button>` : ''}</div></div><span class="tag">${esc(roleLabel(a.role))}</span><h3 style="margin-top:6px">${esc(a.display_name)}</h3><p>Identifiant : <b>${esc(a.code)}</b>${a.group_id && G[a.group_id] ? ' · ' + esc(G[a.group_id].name) : ''}</p></div>
  <form id="profForm" class="card"><h3>Mes informations</h3>${field('Nom', 'name', a.display_name, { req: 1 })}${field('Téléphone / WhatsApp', 'phone', a.phone || '', { inputmode: 'tel' })}<button class="btn p full" type="submit">Enregistrer</button></form>
  <form id="pinForm" class="card" autocomplete="off"><h3>Changer mon code secret</h3>${field('Ancien code', 'old', '', { type: 'password', req: 1 })}${field('Nouveau code (6 caractères minimum)', 'neu', '', { type: 'password', req: 1 })}<button class="btn p full" type="submit">Changer le code</button></form>
  <div class="btns2"><button class="btn warn full" data-a="logout">Se déconnecter</button></div>`;
}
function vEspace(tab) {
  if (!S) { location.hash = '#/connexion'; return ''; }
  const tabs = tabsFor(); tab = tab || (isAdmin() ? 'accueil' : 'publier');
  if (!tabs.some(t => t[0] === tab)) tab = 'publier';
  const a = S.account;
  let body = '';
  if (tab === 'accueil') body = vAccueilAdmin();
  else if (tab === 'publier') body = vPublier(tabState.edit && tabState.edit.kind === 'post' ? tabState.edit.id : null);
  else if (tab === 'publications') body = vPublications();
  else if (tab === 'groupe') body = a.group_id && G[a.group_id] ? groupForm(G[a.group_id], false) : '<div class="empty">Aucun groupe n’est rattaché à votre compte. Contactez le dirigeant.</div>';
  else if (tab === 'groupes') body = vGroupesAdmin();
  else if (tab === 'villes') body = vVilles();
  else if (tab === 'comptes') body = vComptes();
  else if (tab === 'site') body = vSite();
  else if (tab === 'profil') body = vProfil();
  return `<div class="pg"><div class="avrow">${avatar(a, 56)}<div><h1 style="margin:0">Mon espace</h1><div class="lead2" style="margin:0">${esc(roleLabel(a.role))} · ${esc(a.display_name)}</div></div></div>
  <div class="tabs">${tabs.map(t => `<a href="#/espace/${t[0]}" class="${t[0] === tab ? 'on' : ''}">${t[1]}</a>`).join('')}</div>${body}</div>`;
}

/* ---------- routeur ---------- */
function route(keepScroll) {
  if (!CFG.api) {
    $('#view').innerHTML = '<div class="pg"><div class="card"><h3>Site non configuré</h3><p>Renseignez l’adresse de la fonction dans le fichier <b>config.js</b>.</p></div></div>'; return;
  }
  if (!loaded) { $('#view').innerHTML = loadErr ? '<div class="pg"><div class="empty">Connexion impossible.<br><br><button class="btn p sm" data-a="retry">Réessayer</button></div></div>' : '<div class="pg"><div class="sk"></div><div class="sk"></div><div class="sk"></div></div>'; return; }
  const parts = (location.hash || '#/').replace(/^#\/?/, '').split('/');
  const r = parts[0] || '', arg = parts[1];
  let html = '';
  if (r === '') html = vHome();
  else if (r === 'annonces') html = vAnnonces();
  else if (r === 'groupes') html = vGroupes();
  else if (r === 'groupe') html = vGroupe(arg);
  else if (r === 'cultes') html = vCultes();
  else if (r === 'messages') { location.replace('#/'); return; }
  else if (r === 'dons') html = vDons();
  else if (r === 'contact') html = vContact();
  else if (r === 'notifications') html = vNotifs();
  else if (r === 'connexion') html = vConnexion();
  else if (r === 'espace') html = vEspace(arg);
  else html = vHome();
  if (r === 'annonces' || r === 'notifications') markSeenSoon();
  const y = window.scrollY;
  $('#view').innerHTML = html + (['', 'dons', 'contact'].includes(r) && r !== '' ? footerHtml() : '');
  renderNav();
  if (keepScroll === true) window.scrollTo(0, y); else window.scrollTo(0, 0);
}
let seenT;
function markSeenSoon() { clearTimeout(seenT); seenT = setTimeout(() => { if (unread().length) markSeen(); }, 1500); }

/* ---------- événements ---------- */
document.addEventListener('submit', e => {
  const id = e.target.id;
  if (id === 'loginForm') return doLogin(e);
  e.preventDefault();
  if (id === 'postForm') return submitPost(e);
  if (id === 'groupForm') return submitGroup(e);
  if (id === 'cityForm') return act(async () => { await call('admin_save_city', { p_id: null, p_name: formData(e.target).name }); await loadAll(); toast('Ville ajoutée'); route(true); });
  if (id === 'accForm') return act(async () => {
    const d = formData(e.target);
    let gid = null;
    if (d.role !== 'admin') {
      const norm = x => String(x || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), nm = String(d.group_name || '').trim();
      if (!nm) throw new Error('Saisissez le nom de l’assemblée');
      let g = DB.groups.find(x => x.kind === 'assemblee' && norm(x.name) === norm(nm));
      if (!g) {
        if (!confirm('L’assemblée « ' + nm + ' » n’existe pas encore.\nLa créer maintenant ?')) return;
        const city_id = await ensureCity(d.city_name);
        await call('group_save', { p_id: null, p: { name: nm, kind: 'assemblee', parent_id: '', city_id, is_general: false, responsable: d.name, phone: d.phone, address: '', schedule: '', description: '', members_count: '', progress_title: '', progress_pct: 0, progress_note: '' } });
        await loadAll(); g = DB.groups.find(x => x.kind === 'assemblee' && norm(x.name) === norm(nm));
        if (!g) throw new Error('Création de l’assemblée impossible');
      }
      gid = g.id;
    }
    const r = await call('admin_create_account', { p_role: d.role, p_group_id: gid, p_name: d.name, p_phone: d.phone });
    newSecret = { code: r.code, pin: r.pin, name: d.name, phone: d.phone };
    ACC = null; await loadAll(); route(true);
  });
  if (id === 'siteForm') return act(async () => {
    const d = formData(e.target); const val = Object.assign({}, DB.site, d);
    await call('settings_save', { p_key: 'site', p_value: val }); DB.site = val; renderTop(); toast('Site mis à jour');
  });
  if (id === 'profForm') return act(async () => {
    const d = formData(e.target);
    await call('app_update_profile', { p_name: d.name, p_phone: d.phone });
    S.account.display_name = d.name; S.account.phone = d.phone; lsSet('amsn_session', S); toast('Profil mis à jour'); route(true);
  });
  if (id === 'pinForm') return act(async () => {
    const d = formData(e.target);
    await call('app_change_pin', { p_old: d.old, p_new: d.neu }); e.target.reset(); toast('Code modifié');
  });
});
async function act(fn) { try { await fn(); } catch (err) { toast(err.message, true); } }
document.addEventListener('input', e => {
  if (e.target.id === 'fq') { grpFilter.q = e.target.value; const pos = e.target.selectionStart; route(true); const el = $('#fq'); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (x) {} } }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'fcity') { grpFilter.city = t.value; route(true); }
  else if (t.dataset.a === 'newrole') { tabState.newRole = t.value; route(true); }
  else if (t.dataset.a === 'pref-grp' || t.dataset.a === 'pref-city') {
    const key = t.dataset.a === 'pref-grp' ? 'groups' : 'cities', id = t.dataset.v;
    P[key] = t.checked ? P[key].concat([id]) : P[key].filter(x => x !== id); savePrefs();
  }
});
document.addEventListener('click', e => {
  const b = e.target.closest('[data-a]'); if (!b || b.tagName === 'SELECT' || b.tagName === 'INPUT') return;
  const a = b.dataset.a, v = b.dataset.v;
  if (a === 'ann-mine') { annFilter.mine = true; route(true); }
  else if (a === 'ann-all') { annFilter.mine = false; route(true); }
  else if (a === 'ann-t') { annFilter.type = v; route(true); }
  else if (a === 'city') { grpFilter.city = v; }
  else if (a === 'follow') { P.groups = P.groups.includes(v) ? P.groups.filter(x => x !== v) : P.groups.concat([v]); if (P.mode === 'all' && P.groups.length) { P.mode = 'custom'; toast('Mode « Ma sélection » activé'); } else toast(P.groups.includes(v) ? 'Vous suivez ce groupe' : 'Groupe retiré'); savePrefs(); route(true); }
  else if (a === 'mode') { P.mode = v; savePrefs(); route(true); }
  else if (a === 'alerts-on') enableAlerts();
  else if (a === 'alerts-off') disableAlerts();
  else if (a === 'copy') { (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(() => toast('Copié'), () => toast('Copie impossible', true)); }
  else if (a === 'retry') init();
  else if (a === 'photo-pick') pickPhoto(v);
  else if (a === 'photo-del') removePhoto(v);
  else if (a === 'logout') act(async () => { try { await rpc('app_logout', { p_token: S.token }); } catch (x) {} S = null; lsDel('amsn_session'); toast('Déconnecté'); location.hash = '#/'; });
  else if (a === 'cancel-edit') { tabState.edit = null; route(true); }
  else if (a === 'edit-post') { tabState.edit = { kind: 'post', id: v }; if (location.hash === '#/espace/publier') route(); else location.hash = '#/espace/publier'; }
  else if (a === 'del-post') { if (confirm('Supprimer cette publication ?')) act(async () => { await call('post_delete', { p_id: v }); await reloadPosts(); renderTop(); toast('Supprimée'); route(true); }); }
  else if (a === 'new-group') { tabState.edit = { kind: 'group', id: null }; route(); }
  else if (a === 'edit-group') { tabState.edit = { kind: 'group', id: v }; route(); }
  else if (a === 'del-group') { if (confirm('Supprimer ce groupe, ses publications et détacher ses comptes ?')) act(async () => { await call('admin_delete_group', { p_id: v }); await loadAll(); ACC = null; toast('Supprimé'); route(true); }); }
  else if (a === 'ren-city') { const c = C[v]; const n = prompt('Nouveau nom de la ville', c.name); if (n && n.trim()) act(async () => { await call('admin_save_city', { p_id: v, p_name: n }); await loadAll(); route(true); }); }
  else if (a === 'del-city') { if (confirm('Supprimer cette ville ? Les groupes resteront, sans ville.')) act(async () => { await call('admin_delete_city', { p_id: v }); await loadAll(); route(true); }); }
  else if (a === 'suspend' || a === 'activate') act(async () => { await call('admin_set_status', { p_id: v, p_status: a === 'suspend' ? 'suspended' : 'active' }); toast(a === 'suspend' ? 'Compte suspendu' : 'Compte réactivé'); ACC = null; route(true); });
  else if (a === 'reset-pin') { if (confirm('Générer un nouveau code pour ce compte ?')) act(async () => { const r = await call('admin_reset_pin', { p_id: v }); const acc = ACC.find(x => x.id === v); newSecret = { code: acc.code, pin: r.pin, name: acc.display_name, phone: acc.phone }; route(true); window.scrollTo(0, 0); }); }
  else if (a === 'del-acc') { if (confirm('Supprimer définitivement ce compte ?')) act(async () => { await call('admin_delete_account', { p_id: v }); toast('Compte supprimé'); ACC = null; route(true); }); }
  else if (a === 'stats-refresh') { STATS = null; route(true); }
  else if (a === 'hide-secret') { newSecret = null; route(true); }
});
window.addEventListener('hashchange', () => { toggleDrawer(false); const t = (location.hash.split('/')[2]) || ''; if (!/^#\/espace/.test(location.hash)) { tabState.edit = null; } route(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { idleCheck(); if (loaded) checkNew(false); } });

/* ---------- verrouillage : déconnexion après 5 min sans activité (tous les comptes) ---------- */
const IDLE_MS = 5 * 60 * 1000;
let lastTouch = 0;
function touch() { const n = Date.now(); if (S && n - lastTouch > 3000) { lastTouch = n; lsSet('amsn_last', n); } }
async function autoLogout() {
  const t = S && S.token;
  S = null; lsDel('amsn_session'); lsDel('amsn_last');
  try { if (t) await rpc('app_logout', { p_token: t }); } catch (e) {}
  toast('Session fermée après 5 minutes d’inactivité. Reconnectez-vous.', true);
  if (/^#\/espace/.test(location.hash)) location.hash = '#/connexion'; else route(true);
}
function idleCheck() { if (S && Date.now() - lsGet('amsn_last', 0) > IDLE_MS) { autoLogout(); return true; } return false; }
['click', 'touchstart', 'keydown', 'scroll', 'input'].forEach(ev => document.addEventListener(ev, touch, { passive: true, capture: true }));
setInterval(idleCheck, 15000);

/* ---------- compteur de visites (anonyme : un identifiant aléatoire par appareil, compté une fois par jour) ---------- */
function visit() {
  let v = lsGet('amsn_vid', null);
  if (!v) { v = Array.from(crypto.getRandomValues(new Uint8Array(12)), x => (x % 36).toString(36)).join(''); lsSet('amsn_vid', v); }
  api('visit', { v }).catch(() => {});
}

/* ---------- démarrage ---------- */
async function init() {
  renderTop(); renderNav(); route();
  if (!CFG.api) return;
  loadErr = false;
  try {
    await loadAll();
    visit();
    if (S) idleCheck();
    if (S) { try { const me = await rpc('app_me', { p_token: S.token }); S.account = me; lsSet('amsn_session', S); } catch (e) { S = null; lsDel('amsn_session'); } }
    loaded = true;
  } catch (e) { loadErr = true; }
  if (loaded && S) loadAvatars();
  renderTop(); route();
  if (loaded && P.alerts && P.push && pushOk() && Notification.permission === 'granted') syncPush(false).catch(() => {});
}
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('service-worker.js').catch(() => {});
setInterval(() => { if (loaded && !document.hidden) checkNew(false); }, 300000);   // toutes les 5 min (économise les appels)
init();
})();
