/* Gamins de Talus — copie des fichiers dans un dossier de l'ordinateur (Réglages → Données).
   Chrome et Edge sur ordinateur seulement (le navigateur doit pouvoir écrire dans un dossier choisi).
   Copiés : le Drive (avec ses dossiers), les justificatifs des dépenses (par année), les bulletins signés.
   Le dossier choisi est retenu ; à chaque ouverture de l'app, les nouveaux fichiers y sont copiés tout seuls
   si le navigateur le permet encore (sinon l'accueil propose de toucher pour copier). Rien n'est jamais effacé du dossier.
   Dans l'autre sens : un fichier ajouté à la main dans le dossier « Drive » de l'ordinateur monte dans le Drive de l'app
   (même sous-dossier). Rien n'est remplacé ni effacé dans l'app ; un fichier que l'app a elle-même copié ne remonte jamais. */
'use strict';

const COPIE = { en: false, dernier: null };
const copiePossible = () => typeof window.showDirectoryPicker === 'function' && !LOCAL_MODE;
/* Le dossier choisi est gardé dans IndexedDB (un « handle » ne se range pas ailleurs) */
const idbCopie = (mode, fn) => new Promise((ok, ko) => {
  const r = indexedDB.open('gdt-copie', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('h');
  r.onerror = () => ko(r.error);
  r.onsuccess = () => { const tx = r.result.transaction('h', mode), q = fn(tx.objectStore('h')); tx.oncomplete = () => ok(q && q.result); tx.onerror = () => ko(tx.error); };
});
const dossierCopie = () => idbCopie('readonly', (s) => s.get('dossier')).catch(() => null);
const nomSur = (s) => String(s || 'fichier').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'fichier';
/* Ce qu'il y a à copier : [{ chemin (stockage), dossiers: [..], nom }] */
function fichiersACopier() {
  const out = [];
  for (const x of DB.all('drv:')) if (x.type === 'fichier' && x.chemin) {
    const ds = []; let p = x.parent; while (p) { const d = DB.get(p); if (!d) break; ds.unshift(nomSur(d.nom)); p = d.parent; }
    out.push({ chemin: x.chemin, dossiers: ['Drive', ...ds], nom: nomSur(x.nom) });
  }
  for (const d of DB.all('dep:')) (d.fichiers || []).forEach((f, i) => { if (f.chemin && !f.expire) out.push({ chemin: f.chemin, dossiers: ['Justificatifs', yearOf(d.date) || 'sans date'], nom: nomSur(`${d.date || ''} ${d.n ? 'n°' + d.n + ' ' : ''}${d.objet || ''}${(d.fichiers || []).length > 1 ? ' (' + (i + 1) + ')' : ''}`) + '.' + (String(f.chemin).split('.').pop() || 'pdf') }); });
  for (const v of DB.all('fac:')) (v.blSigne || []).forEach((f, i) => { if (f.chemin && !f.expire) out.push({ chemin: f.chemin, dossiers: ['Bulletins signés', yearOf(v.date) || 'sans date'], nom: nomSur(`${v.blNumero || v.numero || v.date} ${(v.client && v.client.nom) || ''}${i ? ' (' + (i + 1) + ')' : ''}`) + '.' + (String(f.chemin).split('.').pop() || 'jpg') }); });
  return out;
}
const copiesFaites = () => { try { return new Set(JSON.parse(ls.get('gdt.copie.faits') || '[]')); } catch (e) { return new Set(); } };
const setLs = (k) => { try { return new Set(JSON.parse(ls.get(k) || '[]')); } catch (e) { return new Set(); } };
const cheminLocal = (x) => [...x.dossiers, x.nom].join('/');
const aCopier = () => { const f = copiesFaites(); return fichiersACopier().filter((x) => !f.has(x.chemin)); };
async function copierFichiers(dir, silencieux) {
  if (COPIE.en) return; COPIE.en = true;
  const l = aCopier(), faits = copiesFaites(), descendus = setLs('gdt.copie.descendus'); let n = 0, err = 0, montes = 0;
  try {
    for (let i = 0; i < l.length; i += 20) {
      const lot = l.slice(i, i + 20); await Fichiers.liensPour(lot.map((x) => x.chemin));
      for (const x of lot) {
        try {
          let d = dir; for (const s of x.dossiers) d = await d.getDirectoryHandle(s, { create: true });
          const u = Fichiers.enCache(x.chemin); if (!u) { err++; continue; }
          const b = await (await fetch(u)).blob(), fh = await d.getFileHandle(x.nom, { create: true }), w = await fh.createWritable();
          await w.write(b); await w.close(); faits.add(x.chemin); descendus.add(cheminLocal(x)); n++;
        } catch (e) { err++; }
      }
      ls.set('gdt.copie.faits', JSON.stringify([...faits])); ls.set('gdt.copie.descendus', JSON.stringify([...descendus]));
    }
    try { montes = await remonterDrive(dir); } catch (e) { console.warn('remonterDrive', e); }
    COPIE.dernier = { le: new Date().toISOString(), n, err };
    if (montes) toast(`📁 ${montes} fichier${montes > 1 ? 's' : ''} de l'ordinateur ajouté${montes > 1 ? 's' : ''} au Drive.`, 5000);
    if (!silencieux || n) toast(n ? `📁 ${n} fichier${n > 1 ? 's' : ''} copié${n > 1 ? 's' : ''} dans « ${dir.name} »${err ? ` (${err} impossible${err > 1 ? 's' : ''})` : ''}.` : err ? `${err} fichier${err > 1 ? 's' : ''} pas copié${err > 1 ? 's' : ''} (réseau ?).` : 'Tout est déjà copié.', 5000);
  } finally { COPIE.en = false; if (ROUTE.mod === 'reglages') render(); }
}
/* Les fichiers nouveaux du dossier « Drive » de l'ordinateur → Drive de l'app.
   Nouveau = ni connu de l'app, ni copié par elle, ni déjà monté, et modifié après la mise en route de cette fonction
   (les anciennes copies, de fichiers depuis renommés ou effacés dans l'app, ne remontent donc pas). */
const IGNORER_LOCAL = /^(\.|~\$|desktop\.ini$|thumbs\.db$)|\.(tmp|part|crdownload|swp|lock)$/i;
async function remonterDrive(dir) {
  let racine; try { racine = await dir.getDirectoryHandle('Drive'); } catch (e) { return 0; }
  let base = Number(ls.get('gdt.copie.base') || 0); if (!base) { base = Date.now(); ls.set('gdt.copie.base', String(base)); }
  const connus = new Set(fichiersACopier().filter((x) => x.dossiers[0] === 'Drive').map(cheminLocal)), descendus = setLs('gdt.copie.descendus'), montes = setLs('gdt.copie.montes'), faits = copiesFaites();
  const nouveaux = [];
  const parcourir = async (d, chemin) => {
    for await (const [nom, h] of d.entries()) {
      if (IGNORER_LOCAL.test(nom)) continue; const p = [...chemin, nom];
      if (h.kind === 'directory') await parcourir(h, p);
      else { const cle = ['Drive', ...p].join('/'); if (!connus.has(cle) && !descendus.has(cle) && !montes.has(cle)) { const f = await h.getFile(); if (f.lastModified > base) nouveaux.push({ f, chemin, cle }); } }
    }
  };
  await parcourir(racine, []);
  let n = 0;
  for (const x of nouveaux) {
    if (typeof DRIVE_MAX !== 'undefined' && x.f.size > DRIVE_MAX) { montes.add(x.cle); continue; }
    /* Le même sous-dossier dans l'app (créé s'il n'existe pas) */
    let parent = '';
    for (const seg of x.chemin) {
      const d = DB.all('drv:').find((y) => y.type === 'dossier' && (y.parent || '') === parent && nomSur(y.nom) === seg);
      if (d) parent = d.key; else { const k = 'drv:' + uid('d'); DB.put(k, { type: 'dossier', nom: seg, parent, par: Sync.me || '', le: new Date().toISOString() }); parent = k; }
    }
    try {
      const ext = (x.f.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
      const ch = await Fichiers.envoyer(x.f, `drive/${uid('f')}.${ext}`);
      DB.put('drv:' + uid('d'), { type: 'fichier', nom: x.f.name, parent, chemin: ch, taille: x.f.size, mime: x.f.type || '', par: Sync.me || '', le: new Date().toISOString(), depuisPc: true });
      montes.add(x.cle); faits.add(ch); n++;
    } catch (e) { console.warn('envoi', x.cle, e); }
  }
  ls.set('gdt.copie.montes', JSON.stringify([...montes])); ls.set('gdt.copie.faits', JSON.stringify([...faits]));
  return n;
}
ACTIONS.copieChoisir = async () => {
  try {
    const dir = await window.showDirectoryPicker({ id: 'gdt-copie', mode: 'readwrite' });
    await idbCopie('readwrite', (s) => s.put(dir, 'dossier'));
    await copierFichiers(dir);
  } catch (e) { if (e && e.name !== 'AbortError') toast('Dossier impossible : ' + e.message, 6000); }
};
ACTIONS.copieMaintenant = async () => {
  const dir = await dossierCopie(); if (!dir) { ACTIONS.copieChoisir(); return; }
  try { if ((await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') { toast('Le navigateur n\'a pas donné l\'accès au dossier.'); return; } } catch (e) { toast('Accès au dossier impossible : ' + e.message); return; }
  await copierFichiers(dir);
};
ACTIONS.copieOublier = async () => { await idbCopie('readwrite', (s) => s.delete('dossier')).catch(() => {}); COPIE.nom = ''; toast('Le dossier n\'est plus utilisé (rien n\'y est effacé).'); render(); };
/* Le cadre dans Réglages → Données */
function copieLocaleHtml() {
  if (!copiePossible()) return `<div class="panel"><h2>📁 Copie sur l'ordinateur</h2><p class="hint">Possible avec Chrome, Chromium, Brave ou Edge sur un ordinateur (pas Firefox) : les fichiers (Drive, justificatifs, bulletins signés) sont copiés tout seuls dans un dossier de ton choix, et ce que tu ajoutes dans son dossier « Drive » remonte dans l'app.</p></div>`;
  const n = aCopier().length;
  setTimeout(async () => { const d = await dossierCopie(), el = $('copie-dossier'); if (el) el.textContent = d ? `Dossier : « ${d.name} »` : 'Pas encore de dossier choisi.'; const o = $('copie-oublier'); if (o) o.hidden = !d; }, 0);
  return `<div class="panel"><h2>📁 Copie sur l'ordinateur</h2>
    <p><b id="copie-dossier">…</b><br><span class="hint">${n ? `${n} fichier${n > 1 ? 's' : ''} à copier` : 'Tout est copié'}${COPIE.dernier ? ` · dernière copie : ${new Date(COPIE.dernier.le).toLocaleTimeString('fr-CH', { hour: '2-digit', minute: '2-digit' })}` : ''}</span></p>
    <div class="row"><button class="btn primary" type="button" data-act="copieMaintenant"${COPIE.en ? ' disabled' : ''}>${COPIE.en ? 'Copie…' : 'Copier maintenant'}</button><button class="btn" type="button" data-act="copieChoisir">Choisir le dossier…</button><button class="btn link small" type="button" id="copie-oublier" data-act="copieOublier" hidden>Ne plus copier</button></div>
    <p class="hint">Drive (avec ses dossiers), justificatifs des dépenses par année, bulletins signés. Dans l'autre sens, un fichier que tu mets dans le dossier « Drive » de l'ordinateur arrive dans le Drive de l'app (rien n'y est remplacé ni effacé). À chaque ouverture de l'app, les nouveaux fichiers sont copiés tout seuls quand le navigateur le permet (choisis « Autoriser à chaque visite » s'il le propose). Rien n'est effacé du dossier.</p></div>`;
}
/* À l'ouverture : copie silencieuse si l'accès est toujours donné */
setTimeout(async () => {
  if (!copiePossible()) return;
  const dir = await dossierCopie(); if (!dir) return;
  const passe = async () => { try { if ((await dir.queryPermission({ mode: 'readwrite' })) === 'granted') await copierFichiers(dir, true); } catch (e) { /* */ } };
  await passe(); setInterval(passe, 5 * 60000); /* toutes les 5 minutes tant que l'app est ouverte */
}, 20000);
