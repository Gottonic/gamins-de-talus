/* Gamins de Talus — rapprocher le relevé bancaire (BAS : export Excel « Mouvements de compte », ou CSV, ou camt.053), chaque mois.
   Le compte est le compte personnel du titulaire : seules les lignes qui concernent GDT sont montrées et gardées ;
   les autres ne sont ni affichées ni enregistrées (le fichier reste sur l'appareil, en mémoire, le temps de l'import).
   Rien n'est lié sans validation :
   - « Sûr » (coché d'office) : un versement TWINT dont le brut est exactement la somme des paiements TWINT de l'app ce jour-là ;
     un virement qui porte le numéro d'une facture ouverte et son montant exact.
   - « À vérifier » (pas coché) : un crédit du montant d'une vente ou facture ouverte, avec le nom ou le téléphone du client ;
     un débit du montant d'une dépense payée par le titulaire, à quelques jours près.
   - « Écart » : affiché avec l'explication, jamais lié tout seul.
   Une ligne liée est gardée (bq:<empreinte>) : réimporter un relevé qui chevauche le précédent ne la repropose pas.
   Versement TWINT : « Payout AAAAMMJJ Gross: X Fees: -Y » = le décompte fait la nuit du AAAAMMJJ, c.-à-d. les paiements de
   la VEILLE (vérifié sur le relevé TWINT de nov. 2026 : Payout 20261116 = les paiements du 15.11). Si la veille ne colle pas,
   on essaie le jour même puis l'avant-veille (seulement une somme exacte). Les frais sont répartis sur ces paiements
   (tw.frais, marqués fraisDe) et vont dans la dépense « Frais TWINT <mois> » (majFraisTwint). Tous les TWINT sont à GDT. */
'use strict';

