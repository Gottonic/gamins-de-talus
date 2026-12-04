/* Gamins de Talus — aide à la facturation et à la livraison des précommandes (sachets de la Saint-Nicolas…).
   1. Préparer : la liste de ce qui manque (adresses, paiement, QR TWINT), les factures à créer, ce qu'il faut charger,
      et un seul PDF avec une page par client, dans l'ordre de la tournée, l'adresse dans la fenêtre de l'enveloppe :
      facture (QR-facture) · fiche TWINT (QR TWINT de la ferme + montant + message à envoyer) · fiche espèces.
   2. En route : un client après l'autre, avec sa check-list (sachets, enveloppe, argent), l'itinéraire et le téléphone.
   3. Après : les paiements TWINT attendus (reliés aux mails TWINT quand le montant correspond), « Payé » ou rappel.
   pcmd: reçoit no (numéro de commande, pour le message de paiement) et factureVente (la facture faite d'avance).
   Une vente « TWINT attendu » : fac: { statut: 'ouverte', attenteTwint: true, precommande } jusqu'au paiement.
   cfg:twintqr = { img: dataURL (le QR TWINT, sinon celui de la ferme : img/twint-qr.png), tel (numéro pour les messages),
                   stnik (touche St-Nicolas sur les factures et fiches : oui par défaut), bandeau, merci, signature }. */
'use strict';

const TR = { coches: (() => { try { return JSON.parse(ls.get('gdt.tournee.coches') || '{}'); } catch (e) { return {}; } })(), plusTard: [] };
const cfgTwintQr = () => DB.get('cfg:twintqr') || {};
/* Le QR TWINT de la ferme, livré avec l'app (remplaçable dans « Préparer ») */
TR.qrDefaut = ''; TR.qrRatio = 620 / 520;
fetch('img/twint-qr.png').then((r) => (r.ok ? r.blob() : null)).then((b) => { if (!b) return; const f = new FileReader(); f.onload = () => { TR.qrDefaut = f.result; }; f.readAsDataURL(b); }).catch(() => {});
const qrTwint = () => cfgTwintQr().img || TR.qrDefaut;
const SIGNATURE_DEFAUT = 'Les Gamins de Talus';
const MERCI_DEFAUT = "Merci beaucoup pour votre soutien à notre projet, bonne dégustation et bonnes fêtes de fin d'année !";
function decoPc() {
  const q = cfgTwintQr(); if (q.stnik === false) return null;
  return { bandeau: q.bandeau || 'Le sachet marlinois de la St-Nicolas', merci: q.merci != null ? q.merci : MERCI_DEFAUT, signature: q.signature != null && q.signature !== 'Nicolas' ? q.signature : SIGNATURE_DEFAUT };
}
const telMessages = () => cfgTwintQr().tel || cfg().telephone || '';
const garderCoches = () => ls.set('gdt.tournee.coches', JSON.stringify(TR.coches));
/* Le numéro de commande : donné une fois pour toutes (il figure sur la fiche et dans le message du client) */
function noPc(k) {
  const p = DB.get(k); if (!p) return ''; if (p.no) return p.no;
  const no = precommandes().reduce((m, x) => Math.max(m, num(x.no)), 0) + 1; DB.put(k, Object.assign({}, p, { no })); return no;
}
const factureDe = (p) => { const f = p.factureVente && DB.get(p.factureVente); return f && f.statut !== 'annulee' ? Object.assign({ key: p.factureVente }, f) : null; }; /* annulée : on peut la refaire */
const venteDe = (p) => (p.vente && DB.get(p.vente)) || null;
/* Les ventes de précommandes dont le TWINT n'est pas encore arrivé */
const twintAttendus = () => (typeof factures === 'function' ? factures() : []).filter((f) => f.attenteTwint && f.statut === 'ouverte');

/* ---------- 1. Préparer ---------- */
ACTIONS.pcPreparer = () => {
  for (const p of ordreTournee()) majFacturePc(p.key);
  const l = ordreTournee(); if (!l.length) { toast('Rien à livrer.'); return; }
  const sansAdr = l.filter((p) => !adresseOk(contactPc(p))), sansPaie = l.filter((p) => !paiementPc(p));
  const aFact = l.filter((p) => paiementPc(p) === 'facture' && !factureDe(p)), faites = l.filter((p) => factureDe(p));
  const factSansNpa = aFact.filter((p) => { const c = contactPc(p) || {}; return !c.npa || !c.localite; });
  const besoinQr = l.some((p) => paiementPc(p) !== 'facture' && paiementPc(p) !== 'especes'), qr = cfgTwintQr(), T = cfgTournee();
  const ok = (b) => (b ? '✅' : '⚠️');
  const ligne = (b, titre, detail, act) => `<div class="prep-l${b ? '' : ' a-faire'}"><span class="prep-i">${ok(b)}</span><div><b>${titre}</b>${detail ? `<div class="hint">${detail}</div>` : ''}${act || ''}</div></div>`;
  openSheet(`${sheetHead('📦 Préparer la tournée', `${l.length} client${l.length > 1 ? 's' : ''} · ${chf(l.reduce((a, p) => a + totalPc(p), 0))}`)}<div class="sbody prep">
    ${ligne(!sansAdr.length, sansAdr.length ? `${sansAdr.length} adresse${sansAdr.length > 1 ? 's' : ''} manquante${sansAdr.length > 1 ? 's' : ''}` : 'Toutes les adresses', sansAdr.map((p) => `<button class="btn link small" type="button" data-act="pcEdit" data-key="${esc(p.key)}">${esc(nomContactPc(p))}</button>`).join(' '))}
    ${ligne(!sansPaie.length, sansPaie.length ? `${sansPaie.length} sans moyen de paiement` : 'Le paiement de chacun est noté', sansPaie.length ? `Ils recevront une fiche « TWINT ou espèces ». ${sansPaie.map((p) => `<button class="btn link small" type="button" data-act="pcEdit" data-key="${esc(p.key)}">${esc(nomContactPc(p))}</button>`).join(' ')}` : `${l.filter((p) => paiementPc(p) === 'twint').length} TWINT · ${l.filter((p) => paiementPc(p) === 'facture').length} sur facture · ${l.filter((p) => paiementPc(p) === 'especes').length} espèces`)}
    ${besoinQr ? ligne(!!qrTwint() && !!qr.tel, 'Fiches TWINT', `${qrTwint() ? `<img class="prep-qr" src="${esc(qrTwint())}" alt="QR TWINT"> ` : ''}Message de confirmation au <b>${esc(telMessages() || '— (numéro à remplir)')}</b>${qr.tel ? '' : ' <b class="err">← vérifie le numéro</b>'}.`, `<div class="row"><button class="btn small" type="button" data-act="pcTelMessages">✏️ Numéro et textes</button><label class="btn small">Changer le QR<input type="file" accept="image/*" data-twintqr hidden></label></div>`) : ''}
    ${aFact.length || faites.length ? ligne(!aFact.length, aFact.length ? `${aFact.length} facture${aFact.length > 1 ? 's' : ''} à créer` : `${faites.length} facture${faites.length > 1 ? 's' : ''} prête${faites.length > 1 ? 's' : ''}`, aFact.length ? `Numérotées, datées d'aujourd'hui, avec le QR-facture ; le stock baisse dès maintenant.${factSansNpa.length ? ` <b class="err">Il manque le NPA ou la localité de ${factSansNpa.map((p) => esc(nomContactPc(p))).join(', ')}.</b>` : ''}` : faites.map((p) => esc(factureDe(p).numero)).join(', '), aFact.length ? `<div class="row"><button class="btn small primary" type="button" data-act="pcCreerFactures">🧾 Créer les ${aFact.length} facture${aFact.length > 1 ? 's' : ''}</button></div>` : '') : ''}
    ${(() => { const L = l.map((p) => ({ p, A: autresAchatsPc(p) })).filter((x) => x.A.n && !factureDe(x.p)); if (!L.length) return '';
      return ligne(!L.some((x) => paiementPc(x.p) === 'especes'), 'Autres achats à payer', L.map(({ p, A }) => `<div><b>${esc(nomContactPc(p))}</b> : ${autresTxt(A)} — ${paiementPc(p) === 'facture' ? 'ajoutés à sa facture ✓' : paiementPc(p) === 'especes' ? `<button class="btn link small" type="button" data-act="pcSurFacture" data-key="${esc(p.key)}">tout mettre sur une facture</button>` : 'ajoutés à sa fiche TWINT ✓'}</div>`).join(''), ''); })()}
    ${ligne(!!(T.calculeLe || T.aLaMain), T.aLaMain ? 'Ordre de la tournée choisi à la main' : T.calculeLe ? `Ordre de la tournée calculé (≈ ${Math.round(num(T.km) * 1.3)} km)` : 'Ordre de la tournée : par NPA et par rue', l.map((p, i) => `${i + 1}. ${esc(nomContactPc(p))}`).join(' · '), `<div class="row"><button class="btn small" type="button" data-act="pcTournee">🚚 Voir / calculer l'ordre</button></div>`)}
    ${ligne(true, 'À charger', aChargerTxt(l))}
    <div class="prep-fin">
      <button class="btn primary" type="button" data-act="pcImprimerTout">🖨 Ouvrir pour imprimer</button>
      <button class="btn" type="button" data-act="pcImprimerTout" data-dl="1">📄 Télécharger le PDF</button>
      <button class="btn" type="button" data-act="pcImprimer">📋 Feuille de tournée</button>
      <button class="btn primary" type="button" data-act="pcRoute">🚚 Partir en livraison</button></div>
    <p class="hint">Un seul PDF de ${l.length} page${l.length > 1 ? 's' : ''} (factures QR et fiches TWINT), dans l'ordre de la tournée : plie en trois et glisse dans une enveloppe C5/6 (ou plie en deux pour une C5) à fenêtre à droite, l'adresse apparaît dans la fenêtre. Facture : QR-facture habituel. TWINT : le QR de la ferme, le montant, et un QR qui prépare le message WhatsApp « Payé ».</p></div>`);
};
ACTIONS.pcTelMessages = () => {
  const q = cfgTwintQr(), d = decoPc() || { bandeau: q.bandeau || 'Le sachet marlinois de la St-Nicolas', merci: q.merci != null ? q.merci : MERCI_DEFAUT, signature: q.signature != null && q.signature !== 'Nicolas' ? q.signature : SIGNATURE_DEFAUT };
  openSheet(`${sheetHead('Fiches et factures de la tournée', 'Numéro, textes et style')}<form class="sbody form" data-form="pcTelMessages">
    ${inp('pc-telm', 'Numéro WhatsApp / SMS pour confirmer un paiement TWINT', q.tel || '', { name: 'tel', attrs: { inputmode: 'tel', placeholder: telMessages() || '+41 7…' }, sub: 'Imprimé sur les fiches TWINT. Vide : le téléphone des Réglages.' })}
    <label class="row" style="font-size:14px"><input type="checkbox" name="stnik"${q.stnik === false ? '' : ' checked'}> Touche St-Nicolas (couleurs et police des flyers, mot de remerciement)</label>
    ${inp('pc-band', 'Étiquette en haut à droite', d.bandeau, { name: 'bandeau' })}
    ${txt('pc-merci', 'Mot de remerciement (factures et fiches)', d.merci, { name: 'merci', rows: 3 })}
    ${inp('pc-sign', 'Signature', d.signature, { name: 'signature' })}
    <div class="row-end"><button class="btn primary" type="submit">Enregistrer</button></div></form>`);
};
FORMS.pcTelMessages = (v) => {
  DB.put('cfg:twintqr', Object.assign({}, cfgTwintQr(), { tel: String(v.tel || '').trim(), stnik: !!v.stnik, bandeau: String(v.bandeau || '').trim(), merci: String(v.merci || '').trim(), signature: String(v.signature || '').trim() }));
  ACTIONS.pcPreparer();
};
/* L'image du QR TWINT : réduite (≤ 600 px) et gardée dans les données de l'app */
document.addEventListener('change', (e) => {
  const i = e.target; if (!i.matches || !i.matches('input[data-twintqr]') || !i.files || !i.files[0]) return;
  const f = i.files[0], img = new Image(), url = URL.createObjectURL(f);
  img.onload = () => {
    const k = Math.min(1, 600 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
    DB.put('cfg:twintqr', Object.assign({}, cfgTwintQr(), { img: c.toDataURL('image/png'), le: new Date().toISOString() }));
    toast('QR TWINT enregistré.'); ACTIONS.pcPreparer();
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('Image illisible.'); };
  img.src = url;
});

/* Les autres achats pas encore payés du même client (achats au stand payés par message, ventes « payées plus tard ») :
   ils vont sur la même facture que sa commande */
function autresAchatsPc(p, k) {
  const ck = p.contactId, xs = (typeof paiementsMessage === 'function' ? paiementsMessage() : []).filter((x) => x.contactId === ck && !x.facture).sort((a, b) => String(a.date).localeCompare(b.date));
  const ventes = (typeof aFacturer === 'function' ? aFacturer(ck) : []).filter((f) => (!f.precommande || f.precommande !== (k || p.key)) && !f.attenteTwint).sort((a, b) => String(a.date).localeCompare(b.date));
  return { xs, ventes, total: r2(xs.reduce((a, x) => a + num(x.montant), 0) + ventes.reduce((a, f) => a + num(f.total), 0)), n: xs.length + ventes.length };
}
/* Une ligne par achat, avec sa date : « Achat au self-service du 12.10.2026 », « Achat du 15.11.2026 : Courge butternut » (sans produit : le stock a déjà bougé) */
const lignesAutres = (A) => A.xs.map((x) => ({ designation: `Achat au self-service du ${fmtDate(x.date)}`, quantite: 1, unite: 'forfait', prix: r2(num(x.montant)), montantSeul: true }))
  .concat(...A.ventes.map((f) => (f.lignes || []).map((l) => ({ designation: trunc(`Achat du ${fmtDate(f.date)} : ${l.designation}`, 46), quantite: r2(num(l.quantite)), unite: l.unite, prix: r2(num(l.prix)) }))));
/* Ce qui figure sur la fiche TWINT imprimée : gardé sur la commande, pour que le montant attendu reste celui de la fiche */
function autresFigesPc(k) {
  const p = DB.get(k); if (!p) return { xs: [], ventes: [], total: 0, n: 0 };
  if (p.autres) { const xs = p.autres.xs.map((x) => DB.get(x) && Object.assign({ key: x }, DB.get(x))).filter((x) => x && !x.facture), ventes = p.autres.ventes.map((x) => DB.get(x) && Object.assign({ key: x }, DB.get(x))).filter((f) => f && !f.groupe && f.statut !== 'payee' && f.statut !== 'annulee');
    return { xs, ventes, total: r2(xs.reduce((a, x) => a + num(x.montant), 0) + ventes.reduce((a, f) => a + num(f.total), 0)), n: xs.length + ventes.length }; }
  return autresAchatsPc(p, k);
}
const autresTxt = (A) => `${A.n} autre${A.n > 1 ? 's' : ''} achat${A.n > 1 ? 's' : ''} à payer (${chf(A.total)})`;
/* Les factures des clients « sur facture » : faites d'avance (pour les mettre dans l'enveloppe) */
/* remplacer : la clé d'une facture déjà faite pour cette commande, refaite sous le même numéro (même date) */
function creerFacturePc(k, remplacer) {
  const p = DB.get(k); if (!p || (!remplacer && factureDe(p))) return factureDe(p);
  const ancienne = remplacer ? DB.get(remplacer) : null;
  const c = DB.get(p.contactId); if (!c || !c.npa || !c.localite) return null;
  const sauv = JSON.parse(JSON.stringify(draftF)), date = todayISO();
  viderBrouillon(); Object.assign(draftF, { clientId: p.contactId, facture: true, stock: true, paiement: 'virement', moyen: 'virement', date, livraison: date }); draftF.lignes = lignesVentePc(p);
  const d = factureDepuisBrouillon();
  Object.keys(draftF).forEach((x) => delete draftF[x]); Object.assign(draftF, sauv);
  if (d.example) return null;
  /* + ses autres achats à payer (sans produit : leur stock a déjà bougé quand ils ont été vendus) */
  const A = autresAchatsPc(p, k), enPlus = lignesAutres(A);
  const inv = Object.assign({}, d.inv, { lignes: d.lignes.concat(enPlus), cree: new Date().toISOString(), creePar: Sync.me || '', facture: true, stock: true, precommande: k, remarque: `Commande n° ${noPc(k)}` + (A.n ? ` + ${A.n} achat${A.n > 1 ? 's' : ''} précédent${A.n > 1 ? 's' : ''}` : '') + (p.remarque ? ' · ' + p.remarque : '') },
    A.ventes.length ? { regroupe: A.ventes.map((f) => f.key) } : {});
  inv.total = factureTotal(inv);
  if (ancienne) Object.assign(inv, { numero: ancienne.numero, seq: ancienne.seq, annee: ancienne.annee, date: ancienne.date, livraison: ancienne.livraison, echeance: ancienne.echeance, cree: ancienne.cree, creePar: ancienne.creePar, modifieLe: new Date().toISOString() });
  const key = remplacer || 'fac:' + uid('f'); DB.put(key, inv); stockPourVente(key, Object.assign({}, inv, { lignes: d.lignes }));
  for (const x of A.xs) DB.put(x.key, Object.assign({}, DB.get(x.key), { facture: key }));
  for (const f of A.ventes) DB.put(f.key, Object.assign({}, DB.get(f.key), { groupe: key }));
  DB.put(k, Object.assign({}, DB.get(k), { factureVente: key }));
  return Object.assign({ key }, inv);
}
/* ---------- La facture faite d'avance suit la commande ----------
   Commande modifiée (quantités, produits, client, adresse) : refaite sous le même numéro, stock ajusté.
   Le client ne paie plus sur facture : annulée, stock rendu, ses autres achats redeviennent à payer.
   Fait à l'enregistrement de la commande et avant chaque impression. Une facture payée n'est jamais touchée. */
function libererFacturePc(fk) {
  const f = DB.get(fk); if (!f) return;
  for (const x of f.regroupe || []) { const y = DB.get(x); if (y && y.groupe === fk) { const o = Object.assign({}, y); delete o.groupe; DB.put(x, o); } }
  for (const x of DB.all('ard:')) if (x.facture === fk) { const o = Object.assign({}, DB.get(x.key)); delete o.facture; DB.put(x.key, o); }
}
const sigFacturePc = (lignes, C) => JSON.stringify([(lignes || []).map((l) => [l.designation, r2(num(l.quantite)), r2(num(l.prix))]), [C.nom, C.rue, C.numero, C.npa, C.localite].map((x) => String(x || '').trim())]);
function majFacturePc(k) {
  const p = DB.get(k); if (!p || !p.factureVente || p.statut === 'livree') return '';
  const fk = p.factureVente, f = DB.get(fk);
  if (!f || f.statut === 'annulee') { DB.put(k, Object.assign({}, p, { factureVente: '' })); return ''; }
  if (f.statut === 'payee') return '';
  if (paiementPc(p) !== 'facture') {
    libererFacturePc(fk); const o = Object.assign({}, f, { statut: 'annulee', remarque: (f.remarque || '') + ' · annulée : paiement changé' }); DB.put(fk, o); stockPourVente(fk, o);
    DB.put(k, Object.assign({}, DB.get(k), { factureVente: '' })); return 'annulee';
  }
  /* Ce que la facture devrait dire de la commande elle-même (les premières lignes) et du client */
  const c = DB.get(p.contactId) || {}, voulu = lignesVentePc(Object.assign({ key: k }, p)), n = voulu.length;
  const cliVoulu = { nom: billName(c), rue: c.rue, numero: c.numero, npa: c.npa, localite: c.localite };
  if (sigFacturePc(voulu, cliVoulu) === sigFacturePc((f.lignes || []).slice(0, n), f.client || {}) && (f.lignes || []).slice(0, n).every((l, i) => l.produitId === voulu[i].produitId)) return '';
  libererFacturePc(fk);
  return creerFacturePc(k, fk) ? 'refaite' : '';
}
ACTIONS.pcSurFacture = (el) => { const p = DB.get(el.dataset.key); if (!p) return; DB.put(el.dataset.key, Object.assign({}, p, { paiement: 'facture' })); toast(`${nomContactPc(Object.assign({ key: el.dataset.key }, p))} : sur facture, avec ses autres achats.`); ACTIONS.pcPreparer(); };
ACTIONS.pcCreerFactures = () => {
  const pb = problemesReglages(false); if (pb.length) { toast('Réglages : il manque ' + pb.join(', '), 6000); return; }
  const l = ordreTournee().filter((p) => paiementPc(p) === 'facture' && !factureDe(p)); let n = 0; const rates = [];
  for (const p of l) { noPc(p.key); if (creerFacturePc(p.key)) n++; else rates.push(nomContactPc(p)); }
  toast(`${n} facture${n > 1 ? 's' : ''} créée${n > 1 ? 's' : ''}.${rates.length ? ' Pas faites (adresse incomplète) : ' + rates.join(', ') : ''}`, 6000);
  ACTIONS.pcPreparer();
};

/* Les données d'une fiche (TWINT / espèces / à choisir) */
function donneesFiche(p) {
  const c = contactPc(p) || {}, s = cfg(), tel = telMessages(), no = noPc(p.key);
  const A = paiementPc(p) === 'especes' ? { xs: [], ventes: [], n: 0, total: 0 } : autresFigesPc(p.key);
  const lignes = lignesVentePc(p).map((l) => ({ designation: l.designation, quantite: num(l.quantite), unite: l.unite, prix: num(l.prix) })).concat(lignesAutres(A));
  return { emetteur: { nom: s.nom, rue: s.rue, numero: s.numero, npa: s.npa, localite: s.localite, telephone: s.telephone, email: s.email },
    client: { nom: billName(c), rue: c.rue || '', numero: c.numero || '', npa: c.npa || '', localite: c.localite || '' },
    lignes, total: r2(lignes.reduce((a, l) => a + r2(num(l.quantite) * num(l.prix)), 0)), date: todayISO(), no, mode: paiementPc(p), twintImg: qrTwint(), twintRatio: cfgTwintQr().img ? 0 : TR.qrRatio, tel, deco: decoPc() };
}
/* Un seul PDF, une page par client, dans l'ordre de la tournée */
ACTIONS.pcImprimerTout = (el) => {
  if (!window.jspdf) { toast("Le générateur PDF n'a pas pu se charger. Recharge la page."); return; }
  let l = ordreTournee(); if (!l.length) return;
  /* Les factures suivent les commandes modifiées depuis */
  const maj = l.map((p) => [p, majFacturePc(p.key)]).filter((x) => x[1]);
  if (maj.length) { toast(maj.map(([p, r]) => `${nomContactPc(p)} : facture ${r === 'annulee' ? 'annulée (plus sur facture)' : 'refaite'}`).join(' · '), 6000); l = ordreTournee(); }
  const manque = l.filter((p) => paiementPc(p) === 'facture' && !factureDe(p));
  if (manque.length) { toast(`Crée d'abord ${manque.length > 1 ? 'les factures' : 'la facture'} (${manque.map(nomContactPc).join(', ')}).`, 6000); return; }
  if (l.some((p) => ['twint', ''].includes(paiementPc(p))) && !qrTwint()) toast('Pas encore de QR TWINT : les fiches TWINT sortent sans.', 5000);
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
  l.forEach((p, i) => {
    if (i) doc.addPage();
    const cv = pdfCanvas(doc), f = factureDe(p);
    if (!f && paiementPc(p) !== 'especes') { const A = autresFigesPc(p.key); DB.put(p.key, Object.assign({}, DB.get(p.key), { autres: { xs: A.xs.map((x) => x.key), ventes: A.ventes.map((x) => x.key) } })); }
    if (f) drawInvoice(cv, f); else drawFichePc(cv, donneesFiche(Object.assign({ key: p.key }, DB.get(p.key))));
  });
  const blob = doc.output('blob'), nom = `Factures et fiches tournée ${todayISO()}.pdf`;
  if (el && el.dataset && el.dataset.dl) { downloadFile(nom, blob); toast(`PDF téléchargé : ${l.length} page${l.length > 1 ? 's' : ''}, dans l'ordre de livraison.`); return; }
  const w = window.open(URL.createObjectURL(blob), '_blank');
  if (!w) downloadFile(nom, blob);
};

/* ---------- 2. En route : un client après l'autre ---------- */
const routeListe = () => { const l = ordreTournee(), plus = l.filter((p) => TR.plusTard.includes(p.key)); return l.filter((p) => !TR.plusTard.includes(p.key)).concat(plus); };
/* À cocher : les sachets (boîte à lait) et l'enveloppe (boîte aux lettres). Le paiement est sur la lettre. */
function checkListe(p) {
  const f = factureDe(p), items = (p.lignes || []).map((l, i) => [`l${i}`, `📦 <b>${qteTxt(l.qte, (DB.get(l.prod) || {}).unite)}</b> ${esc((DB.get(l.prod) || { nom: '?' }).nom)} <span class="hint">· boîte à lait</span>`]);
  items.push(['env', `✉️ Enveloppe${f ? ` (facture ${esc(f.numero)})` : ''} <span class="hint">· boîte aux lettres</span>`]);
  return items;
}
ACTIONS.pcRoute = () => {
  const l = routeListe(), faites = precommandes().filter((p) => p.statut === 'livree' && p.livreeLe === todayISO());
  if (!l.length) { pcRouteFin(faites); return; }
  const p = l[0], c = contactPc(p) || {}, n = faites.length + 1, N = faites.length + l.length, m = paiementPc(p), f = factureDe(p);
  const tel = String(c.telephone || '').match(/\+?\d[\d\s]{7,}\d/), ti = tel && typeof telInternational === 'function' ? telInternational(tel[0]) : '';
  const co = TR.coches[p.key] || {}, items = checkListe(p);
  const esp = faites.map(venteDe).filter((v) => v && v.payeePar === 'especes' && v.encaissePar === Sync.me).reduce((a, v) => a + num(v.total), 0);
  const twA = twintAttendus().filter((v) => v.date === todayISO()).reduce((a, v) => a + num(v.total), 0);
  const B = (act, t, cls = '', ex = '') => `<button class="btn ${cls}" type="button" data-act="${act}" data-key="${esc(p.key)}"${ex}>${t}</button>`;
  /* Déposé : le paiement suit la lettre (facture, ou TWINT attendu) ; seul le client en espèces paie à la main */
  const livrer = m === 'especes' ? B('pcRouteLivre', '✓ Livré · espèces reçues', 'primary', ' data-m="especes"') + B('pcRouteLivre', '✓ Déposé · à encaisser plus tard', '', ' data-m="plustard"')
    : B('pcRouteLivre', '✓ Déposé', 'primary', ` data-m="${f || m === 'facture' ? 'facture' : 'twintAttente'}"`);
  openSheet(`${sheetHead(`🚚 ${n} / ${N} · ${nomContactPc(p)}`, l.length > 1 ? 'Ensuite : ' + nomContactPc(l[1]) : 'Dernier arrêt')}<div class="sbody route">
    <div class="route-prog"><span style="width:${Math.round(((n - 1) / N) * 100)}%"></span></div>
    <div class="route-adr">${adresseOk(c) ? `<b>${esc(street(c))}</b><br>${esc(place(c))}` : '<span class="bad">⚠️ adresse manquante</span>'}</div>
    <div class="row">${adresseOk(c) ? `<a class="btn small primary" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(adresseTxt(c))}">📍 Y aller</a>` : ''}${tel ? `<a class="btn small" href="tel:+${esc(ti)}">📞 Appeler</a><a class="btn small" href="sms:+${esc(ti)}">💬 SMS</a><a class="btn small" target="_blank" rel="noopener" href="https://wa.me/${esc(ti)}">🟢 WhatsApp</a>` : ''}</div>
    ${p.remarque ? `<p class="route-rem">📝 ${esc(p.remarque)}</p>` : ''}
    <div class="route-check">${items.map(([id, t]) => `<label class="row"><input type="checkbox" data-route-coche="${esc(p.key)}|${id}"${co[id] ? ' checked' : ''}> <span>${t}</span></label>`).join('')}</div>
    <div class="route-act">${livrer}</div>
    ${l.length > 1 ? `<div class="row">${B('pcRoutePlusTard', '⏭ Plus tard')}</div>` : ''}
    <p class="hint">Aujourd'hui : ${faites.length} livré${faites.length > 1 ? 's' : ''} · 💵 tu as encaissé ${chf(esp)} · 📱 TWINT attendus ${chf(twA)} · reste à charger : ${aChargerTxt(l)}</p></div>`);
};
document.addEventListener('change', (e) => {
  const v = e.target.dataset && e.target.dataset.routeCoche; if (!v) return; const [k, id] = v.split('|');
  TR.coches[k] = Object.assign({}, TR.coches[k] || {}, { [id]: e.target.checked }); garderCoches();
});
ACTIONS.pcRoutePlusTard = (el) => { TR.plusTard = TR.plusTard.filter((k) => k !== el.dataset.key).concat([el.dataset.key]); ACTIONS.pcRoute(); };
/* Livré : la vente est enregistrée selon le paiement. En espèces : c'est toi qui as l'argent. */
function livrerPc(k, m, depose) {
  const p = DB.get(k); if (!p) return null; noPc(k);
  if (m === 'facture') {
    const f = factureDe(DB.get(k)) || creerFacturePc(k);
    if (!f) { toast('Facture impossible (adresse incomplète ou réglages) : la vente s\'ouvre.'); closeSheet(); pcVersVente(k, true); return null; }
    DB.put(k, Object.assign({}, DB.get(k), { statut: 'livree', vente: f.key || p.factureVente, moyen: 'facture', livreeLe: todayISO(), depose: !!depose }));
    return f;
  }
  const A = m === 'twintAttente' ? autresFigesPc(k) : null; /* ses autres achats, s'ils étaient sur la fiche TWINT */
  const moyen = m === 'twintAttente' ? 'plustard' : m, v = pcLivrerDirect(k, moyen), q = DB.get(k);
  const vk = q && q.vente;
  if (vk && m === 'especes') DB.put(vk, Object.assign({}, DB.get(vk), { encaissePar: Sync.me || DB.get(vk).encaissePar }));
  if (vk && m === 'twintAttente') {
    const o = Object.assign({}, DB.get(vk), { attenteTwint: true, remarque: `Commande n° ${noPc(k)} · TWINT attendu` + (A && A.n ? ` · avec ${A.n} achat${A.n > 1 ? 's' : ''} précédent${A.n > 1 ? 's' : ''}` : '') });
    if (A && A.n) {
      o.lignes = (o.lignes || []).concat(lignesAutres(A)); o.total = factureTotal(o); if (A.ventes.length) o.regroupe = A.ventes.map((f) => f.key);
      for (const x of A.xs) DB.put(x.key, Object.assign({}, DB.get(x.key), { facture: vk }));
      for (const f of A.ventes) DB.put(f.key, Object.assign({}, DB.get(f.key), { groupe: vk }));
    }
    DB.put(vk, o); DB.put(k, Object.assign({}, DB.get(k), { moyen: 'twint (attendu)' }));
  }
  if (depose) DB.put(k, Object.assign({}, DB.get(k), { depose: true }));
  return v;
}
ACTIONS.pcRouteLivre = (el) => {
  const k = el.dataset.key, p = DB.get(k), m = el.dataset.m; if (!p) return;
  if (!livrerPc(k, m)) return;
  delete TR.coches[k]; garderCoches(); TR.plusTard = TR.plusTard.filter((x) => x !== k);
  toast(`${nomContactPc(p)} : ${m === 'especes' ? `livré, ${chf(totalPc(p))} en espèces` : m === 'plustard' ? 'déposé, reste à encaisser' : m === 'twintAttente' ? 'déposé, TWINT attendu' : 'déposé, facture remise'}.`, 3500);
  ACTIONS.pcRoute();
};
/* Absent : on dépose. Les espèces ne peuvent pas être encaissées : la vente reste à encaisser (TWINT attendu si une fiche TWINT est dans l'enveloppe). */
ACTIONS.pcRouteDepose = (el) => {
  const k = el.dataset.key, p = DB.get(k); if (!p) return; const m = paiementPc(p);
  livrerPc(k, factureDe(p) || m === 'facture' ? 'facture' : m === 'especes' ? 'plustard' : 'twintAttente', true);
  delete TR.coches[k]; garderCoches(); TR.plusTard = TR.plusTard.filter((x) => x !== k);
  toast(`${nomContactPc(p)} : déposé${m === 'especes' ? ' · reste à encaisser (envoie-lui un message)' : ''}.`, 4500);
  ACTIONS.pcRoute();
};
function pcRouteFin(faites) {
  const vs = faites.map(venteDe).filter(Boolean), esp = {};
  for (const v of vs) if (v.payeePar === 'especes') esp[v.encaissePar || '?'] = (esp[v.encaissePar || '?'] || 0) + num(v.total);
  const twA = twintAttendus(), aEnc = vs.filter((v) => v.statut === 'ouverte' && !v.attenteTwint && !v.numero);
  openSheet(`${sheetHead('🎉 Tournée terminée', `${faites.length} livraison${faites.length > 1 ? 's' : ''} aujourd'hui`)}<div class="sbody">
    ${Object.keys(esp).length ? `<p>💵 Espèces : ${Object.entries(esp).map(([q, t]) => `<b>${chf(t)}</b> ${q === Sync.me ? 'chez toi' : 'chez ' + esc(nomDe(q))}`).join(' · ')}</p>` : ''}
    ${vs.filter((v) => v.numero).length ? `<p>🧾 ${vs.filter((v) => v.numero).length} facture${vs.filter((v) => v.numero).length > 1 ? 's' : ''} remise${vs.filter((v) => v.numero).length > 1 ? 's' : ''}.</p>` : ''}
    ${twA.length ? `<p>📱 TWINT attendus : <b>${twA.length}</b> (${chf(twA.reduce((a, v) => a + num(v.total), 0))}). Ils se relient aux mails TWINT quand le montant correspond ; sinon « Payé » dans la liste.</p>` : ''}
    ${aEnc.length ? `<p>⏳ Reste à encaisser : ${aEnc.map((v) => esc((v.client && v.client.nom) || '')).join(', ')}.</p>` : ''}
    <div class="row-end">${twA.length ? '<button class="btn" type="button" data-act="pcTwintListe">📱 TWINT attendus</button>' : ''}<button class="btn primary" type="button" data-act="close">Fermer</button></div></div>`);
}

/* ---------- 3. Après : les TWINT attendus ---------- */
ACTIONS.pcTwintListe = () => {
  const l = twintAttendus().sort((a, b) => String(a.date).localeCompare(b.date));
  if (!l.length) { closeSheet(); toast('Tous les TWINT sont arrivés 🎉'); return; }
  openSheet(`${sheetHead('📱 TWINT attendus', `${l.length} · ${chf(l.reduce((a, v) => a + num(v.total), 0))}`)}<div class="sbody"><div class="items">
    ${l.map((v) => { const c = v.client && v.client.id ? DB.get(v.client.id) : null, p = v.precommande ? DB.get(v.precommande) : null, tel = c && String(c.telephone || '').match(/\+?\d[\d\s]{7,}\d/), ti = tel && typeof telInternational === 'function' ? telInternational(tel[0]) : '';
      const rappel = `Bonjour, petit rappel pour votre commande n° ${(p && p.no) || ''} (CHF ${money(v.total)}) : le paiement TWINT ne nous est pas encore arrivé. Le QR est sur la fiche dans l'enveloppe. Merci beaucoup ! ${cfg().nom || ''}`;
      return `<div class="item"><span class="who"><strong>${esc((v.client && v.client.nom) || '?')}</strong><span class="meta">n° ${esc(String((p && p.no) || '—'))} · livré le ${fmtDateCourt(v.date)} · ${chf(v.total)}</span></span>
        <span class="row">${ti ? `<a class="btn small" target="_blank" rel="noopener" href="https://wa.me/${esc(ti)}?text=${encodeURIComponent(rappel)}">Rappel</a>` : ''}<button class="btn small primary" type="button" data-act="pcTwintPaye" data-key="${esc(v.key)}">✓ Payé</button></span></div>`; }).join('')}
    </div><p class="hint">Quand un mail TWINT arrive avec le même montant, l'app propose de le relier (dans Mails). « Payé » relie aussi un paiement TWINT déjà enregistré tout seul comme vente directe, pour ne pas le compter deux fois.</p></div>`);
};
/* Payé : la vente passe payée par TWINT (sur le compte du titulaire) ; un paiement TWINT du même montant enregistré tout seul comme vente directe lui est rattaché */
ACTIONS.pcTwintPaye = (el) => {
  const k = el.dataset.key, v = DB.get(k); if (!v) return;
  const tw = DB.all('tw:').filter((t) => t.src === 'mail' && String(t.utilise || '').startsWith('rec:twm-') && Math.abs(num(t.montant) - num(v.total)) < 0.005 && String(t.date || '') >= String(v.date || '')).sort((a, b) => String(a.date).localeCompare(b.date))[0];
  const date = tw ? tw.date : todayISO();
  DB.put(k, Object.assign({}, v, { statut: 'payee', payeeLe: date, payeePar: 'twint', encaissePar: titulaireCompte() || Sync.me || '', attenteTwint: false }));
  if (tw) { DB.del(tw.utilise); DB.put(tw.key, Object.assign({}, DB.get(tw.key), { utilise: k })); }
  toast(`${(v.client && v.client.nom) || ''} : payé par TWINT${tw ? ` (relié au paiement du ${fmtDateCourt(tw.date)})` : ''}.`, 4500);
  ACTIONS.pcTwintListe();
};