const BQ = { nom: '', lignes: null, props: [], stats: null, fait: null };
const cfgBanque = () => DB.get('cfg:banque') || {};
function bqEmpreinte(l) { let h = 2166136261; const s = `${l.date}|${r2(l.montant).toFixed(2)}|${l.texte}`; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
const bqPremiere = (t) => String(t || '').split(/\n|⏎/)[0].trim();
const twDuJour = (j) => DB.all('tw:').filter((t) => t.date === j && num(t.montant) !== 0 && !(t.versement && DB.get(t.versement)));

/* ---------- Lecture du fichier (Excel BAS en plus de camt.053 et CSV, déjà lus par lireReleveBanque) ---------- */
async function bqLire(file) {
  if (/\.xlsx?$/i.test(file.name)) {
    const rows = await lireXlsx(file);
    let hi = rows.findIndex((r) => r.some((x) => /date/i.test(String(x))) && r.length >= 3); if (hi < 0) throw new Error('en-têtes introuvables');
    const h = rows[hi].map((x) => sansAccentsS(String(x))), col = (re) => h.findIndex((x) => re.test(x));
    const cD = col(/date/), cT = col(/texte|libelle|description|communication/), cC = col(/credit/), cB = col(/debit/), cM = col(/^montant|betrag|amount/);
    if (cD < 0 || (cC < 0 && cB < 0 && cM < 0)) throw new Error('colonnes date / montant introuvables');
    return rows.slice(hi + 1).map((r) => {
      const m = cM >= 0 && cC < 0 ? twNombre(r[cM]) : (twNombre(r[cC]) || 0) - Math.abs(twNombre(r[cB]) || 0);
      return { date: twDate(r[cD]), montant: r2(m), texte: cT >= 0 ? String(r[cT] || '') : '' };
    }).filter((l) => l.date && isFinite(l.montant) && l.montant);
  }
  const l = await lireReleveBanque(file); if (!l) throw new Error('un PDF ne se lit pas : exporte en Excel, CSV ou camt.053');
  return l.map((x) => ({ date: x.date, montant: x.montant, texte: [x.nom, x.texte].filter(Boolean).join('\n') }));
}

/* ---------- Analyse ---------- */
function bqAnalyser(lignes) {
  const deja = new Set(DB.all('bq:').map((x) => x.h)), vus = {}, props = [], prisF = new Set(), prisD = new Set(), prisV = new Set(); BQ.pris = new Set();
  let prives = 0, dejaN = 0;
  const facs = factures(), tit = (typeof titulaireCompte === 'function' && titulaireCompte()) || '';
  for (const l of lignes.slice().sort((a, b) => a.date.localeCompare(b.date))) {
    const b = bqEmpreinte(l); vus[b] = (vus[b] || 0) + 1; l.h = b + (vus[b] > 1 ? '-' + vus[b] : '');
    if (deja.has(l.h)) { dejaN++; continue; }
    const p = bqVersementTwint(l) || bqFacture(l, facs, prisF) || bqVenteOuverte(l, facs, prisV) || bqDepense(l, tit, prisD);
    if (p) props.push(Object.assign(p, { l })); else prives++;
  }
  /* Le dernier jour de ventes TWINT déjà versé dans ce relevé (les versements arrivent 1 à 3 jours après les ventes) */
  const twJ = lignes.map((l) => { const m = l.texte.match(/Payout\s+(\d{4})(\d{2})(\d{2})/i); return m ? addDays(`${m[1]}-${m[2]}-${m[3]}`, -1) : ''; }).filter(Boolean).sort().pop() || '';
  return { props, prives, dejaN, twJ, n: lignes.length, de: lignes.reduce((a, l) => (!a || l.date < a ? l.date : a), ''), a: lignes.reduce((a, l) => (l.date > a ? l.date : a), '') };
}
/* Versement TWINT : comparé aux paiements TWINT notés ce jour-là */
function bqVersementTwint(l) {
  const m = l.texte.match(/Payout\s+(\d{4})(\d{2})(\d{2})\s+Gross:\s*(-?[\d'.]+)\s+Fees:\s*-?([\d'.]+)/i); if (!m || l.montant <= 0) return null;
  const decompte = `${m[1]}-${m[2]}-${m[3]}`, brut = r2(num(m[4].replace(/'/g, ''))), frais = r2(num(m[5].replace(/'/g, '')));
  const somme = (j) => r2(twDuJour(j).filter((t) => !BQ.pris.has(t.key)).reduce((a, t) => a + num(t.montant), 0));
  const essais = [addDays(decompte, -1), decompte, addDays(decompte, -2)], exact = essais.find((j) => twDuJour(j).length && Math.abs(somme(j) - brut) < 0.005);
  const jour = exact || essais[0], tws = twDuJour(jour).filter((t) => !BQ.pris.has(t.key)), S = r2(tws.reduce((a, t) => a + num(t.montant), 0));
  if (exact) tws.forEach((t) => BQ.pris.add(t.key));
  const base = { type: 'twint', jour, brut, frais, tws: tws.map((t) => t.key), titre: `Versement TWINT des ventes du ${fmtDate(jour)}`, montant: l.montant };
  if (Math.abs(brut - frais - l.montant) > 0.01) return Object.assign(base, { cl: 'ecart', why: `Le versement (${chf(l.montant)}) ne fait pas brut − frais (${chf(brut)} − ${chf(frais)}).` });
  if (tws.length && Math.abs(S - brut) < 0.005) return Object.assign(base, { cl: 'sur', why: `${tws.length} paiement${tws.length > 1 ? 's' : ''} TWINT dans l'app ce jour-là = ${chf(S)} brut, exactement. Frais ${chf(frais)}.` });
  const d = r2(brut - S);
  /* Le montant qui manque est peut-être une commande « TWINT attendu » (St-Nicolas…) : on propose de la relier plutôt que d'ajouter une vente */
  const manque = tws.length ? d : brut, att = manque > 0 && typeof twintAttendus === 'function' ? twintAttendus().filter((v) => Math.abs(num(v.total) - manque) < 0.005 && String(v.date) <= jour) : [];
  if (att.length === 1) return Object.assign(base, { cl: 'verifier', manque, vers: att[0].key, why: `${tws.length ? `App : ${chf(S)}, TWINT : ${chf(brut)}. ` : ''}Les ${chf(manque)} qui manquent ont le montant de la commande de <b>${esc((att[0].client && att[0].client.nom) || '?')}</b> (TWINT attendu) : coche pour la marquer payée ce jour-là.` });
  /* Pour décider : les recettes TWINT déjà notées autour de ce jour (une clôture du self, une saisie à la main…) */
  const rec = (typeof recettesToutes === 'function' ? recettesToutes() : []).filter((r) => /twint/i.test(r.moyen || '') && r.date >= addDays(jour, -1) && r.date <= addDays(jour, 2)), recS = r2(rec.reduce((a, r) => a + num(r.montant), 0));
  const noms = [...new Set(rec.map((r) => esc(r.libelle || r.client || '')).filter(Boolean))].slice(0, 3).join(', ');
  const info = rec.length ? ` Recettes TWINT notées du ${fmtDateCourt(addDays(jour, -1))} au ${fmtDateCourt(addDays(jour, 2))} : ${chf(recS)}${noms ? ` (${noms})` : ''}.` : ` Aucune recette TWINT notée du ${fmtDateCourt(addDays(jour, -1))} au ${fmtDateCourt(addDays(jour, 2))}.`;
  const manq = tws.length ? (d > 0 ? d : 0) : brut, options = (manq > 0 && !att.length ? [['ajout', `Ajouter ${chf(manq)} aux ventes directes du ${fmtDate(jour)} (des ventes pas encore notées)`]] : []).concat([['frais', `Ces ventes sont déjà notées : relier le versement et enregistrer seulement les frais (${chf(frais)})`], ['ignorer', 'Pas pour GDT : ne plus proposer ce versement']]);
  if (!tws.length) return Object.assign(base, { cl: 'ecart', manque: brut, options, why: `Aucun paiement TWINT noté dans l'app le ${fmtDate(jour)} (TWINT : ${chf(brut)} brut).${info}${att.length > 1 ? ` ${att.length} commandes TWINT attendues ont ce montant : à relier à la main (« TWINT attendus »).` : ''}` });
  return Object.assign(base, { cl: 'ecart', manque: manq, options, why: `App : ${chf(S)} (${tws.length} paiement${tws.length > 1 ? 's' : ''} : ${tws.map((t) => money(t.montant)).join(' + ')}) · TWINT : ${chf(brut)} → ${d > 0 ? `il manque ${chf(d)} dans l'app` : `${chf(-d)} de trop dans l'app (un paiement compté deux fois, ou d'un autre jour ?)`}.${info}` });
}
/* Virement avec un numéro de facture */
function bqFacture(l, facs, pris) {
  if (l.montant <= 0) return null;
  const nums = [...new Set((l.texte.match(/GDT-\d{4}-\d{2,}/gi) || []).map((x) => x.toUpperCase()))]; if (!nums.length) return null;
  const fs = nums.map((n) => facs.find((f) => String(f.numero || '').toUpperCase() === n) || { numero: n, introuvable: true });
  const titre = `Paiement ${nums.length > 1 ? 'des factures ' + nums.join(', ') : 'de la facture ' + nums[0]}${fs[0].client ? ' · ' + fs[0].client.nom : ''}`, base = { type: 'facture', titre, facs: fs.filter((f) => f.key).map((f) => f.key), montant: l.montant };
  if (fs.some((f) => f.introuvable)) return Object.assign(base, { cl: 'ecart', why: `Facture ${fs.filter((f) => f.introuvable).map((f) => f.numero).join(', ')} introuvable dans l'app.` });
  const tot = r2(fs.reduce((a, f) => a + num(f.total), 0)), st = fs.map((f) => facStatut(f));
  if (fs.some((f) => pris.has(f.key))) return Object.assign(base, { cl: 'ecart', why: 'Cette facture est déjà liée à un autre virement de ce relevé (payée deux fois ?).' });
  if (st.some((s) => s === 'annulee')) return Object.assign(base, { cl: 'ecart', why: 'Facture annulée dans l\'app : à rembourser, ou à rétablir ?' });
  if (Math.abs(tot - l.montant) > 0.005) {
    const trop = r2(l.montant - tot);
    return Object.assign(base, { cl: 'ecart', trop, options: (trop > 0 && !st.some((s) => s === 'payee') ? [['don', `Marquer la facture payée, et les ${chf(trop)} en plus comme don / arrondi`]] : []).concat([['ignorer', 'Déjà réglé à la main : ne plus le proposer']]), why: `Reçu ${chf(l.montant)}, la facture fait ${chf(tot)} (${trop < 0 ? 'paiement partiel ? à régler à la main' : 'payé en trop : un arrondi ou un don ?'}).` });
  }
  fs.forEach((f) => pris.add(f.key));
  const dejaPayee = st.every((s) => s === 'payee');
  return Object.assign(base, { cl: 'sur', dejaPayee, why: dejaPayee ? `Déjà marquée payée dans l'app : le virement est simplement relié.` : `Numéro et montant exacts : la facture passe payée le ${fmtDate(l.date)}.` });
}
/* Un crédit sans numéro : seulement si le nom ou le téléphone d'un client y figure, et qu'il a une vente ou facture ouverte de ce montant */
function bqVenteOuverte(l, facs, pris) {
  if (l.montant <= 0) return null;
  const txt = sansAccentsS(l.texte), chiffres = l.texte.replace(/[^\d]/g, ''), mots = (s) => sansAccentsS(s).split(/[^a-z]+/).filter((x) => x.length >= 4 && !['chemin', 'route', 'marly', 'rue', 'famille', 'avenue', 'impasse'].includes(x));
  const ouvertes = facs.filter((f) => !pris.has(f.key) && f.client && f.client.id && ['ouverte', 'retard'].includes(facStatut(f)) && !f.groupe && Math.abs(num(f.total) - l.montant) < 0.005);
  const ok = ouvertes.filter((f) => { const c = DB.get(f.client.id) || {}; const tel = typeof telInternational === 'function' ? telInternational(c.telephone) : ''; return mots(displayName(c) + ' ' + (f.client.nom || '')).some((w) => new RegExp(`\\b${w}\\b`).test(txt)) || (tel && tel.length >= 9 && chiffres.includes(tel.slice(-9))); });
  if (!ok.length) return null;
  const f = ok[0]; pris.add(f.key);
  return { type: 'vente', cl: 'verifier', facs: [f.key], montant: l.montant, titre: `${f.numero ? 'Facture ' + f.numero : 'Vente du ' + fmtDate(f.date)} · ${f.client.nom}`, why: `Même montant (${chf(l.montant)}) et le nom ou le téléphone de ${esc(f.client.nom)} dans le texte, mais pas de numéro de facture${ok.length > 1 ? ` (${ok.length} ventes possibles : la plus ancienne est proposée)` : ''}.` };
}
/* Un débit du montant d'une dépense payée par le titulaire du compte, à quelques jours près */
function bqDepense(l, tit, pris) {
  if (l.montant >= 0) return null;
  const ds = depenses().filter((d) => !pris.has(d.key) && !d.rapproche && d.auto !== 'twint' && (!tit || d.par === tit) && Math.abs(num(d.montant) + l.montant) < 0.005 && jours(d.date, l.date) >= -3 && jours(d.date, l.date) <= 12)
    .sort((a, b) => Math.abs(jours(a.date, l.date)) - Math.abs(jours(b.date, l.date)));
  if (!ds.length) return null;
  const d = ds[0]; pris.add(d.key);
  return { type: 'depense', cl: 'verifier', dep: d.key, montant: l.montant, titre: `Dépense « ${d.objet} » du ${fmtDate(d.date)}`, why: `Même montant, ${jours(d.date, l.date)} jour${Math.abs(jours(d.date, l.date)) > 1 ? 's' : ''} après. Débit : « ${esc(bqPremiere(l.texte).slice(0, 60))} ».` };
}

/* ---------- Valider : seulement ce qui est coché ---------- */
function bqAppliquer(p, choix) {
  const l = p.l, tit = (typeof titulaireCompte === 'function' && titulaireCompte()) || Sync.me || '', bk = 'bq:' + l.h, rap = `${l.date} ${money(Math.abs(l.montant))}`;
  const garde = { h: l.h, date: l.date, montant: l.montant, type: p.type, le: new Date().toISOString(), par: Sync.me || '' };
  if (choix === 'ignorer') { DB.put(bk, Object.assign(garde, { type: 'ignore', quoi: p.titre })); return; } /* pas pour GDT, ou réglé à la main : plus proposé */
  if (p.type === 'twint') {
    let tws = p.tws;
    if (p.vers) {
      /* Le paiement d'une commande « TWINT attendu » */
      const v = DB.get(p.vers), tk = 'tw:twb-' + l.h;
      if (v && v.statut !== 'payee') DB.put(p.vers, Object.assign({}, v, { statut: 'payee', payeeLe: p.jour, payeePar: 'twint', encaissePar: tit, attenteTwint: false }));
      DB.put(tk, { src: 'banque', date: p.jour, montant: p.manque, utilise: p.vers, cle: 'banque-' + l.h });
      tws = tws.concat([tk]);
    } else if (choix === 'ajout' && p.manque > 0) {
      /* Le paiement manquant devient une vente directe du jour, avec son paiement TWINT */
      const rk = 'rec:twb-' + l.h, tk = 'tw:twb-' + l.h;
      DB.put(rk, { date: p.jour, montant: p.manque, moyen: 'TWINT', par: tit, client: 'Vente directe', vd: true, libelle: `Vente directe · TWINT (retrouvé sur le relevé bancaire)`, cree: new Date().toISOString(), creePar: Sync.me || '' });
      DB.put(tk, { src: 'banque', date: p.jour, montant: p.manque, utilise: rk, cle: 'banque-' + l.h });
      tws = tws.concat([tk]);
    }
    /* Les frais répartis sur les paiements du jour (au prorata), s'ils ne sont pas déjà connus par le relevé TWINT */
    const T = tws.map((k) => Object.assign({ key: k }, DB.get(k))).filter((t) => t.date), S = T.reduce((a, t) => a + num(t.montant), 0);
    let reste = p.frais;
    T.forEach((t, i) => {
      const f = i === T.length - 1 ? r2(reste) : r2((p.frais * num(t.montant)) / (S || 1)); reste = r2(reste - f);
      DB.put(t.key, Object.assign({}, DB.get(t.key), { versement: bk }, num(t.frais) > 0 ? {} : { frais: f, fraisDe: bk }));
    });
    Object.assign(garde, { jour: p.jour, brut: p.brut, frais: p.frais, tws, regle: 2 }, T.length ? {} : { fraisSeul: true });
    DB.put(bk, garde); if (typeof majFraisTwint === 'function') majFraisTwint([p.jour.slice(0, 7)]); return;
  } else if (p.type === 'facture' || p.type === 'vente') {
    if (choix === 'don' && p.trop > 0) {
      const f0 = DB.get(p.facs[0]) || {};
      DB.put('rec:bqd-' + l.h, { rapproche: rap, date: l.date, montant: p.trop, moyen: 'Virement', par: tit, client: (f0.client && f0.client.nom) || '', libelle: `Don / arrondi avec le paiement de la facture ${f0.numero || ''}`, cree: new Date().toISOString(), creePar: Sync.me || '' });
      garde.don = 'rec:bqd-' + l.h;
    }
    for (const k of p.facs) {
      const f = DB.get(k); if (!f) continue;
      const o = Object.assign({}, f, { rapproche: rap });
      if (f.statut !== 'payee') Object.assign(o, { statut: 'payee', payeeLe: l.date, payeePar: /twint/i.test(l.texte) ? 'twint' : 'virement', encaissePar: tit, attenteTwint: false });
      DB.put(k, o);
    }
    garde.facs = p.facs;
  } else if (p.type === 'depense') {
    DB.put(p.dep, Object.assign({}, DB.get(p.dep), { rapproche: rap })); garde.dep = p.dep;
  }
  DB.put(bk, garde);
}

/* ---------- Fenêtre ---------- */
/* Défaire une liaison TWINT : les paiements ne sont plus reliés au versement, les frais posés par elle sont retirés,
   un paiement ajouté par elle est supprimé, une commande marquée payée par elle redevient « TWINT attendu ». */
function bqDefaireTwint(b) {
  const bk = 'bq:' + b.h, mois = new Set(b.jour ? [String(b.jour).slice(0, 7)] : []);
  for (const t of DB.all('tw:').filter((x) => x.versement === bk)) {
    mois.add(String(t.date).slice(0, 7));
    if (String(t.key).startsWith('tw:twb-')) {
      const u = t.utilise && DB.get(t.utilise);
      if (u && String(t.utilise).startsWith('rec:twb-')) DB.del(t.utilise);
      else if (u && u.statut === 'payee' && u.payeePar === 'twint' && u.precommande) DB.put(t.utilise, Object.assign({}, u, { statut: 'ouverte', payeeLe: '', payeePar: '', attenteTwint: true }));
      DB.del(t.key); continue;
    }
    const o = Object.assign({}, t); delete o.versement;
    if (o.fraisDe === bk || (!b.regle && o.src === 'mail')) { delete o.frais; delete o.fraisDe; }
    DB.put(t.key, o);
  }
  DB.del(bk);
  if (typeof majFraisTwint === 'function' && mois.size) majFraisTwint([...mois]);
}
/* Les liaisons TWINT faites avec l'ancienne règle (jour du décompte au lieu de la veille) sont défaites : à refaire en réimportant */
function bqMigrer() {
  const vieux = DB.all('bq:').filter((b) => b.type === 'twint' && !b.regle); if (!vieux.length) return 0;
  vieux.forEach(bqDefaireTwint); return vieux.length;
}
ACTIONS.bqOuvrir = () => {
  BQ.fait = null; const n = bqMigrer();
  if (n) BQ.fait = `${n} versement${n > 1 ? 's' : ''} TWINT relié${n > 1 ? 's' : ''} avec l'ancienne règle (mauvais jour) : défait${n > 1 ? 's' : ''}. Réimporte le relevé pour les relier correctement.`;
  bqFeuille();
};
function bqFeuille() {
  const c = cfgBanque(), A = BQ.stats;
  const sec = (cl, titre, aide) => {
    const l = BQ.props.map((p, i) => [p, i]).filter(([p]) => p.cl === cl); if (!l.length) return '';
    return `<h3 class="bq-h bq-${cl}">${titre} <small class="hint">${l.length}</small></h3>${aide ? `<p class="hint">${aide}</p>` : ''}<div class="bq-l">${l.map(([p, i]) => {
      const opts = cl === 'ecart' ? p.options || [] : null, possible = cl !== 'ecart' || opts.length;
      const tete = `<span class="between"><b>${esc(p.titre)}</b><span class="num ${p.montant < 0 ? 'neg' : ''}">${chf(p.montant)}</span></span><span class="hint">${fmtDate(p.l.date)} · ${p.why}</span>`;
      if (opts && opts.length) return `<div class="bq-it bq-choix"><span class="bq-x">⚠️</span><span class="bq-t">${tete}
        <span class="bq-opts"><label><input type="radio" name="bq_${i}" value="" checked> Ne rien faire pour l'instant</label>${opts.map(([v, t]) => `<label><input type="radio" name="bq_${i}" value="${v}"> ${t}</label>`).join('')}</span></span></div>`;
      return `<label class="bq-it${possible ? '' : ' bq-info'}">${possible ? `<input type="checkbox" name="bq_${i}"${cl === 'sur' ? ' checked' : ''}>` : '<span class="bq-x">⚠️</span>'}<span class="bq-t">${tete}</span></label>`; }).join('')}</div>`;
  };
  const nCoche = BQ.props.filter((p) => p.cl === 'sur').length;
  openSheet(`${sheetHead('🏦 Relevé bancaire', c.jusquau ? `Dernier import : jusqu'au ${fmtDate(c.jusquau)}` : 'À importer chaque mois')}<div class="sbody bq">
    ${BQ.fait ? `<p class="bq-ok">✓ ${BQ.fait}</p>` : ''}
    <label class="rel-it"><span><b>${BQ.nom ? esc(BQ.nom) : 'Choisir le relevé'}</b><br><span class="hint">BAS e-banking → Mouvements de compte → exporter en Excel (ou CSV, ou camt.053). Il peut chevaucher le précédent : ce qui est déjà relié est reconnu.</span></span><span class="btn small">Choisir<input type="file" accept=".xlsx,.xls,.csv,.xml,.txt" data-bq hidden></span></label>
    <p class="hint">Les versements TWINT sont comparés aux paiements TWINT de l'app. Pour une période où ils ne sont pas tous notés (avant le 12.11.2026, avant le suivi des mails TWINT), importe d'abord le relevé TWINT de cette période : <button class="btn link small" type="button" data-act="twImport">📱 Importer le relevé TWINT</button></p>
    ${A ? `<p class="hint">Du ${fmtDate(A.de)} au ${fmtDate(A.a)} · ${A.n} lignes : <b>${BQ.props.length} concernent GDT</b>${A.dejaN ? ` · ${A.dejaN} déjà reliées avant` : ''} · ${A.prives} privées ou sans lien (ni montrées ni gardées).</p>
      <form class="form" data-form="bqValider">
        ${sec('sur', '✅ Sûrs', 'Cochés : montant exact et référence claire (numéro de facture, ou versement TWINT égal aux paiements du jour).')}
        ${sec('verifier', '🔎 À vérifier', 'Pas cochés : coche seulement si tu reconnais le paiement.')}
        ${sec('ecart', '⚠️ Écarts', 'Rien n\'est relié tout seul : choisis ce qui est juste, ou laisse pour plus tard.')}
        ${BQ.props.length ? `<div class="row-end"><button class="btn primary" type="submit">Enregistrer les liaisons cochées</button></div>` : '<p>Rien de nouveau à relier.</p>'}
      </form>` : ''}
    <p class="hint">Le fichier reste sur cet appareil et n'est pas envoyé dans l'app. Seules les lignes reliées sont gardées (date, montant, à quoi elles sont reliées).</p></div>`);
}
document.addEventListener('change', async (e) => {
  const i = e.target; if (!i.matches || !i.matches('input[data-bq]') || !i.files || !i.files[0]) return;
  const f = i.files[0];
  try { const l = await bqLire(f); BQ.nom = f.name; BQ.fait = null; const A = bqAnalyser(l); BQ.props = A.props; BQ.stats = A; }
  catch (err) { toast('Relevé illisible : ' + (err.message || err), 6000); return; }
  bqFeuille();
});
FORMS.bqValider = (v) => {
  const l = BQ.props.map((p, i) => [p, i]).filter(([, i]) => v['bq_' + i]); if (!l.length) { toast('Rien de coché.'); return; }
  const n = { twint: 0, facture: 0, vente: 0, depense: 0, ignore: 0 };
  for (const [p, i] of l) { const c = v['bq_' + i] === true ? '' : v['bq_' + i]; bqAppliquer(p, c); n[c === 'ignorer' ? 'ignore' : p.type]++; }
  const fin = BQ.stats ? BQ.stats.a : '', twJ = BQ.stats ? BQ.stats.twJ : '', cb = cfgBanque();
  if ((fin && fin > (cb.jusquau || '')) || (twJ && twJ > (cb.twintJusqu || ''))) DB.put('cfg:banque', Object.assign({}, cb, fin > (cb.jusquau || '') ? { jusquau: fin, le: new Date().toISOString() } : {}, twJ > (cb.twintJusqu || '') ? { twintJusqu: twJ } : {}));
  const faits = [n.facture + n.vente ? `${n.facture + n.vente} paiement${n.facture + n.vente > 1 ? 's' : ''} de facture ou vente` : '', n.twint ? `${n.twint} versement${n.twint > 1 ? 's' : ''} TWINT (frais enregistrés)` : '', n.depense ? `${n.depense} dépense${n.depense > 1 ? 's' : ''}` : ''].filter(Boolean);
  BQ.fait = (faits.length ? faits.join(' · ') + ' : reliés.' : '') + (n.ignore ? ` ${n.ignore} ligne${n.ignore > 1 ? 's' : ''} mise${n.ignore > 1 ? 's' : ''} de côté (plus proposée${n.ignore > 1 ? 's' : ''}).` : '');
  /* On relit l'analyse : ce qui vient d'être relié n'est plus proposé ; le reste du fichier est oublié à la fermeture */
  BQ.props = BQ.props.filter((p, i) => !v['bq_' + i] && !DB.get('bq:' + p.l.h));
  if (BQ.stats) BQ.stats.dejaN += l.length;
  bqFeuille();
};
