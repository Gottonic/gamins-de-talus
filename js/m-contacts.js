/* Gamins de Talus — contacts et prospection.
   Un prospect est un contact « en prospection » : il garde son statut, ses notes et le journal de ses appels.
   Quand il devient client, on change seulement son étape : tout son historique reste attaché. */
'use strict';

const TYPES = [
  { k: 'grossiste', label: 'Grossiste' }, { k: 'collectivite', label: 'Restauration collective' }, { k: 'pro', label: 'Restaurant & épicerie' },
  { k: 'particulier', label: 'Particulier' }, { k: 'fournisseur', label: 'Fournisseur' }, { k: 'partenaire', label: 'Partenaire' }, { k: 'autre', label: 'Autre' },
];
const TARIF_AIDE = 'Prix sur les ventes : grossiste et restauration collective = minimum de la fourchette ; restaurant et épicerie = un tiers ; les autres = maximum. Ensuite, le client garde son dernier prix.';
const typeLabel = (k) => (TYPES.find((t) => t.k === k) || { label: 'Autre' }).label;
const billName = (c) => (c.organisation || c.nom || '').trim();
const attnName = (c) => (c.organisation && c.nom ? c.nom.trim() : '');
const displayName = (c) => c.organisation || c.nom || 'Sans nom';
/* Personne de contact : prénom et nom rangés à part (prenom, nomFamille) ; c.nom garde « Prénom Nom » pour l'affichage,
   les factures (« à l'att. de ») et la recherche. Une ancienne fiche n'a que c.nom : on propose une séparation à vérifier. */
const nomComplet = (prenom, nom) => [prenom, nom].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
function devinerPrenomNom(s) { const t = String(s || '').trim().split(/\s+/).filter(Boolean); return t.length < 2 ? { prenom: '', nom: t[0] || '', devine: false } : { prenom: t[0], nom: t.slice(1).join(' '), devine: true }; }
const partiesNom = (c) => (c && (c.prenom || c.nomFamille) ? { prenom: c.prenom || '', nom: c.nomFamille || '', devine: false } : devinerPrenomNom(c && c.nom));
const byName = (a, b) => displayName(a).localeCompare(displayName(b), 'fr', { sensitivity: 'base' });
const tousContacts = () => DB.all('ct:');
const contacts = () => tousContacts().filter((c) => !c.prospect);
const prospects = () => tousContacts().filter((c) => c.prospect);
const CT = { search: '', type: '' };
const PR = { search: '', groupe: 'actifs', prio: '', categorie: '', miens: false };
/* Le contact principal d'un prospect : la personne qui a noté le premier échange (modifiable sur la fiche) */
const referentDe = (c) => { const p = c.prospection || {}; if (p.referent !== undefined) return p.referent; const e = (c.journal || []).find((x) => x.par); return e ? e.par : ''; };

/* Statuts de prospection (ceux du tableur) et leur groupe de couleur */
const STATUTS_P = [
  ['À contacter', 'afaire'], ['Appelé – pas joignable', 'relance'], ['Rappeler', 'relance'], ['Mail envoyé', 'relance'],
  ['Intéressé', 'discussion'], ['En cours', 'discussion'], ['Validé', 'valide'], ['Pas intéressé', 'clos'], ['Fermé', 'clos'],
];
const groupeStatut = (s) => (STATUTS_P.find((x) => x[0] === s) || ['', 'afaire'])[1];
const GROUPES_P = [['actifs', 'À traiter'], ['afaire', 'À contacter'], ['relance', 'À relancer'], ['discussion', 'En discussion'], ['valide', 'Validés'], ['clos', 'Clos'], ['tous', 'Tous']];
const CATEGORIES_P = ['Restauration collective', 'Restaurant', 'Épicerie', 'Magasin à la ferme', 'Plateforme / paniers', 'Grossiste', 'Réseau', 'Autre'];
const TYPE_DE_CATEGORIE = { 'Restauration collective': 'collectivite', Restaurant: 'pro', 'Épicerie': 'pro', 'Magasin à la ferme': 'pro', 'Plateforme / paniers': 'pro', Grossiste: 'grossiste', 'Réseau': 'partenaire', Autre: 'autre' };
const pStat = (c) => (c.prospection || {}).statut || 'À contacter';
const dernierContact = (c) => { const j = (c.journal || []).filter((e) => e.date).map((e) => e.date).sort(); return j[j.length - 1] || ''; };
const aRelancer = (c) => { const r = (c.prospection || {}).relanceLe; return r && r <= todayISO() && !['clos', 'valide'].includes(groupeStatut(pStat(c))); };
function pillStatut(s) { return `<span class="pill ps-${groupeStatut(s)}">${esc(s)}</span>`; }

function contactMatches(c, q) {
  if (!q) return true;
  const p = c.prospection || {};
  const hay = [c.nom, c.organisation, c.fonction, c.localite, c.npa, c.email, c.emailFacture, c.telephone, c.site, c.notes, typeLabel(c.type), p.categorie, p.lieu, p.pourquoi, p.statut, ...(c.journal || []).map((e) => e.note)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
function liveSearch(id, setter) {
  const s = $(id); if (!s) return;
  s.addEventListener('input', () => { setter(s.value); const pos = s.selectionStart; render(); const n = $(id); n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) { /* */ } });
}

/* Contacts = Mails + Contacts (deux modules, une seule tuile et les mêmes onglets) ; la prospection est dans Ventes */
function relationsTabs(cur) {
  const nm = typeof mailsATraiter === 'function' ? mailsATraiter().length : 0;
  return `<nav class="subtabs" aria-label="Sections"><a href="#/mails" class="${cur === 'mails' ? 'on' : ''}${nm ? ' fort' : ''}"${cur === 'mails' ? ' aria-current="page"' : ''}>Mails${nm ? ' · ' + nm + ' à traiter' : ''}</a><a href="#/contacts" class="${cur === 'contacts' ? 'on' : ''}"${cur === 'contacts' ? ' aria-current="page"' : ''}>Contacts</a></nav>`;
}
const SOUS_PROSPECTION = ['prospection', 'prospect', 'convertir', 'pmodifier'];
const ongletProspection = () => { const np = prospects().filter((c) => !['clos', 'valide'].includes(groupeStatut(pStat(c)))).length, nRel = prospects().filter(aRelancer).length; return ['prospection', `Prospection${nRel ? ' · ' + nRel + ' à relancer' : np ? ' · ' + np : ''}`, nRel > 0]; };
MODULES.contacts = {
  titre: 'Mails et contacts',
  tuile() {
    const n = contacts().length;
    return { line: `${n} contact${n > 1 ? 's' : ''}` };
  },
  render(sub, id) {
    /* La prospection a déménagé dans Ventes : les anciennes adresses y mènent */
    if (sub === 'modifier' && (DB.get(id) || {}).prospect) sub = 'pmodifier';
    if (SOUS_PROSPECTION.includes(sub)) { setTimeout(() => location.replace(`#/factures/${sub}${id ? '/' + encodeURIComponent(id) : ''}`), 0); return ''; }
    return relationsTabs('contacts') + renderContacts(sub, id);
  },
  after(sub) { afterContactsProspection(sub); },
  /* Ouvrir ou fermer une fiche garde la liste là où on l'avait fait défiler */
  garderDefilement() { return true; },
};

function afterContactsProspection(sub) {
  liveSearch('ct-search', (v) => { CT.search = v; });
  liveSearch('pr-search', (v) => { PR.search = v; });
  const cat = $('pr-cat'); if (cat) cat.addEventListener('change', () => { PR.categorie = cat.value; render(); });
  const pb = $('pitchbox'); if (pb) pb.addEventListener('toggle', () => { ls.set('gdt-pitch-ouvert', pb.open ? '1' : '0'); const h = pb.querySelector('summary .hint'); if (h) h.textContent = pb.open ? 'fermer' : 'ouvrir'; });
  /* Sur téléphone, la fiche s'ouvre devant la liste (voir ctDroite) */
}

/* ================= Clients et contacts ================= */
function renderContacts(sub, id) {
  const all = contacts().sort((a, b) => (b.favori ? 1 : 0) - (a.favori ? 1 : 0) || byName(a, b));
  const counts = {}; for (const c of all) counts[c.type || 'autre'] = (counts[c.type || 'autre'] || 0) + 1;
  const shown = all.filter((c) => (!CT.type || (CT.type === 'favoris' ? c.favori : (c.type || 'autre') === CT.type)) && contactMatches(c, CT.search));
  const nFav = all.filter((c) => c.favori).length;
  const chips = [`<button class="chip${!CT.type ? ' on' : ''}" type="button" data-act="ctType" data-t="">Tous<span class="n">${all.length}</span></button>`, nFav ? `<button class="chip${CT.type === 'favoris' ? ' on' : ''}" type="button" data-act="ctType" data-t="favoris">★ Favoris<span class="n">${nFav}</span></button>` : '']
    .concat(TYPES.filter((t) => counts[t.k]).map((t) => `<button class="chip${CT.type === t.k ? ' on' : ''}" type="button" data-act="ctType" data-t="${t.k}">${t.label}<span class="n">${counts[t.k]}</span></button>`)).join('');
  const list = !all.length ? '<p class="empty">Pas encore de contact. Ajoute-les avec « + Nouveau », ou fais passer un prospect en client depuis la Prospection.</p>'
    : !shown.length ? '<p class="empty">Aucun contact ne correspond.</p>'
    : shown.map((c) => {
      const subl = [c.organisation && c.nom ? c.nom : '', c.fonction, c.localite].filter(Boolean).join(' · ');
      return `<a class="item${c.key === id ? ' sel' : ''}" href="#/contacts/voir/${encodeURIComponent(c.key)}"><button type="button" class="star${c.favori ? ' on' : ''}" data-act="ctFavori" data-key="${esc(c.key)}" aria-label="${c.favori ? 'Retirer des favoris' : 'Ajouter aux favoris'}" title="Favori">${c.favori ? '★' : '☆'}</button><span class="who"><strong>${esc(displayName(c))}</strong>${subl ? `<span class="meta">${esc(subl)}</span>` : ''}</span><span class="tpill">${esc(typeLabel(c.type))}</span></a>`;
    }).join('');
  let right = '';
  if (sub === 'nouveau') right = contactForm(null);
  else if (sub === 'modifier' && DB.get(id)) right = contactForm(Object.assign({ key: id }, DB.get(id)));
  else if (sub === 'voir' && DB.get(id)) right = contactFiche(Object.assign({ key: id }, DB.get(id)));
  else if (all.length) right = '<div class="panel"><p class="hint">Choisis un contact pour voir sa fiche, ses factures et le facturer.</p></div>';
  const ouvert = sub === 'nouveau' || (['modifier', 'voir'].includes(sub) && !!DB.get(id));
  return `<div class="split"><div class="panel">
      <div class="between"><h2>Clients et contacts</h2><a class="btn primary small" href="#/contacts/nouveau">+ Nouveau</a></div>
      ${fld('ct-search', 'Rechercher', `<input id="ct-search" type="search" value="${esc(CT.search)}" placeholder="Nom, organisation, localité, téléphone, note…" autocomplete="off">`)}
      <div class="chips">${chips}</div><div class="items">${list}</div></div>
    ${ctDroite(right, ouvert, '#/contacts')}</div>`;
}
/* La fiche (à droite sur ordinateur) : sur téléphone, elle s'ouvre devant la liste, comme une fenêtre */
function ctDroite(right, ouvert, retour) {
  return ouvert ? `<div id="ct-right" class="ct-ouvert" data-retour="${esc(retour)}"><div class="ct-fen"><div class="ct-fen-h"><a class="xbtn" href="${esc(retour)}">Fermer</a></div>${right}</div></div>` : `<div id="ct-right">${right}</div>`;
}
document.addEventListener('click', (e) => { const r = e.target.id === 'ct-right' && e.target.classList.contains('ct-ouvert') ? e.target : null; if (r) go(r.dataset.retour); });
document.addEventListener('keydown', (e) => { if (e.key !== 'Escape' || !$('scrim').hidden) return; const r = document.querySelector('#ct-right.ct-ouvert'); if (r && innerWidth <= 900) go(r.dataset.retour); });
ACTIONS.ctType = (el) => { CT.type = el.dataset.t; render(); };
ACTIONS.ctFavori = (el) => { const c = DB.get(el.dataset.key); if (c) DB.put(el.dataset.key, Object.assign({}, c, { favori: !c.favori })); };

/* Les moyens de communication préférés du contact (fiche) : cochés dans le formulaire, avec un lien direct */
const CANAUX = [['sms', '💬 SMS'], ['whatsapp', '🟢 WhatsApp'], ['signal', '🔵 Signal'], ['appel', '📞 Appel'], ['mail', '✉️ Mail'], ['courrier', '📮 Courrier']];
function telInternational(t) { let d = String(t || '').replace(/[^+\d]/g, ''); if (!d) return ''; if (d.startsWith('+')) d = d.slice(1); else if (d.startsWith('00')) d = d.slice(2); else if (d.startsWith('0')) d = '41' + d.slice(1); return d; }
function canauxHtml(c) {
  const l = (c.canaux || []).filter((k) => CANAUX.some(([x]) => x === k)); if (!l.length) return '';
  const tel = telInternational(c.telephone);
  const lien = (k) => k === 'sms' && tel ? `sms:+${tel}` : k === 'whatsapp' && tel ? `https://wa.me/${tel}` : k === 'signal' && tel ? `https://signal.me/#p/+${tel}` : k === 'appel' && tel ? `tel:+${tel}` : k === 'mail' && c.email ? `mailto:${c.email}` : '';
  return `<dt>Préfère</dt><dd class="ct-canaux">${l.map((k) => { const t = CANAUX.find(([x]) => x === k)[1], h = lien(k); return h ? `<a class="tpill" href="${esc(h)}"${/^https/.test(h) ? ' target="_blank" rel="noopener"' : ''}>${t}</a>` : `<span class="tpill">${t}</span>`; }).join(' ')}</dd>`;
}
const canauxCourt = (c) => (c && (c.canaux || []).length ? (c.canaux || []).map((k) => (CANAUX.find(([x]) => x === k) || ['', ''])[1].split(' ')[0]).join('') : '');
function lignesContact(c) {
  const copy = (v, what) => v ? `<span>${esc(v)}</span><button class="copy" type="button" data-act="copy" data-v="${esc(v)}" aria-label="Copier ${what}">Copier</button>` : '<span class="meta">—</span>';
  const addr = [street(c), place(c)].filter(Boolean).join(', ') || (c.prospection || {}).adresseTexte || '';
  const tel = String(c.telephone || '').match(/\+?\d[\d\s]{7,}\d/);
  const site = c.site ? (/^https?:/.test(c.site) ? c.site : 'https://' + c.site) : '';
  return `<dl class="dl">
    ${c.organisation && c.nom ? `<dt>Personne</dt><dd>${esc(c.nom)}</dd>` : ''}
    ${c.fonction ? `<dt>Fonction</dt><dd>${esc(c.fonction)}</dd>` : ''}
    <dt>Téléphone</dt><dd>${copy(c.telephone, 'le téléphone')}${tel ? ` <a class="copy" href="tel:${esc(tel[0].replace(/[^+\d]/g, ''))}">Appeler</a>` : ''}</dd>
    <dt>E-mail</dt><dd>${copy(c.email, "l'e-mail")}</dd>
    ${c.emailFacture ? `<dt>Factures à</dt><dd>${copy(c.emailFacture, "l'e-mail des factures")}</dd>` : ''}
    ${canauxHtml(c)}
    ${site ? `<dt>Site</dt><dd><a href="${esc(site)}" target="_blank" rel="noopener">${esc(c.site.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a></dd>` : ''}
    <dt>Adresse</dt><dd>${addr ? copy(addr, "l'adresse") : '<span class="meta">À compléter</span>'}</dd>
  </dl>`;
}
function journalHtml(c) {
  const j = (c.journal || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  if (!j.length) return '<p class="hint">Aucun échange noté.</p>';
  return `<div class="journal">${j.map((e) => `<div class="jl"><div class="between"><span class="hint">${e.date ? fmtDate(e.date) : 'sans date'}${e.par ? ' · ' + esc(nomDe(e.par)) : ''}${e.source ? ' · ' + esc(e.source) : ''}</span>${e.statut ? pillStatut(e.statut) : ''}</div>${e.note ? `<p>${esc(e.note)}</p>` : ''}</div>`).join('')}</div>`;
}
function contactFiche(c) {
  const invs = factures().filter((f) => f.client && f.client.id === c.key).sort((a, b) => String(b.date).localeCompare(a.date));
  const recs = DB.all('rec:').filter((r) => r.contactId === c.key);
  const billed = invs.filter((i) => i.statut !== 'annulee').reduce((a, i) => a + i.total, 0);
  const open = invs.filter((i) => ['ouverte', 'retard'].includes(facStatut(i))).reduce((a, i) => a + i.total, 0);
  return `<div class="panel">
    <div class="between"><div><h2>${esc(displayName(c))}</h2><span class="tpill">${esc(typeLabel(c.type))}</span>${c.factureMois ? ' <span class="tpill">🗓 facturé chaque mois</span>' : ''}${c.modeleMail && (c.modeleMail.texte || c.modeleMail.objet) ? ' <span class="tpill">✉️ modèle de mail</span>' : ''}${c.devenuClientLe ? ` <span class="hint">client depuis le ${fmtDate(c.devenuClientLe)}</span>` : ''}</div>
      <div class="row"><a class="btn primary" href="#/factures/nouvelle/${encodeURIComponent(c.key)}">Facturer</a><a class="btn" href="#/contacts/modifier/${encodeURIComponent(c.key)}">Modifier</a></div></div>
    ${typeof pcSansAdressePour === 'function' && pcSansAdressePour(c.key) ? `<p class="pc-alerte">🎁 Précommande à livrer : il manque l'adresse. <a href="#/contacts/modifier/${encodeURIComponent(c.key)}">Compléter</a></p>` : ''}
    ${lignesContact(c)}
    ${c.notes ? `<div><h3>Notes</h3><div class="notes">${esc(c.notes)}</div></div>` : ''}
    <div><h3>Factures</h3>${invs.length ? `<p class="hint">Facturé : <span class="num">${chf(billed)}</span>${open ? ` · à encaisser : <span class="num">${chf(open)}</span>` : ''}</p>
      <div class="table-wrap"><table class="list"><tbody>${invs.map((i) => `<tr class="click" data-act="go" data-href="#/factures/voir/${encodeURIComponent(i.key)}"><td class="num">${esc(i.numero || i.blNumero || 'Vente')}</td><td class="num">${fmtDate(i.date)}</td><td class="r num">${money(i.total)}</td><td><span class="pill ${facStatut(i)}">${esc(facLabel(i))}</span></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="hint">Aucune facture pour ce contact.</p>'}</div>
    ${recs.length ? `<div><h3>Ventes directes</h3><div class="items">${recs.map((r) => `<div class="item" style="cursor:default"><span class="who"><span>${fmtDate(r.date)} · ${esc(r.moyen || '')}</span></span><span class="amt">${chf(r.montant)}</span></div>`).join('')}</div></div>` : ''}
    ${(c.journal || []).length ? `<details class="fold"><summary>Historique de prospection (${c.journal.length})</summary>${(c.prospection || {}).pourquoi ? `<p class="hint">${esc(c.prospection.pourquoi)}</p>` : ''}${journalHtml(c)}</details>` : ''}
    <div class="row-end"><button class="btn small" type="button" data-act="ctVersProspect" data-key="${esc(c.key)}">Remettre en prospection</button><button class="btn danger small" type="button" data-act="ctDel" data-key="${esc(c.key)}">Supprimer ce contact</button></div>
  </div>`;
}
function contactForm(c, prospect) {
  const k = c ? c.key : '';
  c = c || { type: CT.type || 'pro', prospect: !!prospect, prospection: prospect ? { statut: 'À contacter', priorite: 2, categorie: 'Restaurant' } : undefined };
  const p = c.prospection || {}, isP = !!c.prospect;
  const back = k ? (isP ? '#/factures/prospect/' : '#/contacts/voir/') + encodeURIComponent(k) : isP ? '#/factures/prospection' : '#/contacts';
  const pn = partiesNom(c);
  return `<form class="panel form" data-form="contact"><input type="hidden" name="key" value="${esc(k)}"><input type="hidden" name="prospect" value="${isP ? '1' : ''}">
    <h2>${k ? 'Modifier ' + esc(displayName(c)) : isP ? 'Nouveau prospect' : 'Nouveau contact'}</h2>
    <div class="grid2">
      ${inp('ct-organisation', 'Établissement / organisation', c.organisation, { name: 'organisation', attrs: { maxlength: 90 } })}
      ${inp('ct-fonction', 'Fonction', c.fonction, { name: 'fonction', attrs: { maxlength: 70, placeholder: 'ex. resp. achats, chef' } })}
      ${inp('ct-prenom', 'Prénom', pn.prenom, { name: 'prenom', attrs: { maxlength: 40, autocomplete: 'off' } })}
      ${inp('ct-nomf', 'Nom', pn.nom, { name: 'nomFamille', attrs: { maxlength: 50, autocomplete: 'off' } })}
    </div>
    ${pn.devine ? `<p class="hint">⚠️ Fiche d'avant : « ${esc(c.nom)} » a été séparé automatiquement. Vérifie le prénom et le nom (inverse-les si besoin).</p>` : ''}
    <div class="grid2">
      ${isP ? sel('ct-pcat', 'Catégorie', p.categorie || 'Autre', CATEGORIES_P.map((x) => [x, x]), { name: 'categorie' }) : sel('ct-type', 'Type', c.type || 'autre', TYPES.map((t) => [t.k, t.label]), { name: 'type', sub: TARIF_AIDE })}
      ${inp('ct-telephone', 'Téléphone', c.telephone, { name: 'telephone', type: 'tel', attrs: { maxlength: 90 } })}
      ${inp('ct-email', 'E-mail', c.email, { name: 'email', attrs: { maxlength: 160 } })}
      ${isP ? '' : inp('ct-emailf', 'E-mail pour les factures', c.emailFacture, { name: 'emailFacture', type: 'email', attrs: { maxlength: 160, placeholder: 'si différent (compta…)' } })}
      ${inp('ct-site', 'Site internet', c.site, { name: 'site', attrs: { maxlength: 120 } })}
    </div>
    <div class="grid2">
      ${inp('ct-rue', 'Rue', c.rue, { name: 'rue', attrs: { maxlength: 70 } })}${inp('ct-numero', 'N°', c.numero, { name: 'numero', attrs: { maxlength: 16 } })}
      ${inp('ct-npa', 'NPA', c.npa, { name: 'npa', attrs: { maxlength: 16 } })}${inp('ct-localite', 'Localité', c.localite, { name: 'localite', attrs: { maxlength: 35 } })}
    </div>
    <div class="field"><span class="flabel">Moyens de contact préférés</span><div class="row" style="flex-wrap:wrap;gap:6px 14px">${CANAUX.map(([k, l]) => `<label class="row" style="font-size:14px"><input type="checkbox" name="canal_${k}"${(c.canaux || []).includes(k) ? ' checked' : ''}> ${l}</label>`).join('')}</div></div>
    ${isP ? `<div class="grid2">${sel('ct-prio', 'Priorité', String(p.priorite || 2), [['1', '1 · en premier'], ['2', '2'], ['3', '3 · plus tard']], { name: 'priorite' })}${inp('ct-lieu', 'Lieu', p.lieu, { name: 'lieu' })}</div>
      ${inp('ct-horaires', "Horaires d'appel", p.horaires, { name: 'horaires' })}
      ${txt('ct-pourquoi', 'Pourquoi eux', p.pourquoi, { name: 'pourquoi', rows: 2 })}` : '<p class="hint">Pour une facture par virement, NPA et localité sont obligatoires. La facture est au nom de l\'organisation, « à l\'att. de » la personne.</p>'}
    ${isP ? '' : `<label class="row" style="font-size:14px"><input type="checkbox" name="factureMois"${c.factureMois ? ' checked' : ''}> 🗓 Facturé chaque mois <span class="hint">(ses ventes sans facture, à payer plus tard ; un rappel en début de mois pour la facture du mois)</span></label>`}
    ${isP ? '' : `<details class="ct-modele"${c.modeleMail && c.modeleMail.texte ? ' open' : ''}><summary>✉️ Modèle de mail pour ses factures</summary>
      ${inp('ct-mo', 'Objet', (c.modeleMail || {}).objet || '', { name: 'modeleObjet', attrs: { placeholder: 'Facture {numero} – Gamins de Talus' } })}
      ${txt('ct-mt', 'Message', (c.modeleMail || {}).texte || '', { name: 'modeleTexte', rows: 8 })}
      <p class="hint">Ce qui change tout seul : {mois} (« novembre »), {Mois} (« Novembre »), {annee}, {echeance}, {numero}, {total}, {date}. Vide : le texte habituel. Plus simple : écris le mail une fois à l'envoi et touche « Garder ce texte comme modèle ».</p></details>`}
    ${txt('ct-notes', 'Notes', c.notes, { name: 'notes' })}
    <div class="row-end"><a class="btn" href="${back}">Annuler</a><button class="btn primary" type="submit">${k ? 'Enregistrer' : 'Ajouter'}</button></div>
  </form>`;
}
FORMS.contact = (v) => {
  v.nom = nomComplet(v.prenom, v.nomFamille);
  if (!v.nom && !v.organisation) { toast('Donne au moins un nom ou un établissement.'); return; }
  const k = v.key || 'ct:' + uid('c'), old = DB.get(k) || { cree: new Date().toISOString() };
  const o = Object.assign({}, old); for (const f of ['prenom', 'nomFamille', 'nom', 'organisation', 'fonction', 'telephone', 'email', 'site', 'rue', 'numero', 'npa', 'localite', 'notes']) o[f] = v[f] || '';
  if (v.emailFacture != null) o.emailFacture = String(v.emailFacture).trim();
  if (v.modeleTexte != null) { const mo = String(v.modeleObjet || '').trim(), mt = String(v.modeleTexte || '').trim(); if (mo || mt) o.modeleMail = { objet: mo, texte: mt }; else delete o.modeleMail; }
  o.canaux = CANAUX.map(([x]) => x).filter((x) => v['canal_' + x]);
  if (!v.prospect) o.factureMois = !!v.factureMois;
  if (v.prospect) {
    o.prospect = true;
    o.prospection = Object.assign({ statut: 'À contacter' }, old.prospection || {}, { categorie: v.categorie, priorite: Number(v.priorite) || 2, lieu: v.lieu, horaires: v.horaires, pourquoi: v.pourquoi });
    o.type = TYPE_DE_CATEGORIE[v.categorie] || 'autre';
  } else o.type = v.type || 'autre';
  DB.put(k, o); toast(v.key ? 'Fiche mise à jour.' : `${displayName(o)} ajouté.`);
  go((o.prospect ? '#/factures/prospect/' : '#/contacts/voir/') + encodeURIComponent(k));
};
ACTIONS.ctDel = (el) => { const c = DB.get(el.dataset.key); confirmSheet('Supprimer ' + displayName(c) + ' ?', 'Ses factures restent intactes. La fiche reste récupérable dans la corbeille (Réglages → Données).', 'ctDelOk', 'Supprimer', { key: el.dataset.key }); };
ACTIONS.ctDelOk = (el) => { const c = DB.get(el.dataset.key); DB.del(el.dataset.key); closeSheet(); toast('Supprimé.'); go(c && c.prospect ? '#/factures/prospection' : '#/contacts'); };
ACTIONS.copy = async (el) => { try { await navigator.clipboard.writeText(el.dataset.v); toast('Copié.'); } catch (e) { toast('Copie impossible : sélectionne le texte à la main.'); } };
ACTIONS.ctVersProspect = (el) => {
  const c = DB.get(el.dataset.key); if (!c) return;
  const j = (c.journal || []).concat([{ date: todayISO(), par: Sync.me || '', statut: 'En cours', note: 'Remis en prospection.' }]);
  DB.put(el.dataset.key, Object.assign({}, c, { prospect: true, journal: j, prospection: Object.assign({ categorie: 'Autre', priorite: 2 }, c.prospection || {}, { statut: 'En cours' }) }));
  go('#/factures/prospect/' + encodeURIComponent(el.dataset.key));
};

/* ================= Prospection ================= */
function renderProspection(sub, id) {
  const all = prospects();
  const g = (c) => groupeStatut(pStat(c));
  const cnt = { afaire: 0, relance: 0, discussion: 0, valide: 0, clos: 0 }; all.forEach((c) => { cnt[g(c)]++; });
  const dus = all.filter(aRelancer);
  const filtre = (c) => {
    if (PR.groupe === 'actifs') { if (['clos', 'valide'].includes(g(c))) return false; }
    else if (PR.groupe !== 'tous' && g(c) !== PR.groupe) return false;
    if (PR.prio && String((c.prospection || {}).priorite) !== PR.prio) return false;
    if (PR.categorie && (c.prospection || {}).categorie !== PR.categorie) return false;
    if (PR.miens && referentDe(c) !== Sync.me) return false;
    return contactMatches(c, PR.search);
  };
  const ordre = { relance: 0, discussion: 1, afaire: 2, valide: 3, clos: 4 };
  const shown = all.filter(filtre).sort((a, b) => (aRelancer(b) ? 1 : 0) - (aRelancer(a) ? 1 : 0) || ((a.prospection || {}).priorite || 9) - ((b.prospection || {}).priorite || 9) || ordre[g(a)] - ordre[g(b)] || byName(a, b));
  const nGroupe = (k) => k === 'actifs' ? all.filter((c) => !['clos', 'valide'].includes(g(c))).length : k === 'tous' ? all.length : cnt[k];
  const chips = GROUPES_P.map(([k, l]) => `<button class="chip${PR.groupe === k ? ' on' : ''}" type="button" data-act="prGroupe" data-k="${k}">${l}<span class="n">${nGroupe(k)}</span></button>`).join('');
  const prios = ['1', '2', '3'].map((x) => `<button class="chip${PR.prio === x ? ' on' : ''}" type="button" data-act="prPrio" data-k="${x}">Priorité ${x}</button>`).join('')
    + (Sync.me ? `<button class="chip${PR.miens ? ' on' : ''}" type="button" data-act="prMiens">👤 Les miens<span class="n">${all.filter((c) => referentDe(c) === Sync.me).length}</span></button>` : '');
  const cats = [...new Set(all.map((c) => (c.prospection || {}).categorie).filter(Boolean))].sort();
  const list = !all.length ? '<p class="empty">Aucun prospect. Ajoute-en avec « + Prospect », ou importe le fichier de prospection (Réglages → Données).</p>'
    : !shown.length ? '<p class="empty">Aucun prospect ne correspond à ces filtres.</p>'
    : shown.map((c) => {
      const p = c.prospection || {}, last = dernierContact(c);
      return `<a class="item prow${c.key === id ? ' sel' : ''}${aRelancer(c) ? ' due' : ''}" href="#/factures/prospect/${encodeURIComponent(c.key)}">
        <span class="prio p${p.priorite || 0}" title="Priorité ${p.priorite || '—'}">${p.priorite || '·'}</span>
        <span class="who"><strong>${esc(displayName(c))}</strong><span class="meta">${[referentDe(c) ? `<span class="ref${referentDe(c) === Sync.me ? ' moi' : ''}">👤 ${esc(referentDe(c) === Sync.me ? 'Toi' : nomDe(referentDe(c)))}</span>` : '', esc([p.categorie, p.lieu || c.localite].filter(Boolean).join(' · ')), aRelancer(c) ? `<b class="err">à relancer (${fmtDateCourt(p.relanceLe)})</b>` : last ? `dernier échange ${fmtDateCourt(last)}` : ''].filter(Boolean).join(' · ')}</span></span>
        ${pillStatut(pStat(c))}</a>`;
    }).join('');
  let right = '';
  if (sub === 'prospect' && id === 'nouveau') right = contactForm(null, true);
  else if (sub === 'prospect' && DB.get(id)) right = ficheProspect(Object.assign({ key: id }, DB.get(id)));
  else if (sub === 'convertir' && DB.get(id)) right = formConversion(Object.assign({ key: id }, DB.get(id)));
  else if (sub === 'modifier' && DB.get(id)) right = contactForm(Object.assign({ key: id }, DB.get(id)));
  else right = '<div class="panel"><p class="hint">Choisis un prospect pour voir sa fiche et noter un appel.</p></div>';
  const ouvert = (sub === 'prospect' && (id === 'nouveau' || !!DB.get(id))) || (['convertir', 'modifier'].includes(sub) && !!DB.get(id));
  return `${pitchBox()}
    <div class="split wide-left"><div class="panel">
      <div class="between"><h2>Prospection</h2><a class="btn primary small" href="#/factures/prospect/nouveau">+ Prospect</a></div>
      <div class="grid2">${fld('pr-search', 'Rechercher', `<input id="pr-search" type="search" value="${esc(PR.search)}" placeholder="Nom, lieu, note…" autocomplete="off">`)}
        ${sel('pr-cat', 'Catégorie', PR.categorie, [['', 'Toutes']].concat(cats.map((x) => [x, x])))}</div>
      <div class="chips">${chips}</div><div class="chips">${prios}</div>
      <div class="items">${list}</div></div>
      ${ctDroite(right, ouvert, '#/factures/prospection')}</div>`;
}
ACTIONS.prGroupe = (el) => { PR.groupe = el.dataset.k; render(); };
ACTIONS.prMiens = () => { PR.miens = !PR.miens; render(); };
ACTIONS.prReferent = (el) => { const c = DB.get(el.dataset.key); if (!c) return; DB.put(el.dataset.key, Object.assign({}, c, { prospection: Object.assign({}, c.prospection || {}, { referent: el.dataset.p }) })); toast(el.dataset.p ? `Contact principal : ${nomDe(el.dataset.p)}.` : 'Plus de contact principal.'); };
ACTIONS.prPrio = (el) => { PR.prio = PR.prio === el.dataset.k ? '' : el.dataset.k; render(); };

/* Le dernier échange du journal, affiché en haut de la fiche */
function dernierEchange(c) {
  const j = (c.journal || []).map((e, i) => [e, i]).sort((a, b) => String(b[0].date || '').localeCompare(String(a[0].date || '')) || b[1] - a[1]);
  if (!j.length) return '<div class="lastj vide"><span class="hint">Aucun échange noté pour l\'instant.</span></div>';
  const e = j[0][0];
  return `<div class="lastj"><div class="between"><span class="hint"><b>Dernier échange</b> · ${e.date ? fmtDate(e.date) : 'sans date'}${e.par ? ' · ' + esc(nomDe(e.par)) : ''}</span>${e.statut ? pillStatut(e.statut) : ''}</div>${e.note ? `<p>${esc(e.note)}</p>` : ''}</div>`;
}
function ficheProspect(c) {
  const p = c.prospection || {}, st = pStat(c), g = groupeStatut(st);
  return `<div class="panel">
    <div class="between"><div><h2>${esc(displayName(c))}</h2><div class="row">${pillStatut(st)}<span class="tpill">${esc(p.categorie || '—')}</span>${p.priorite ? `<span class="tpill">Priorité ${p.priorite}</span>` : ''}</div></div>
      <div class="row"><a class="btn primary" href="#/factures/convertir/${encodeURIComponent(c.key)}">Devenir client</a><a class="btn" href="#/factures/pmodifier/${encodeURIComponent(c.key)}">Modifier</a></div></div>
    <div class="row ref-choix"><span class="hint">Contact principal :</span>${personnes().map((x) => `<button type="button" class="chip${referentDe(c) === x.k ? ' on' : ''}" data-act="prReferent" data-key="${esc(c.key)}" data-p="${referentDe(c) === x.k ? '' : esc(x.k)}">${esc(x.k === Sync.me ? 'Moi' : x.nom)}</button>`).join('')}${referentDe(c) ? '' : '<span class="hint">personne (le premier qui note un échange)</span>'}</div>
    ${dernierEchange(c)}
    ${prixPourProspect(c)}
    ${p.horaires ? `<div class="banner callhours"><span><b>Quand appeler :</b> ${esc(p.horaires)}</span></div>` : ''}
    ${lignesContact(c)}
    ${p.pourquoi ? `<div><h3>Pourquoi eux</h3><p class="hint" style="color:var(--ink)">${esc(p.pourquoi)}</p></div>` : ''}
    ${c.notes ? `<div><h3>Notes</h3><div class="notes">${esc(c.notes)}</div></div>` : ''}
    <form class="callbox form" data-form="appel"><input type="hidden" name="key" value="${esc(c.key)}">
      <h3>Noter un appel ou un échange</h3>
      <div class="seg">${STATUTS_P.map(([s, gg]) => `<label class="ps-${gg}"><input type="radio" name="statut" value="${esc(s)}"${s === st ? ' checked' : ''}> ${esc(s)}</label>`).join('')}</div>
      ${txt('ap-note', 'Ce qui a été dit', '', { name: 'note', rows: 3 })}
      <div class="grid2">${inp('ap-date', 'Date', todayISO(), { name: 'date', type: 'date' })}${inp('ap-rel', 'Relancer le', p.relanceLe || '', { name: 'relanceLe', type: 'date', sub: 'Apparaît sur l\'accueil et dans le calendrier.' })}</div>
      <div class="row-end"><button class="btn primary" type="submit">Enregistrer l'échange</button></div>
    </form>
    <div><h3>Journal</h3>${journalHtml(c)}</div>
    ${p.source ? `<p class="hint">Source : <a href="${esc(p.source)}" target="_blank" rel="noopener">${esc(p.source.replace(/^https?:\/\/(www\.)?/, '').slice(0, 50))}</a></p>` : ''}
    <div class="row-end">${g !== 'clos' ? `<button class="btn small" type="button" data-act="prClore" data-key="${esc(c.key)}">Pas intéressé</button>` : ''}<button class="btn danger small" type="button" data-act="ctDel" data-key="${esc(c.key)}">Supprimer</button></div>
  </div>`;
}
FORMS.appel = (v) => {
  const c = DB.get(v.key); if (!c) return;
  const e = { date: v.date || todayISO(), par: Sync.me || '', statut: v.statut, note: v.note };
  const j = (c.journal || []).concat([e]);
  const relance = groupeStatut(v.statut) === 'clos' ? '' : v.relanceLe;
  const ref = referentDe(c) || Sync.me || '';
  DB.put(v.key, Object.assign({}, c, { journal: j, prospection: Object.assign({}, c.prospection || {}, { statut: v.statut, relanceLe: relance, referent: ref }) }));
  toast('Échange noté.' + (groupeStatut(v.statut) === 'valide' ? ' Tu peux maintenant le passer en client.' : ''), 4000);
  render();
};
ACTIONS.prClore = (el) => {
  const c = DB.get(el.dataset.key); if (!c) return;
  DB.put(el.dataset.key, Object.assign({}, c, { journal: (c.journal || []).concat([{ date: todayISO(), par: Sync.me || '', statut: 'Pas intéressé', note: '' }]), prospection: Object.assign({}, c.prospection || {}, { statut: 'Pas intéressé', relanceLe: '' }) }));
  toast('Marqué « pas intéressé ».');
};

/* ---------- Passage en client ---------- */
function formConversion(c) {
  const p = c.prospection || {};
  return `<form class="panel form" data-form="convertir"><input type="hidden" name="key" value="${esc(c.key)}">
    <h2>${esc(displayName(c))} devient client</h2>
    <p class="hint">Sa fiche passe dans « Clients et contacts », avec tout son journal d'appels. Vérifie le type (il fixe les prix sur les factures) et l'adresse (nécessaire pour une facture QR).</p>
    ${sel('cv-type', 'Type de client', c.type || TYPE_DE_CATEGORIE[p.categorie] || 'pro', TYPES.map((t) => [t.k, t.label]), { name: 'type', sub: TARIF_AIDE })}
    <div class="grid2">
      ${inp('cv-org', 'Nom sur la facture', c.organisation || c.nom, { name: 'organisation' })}<span></span>
      ${inp('cv-prenom', "À l'attention de : prénom", c.organisation ? partiesNom(c).prenom : '', { name: 'prenom' })}${inp('cv-nomf', 'Nom', c.organisation ? partiesNom(c).nom : '', { name: 'nomFamille' })}
      ${inp('cv-rue', 'Rue', c.rue, { name: 'rue' })}${inp('cv-num', 'N°', c.numero, { name: 'numero' })}
      ${inp('cv-npa', 'NPA', c.npa, { name: 'npa' })}${inp('cv-loc', 'Localité', c.localite || p.lieu, { name: 'localite' })}
    </div>
    ${p.adresseTexte ? `<p class="hint">Adresse notée dans le tableur : ${esc(p.adresseTexte)}</p>` : ''}
    ${txt('cv-note', 'Note', '', { name: 'note', rows: 2, sub: 'Ex. première commande : 10 kg de butternut' })}
    <div class="row-end"><a class="btn" href="#/factures/prospect/${encodeURIComponent(c.key)}">Annuler</a><button class="btn" type="submit" name="ensuite" value="fiche">Passer en client</button><button class="btn primary" type="submit" name="ensuite" value="facture">Passer en client et facturer</button></div>
  </form>`;
}
FORMS.convertir = (v, form) => {
  const c = DB.get(v.key); if (!c) return;
  const ensuite = (form.querySelector('button[type=submit]:focus') || {}).value || form._ensuite || 'fiche';
  const j = (c.journal || []).concat([{ date: todayISO(), par: Sync.me || '', statut: 'Validé', note: 'Devenu client.' + (v.note ? ' ' + v.note : '') }]);
  DB.put(v.key, Object.assign({}, c, { prospect: false, type: v.type, organisation: v.organisation, prenom: v.prenom || '', nomFamille: v.nomFamille || '', nom: nomComplet(v.prenom, v.nomFamille), rue: v.rue, numero: v.numero, npa: v.npa, localite: v.localite, devenuClientLe: todayISO(), journal: j, prospection: Object.assign({}, c.prospection || {}, { statut: 'Validé', relanceLe: '' }) }));
  toast(`${v.organisation || nomComplet(v.prenom, v.nomFamille)} est maintenant client.`);
  go(ensuite === 'facture' ? '#/factures/nouvelle/' + encodeURIComponent(v.key) : '#/contacts/voir/' + encodeURIComponent(v.key));
};
document.addEventListener('click', (e) => { const b = e.target.closest('form[data-form="convertir"] button[type=submit]'); if (b) b.form._ensuite = b.value; }, true);

/* ---------- Pitch d'appel (modifiable) ---------- */
/* Boîte « pitch et prix », repliée par défaut : ce qu'on dit, ce qu'on demande (points clés, une ligne chacun), et les prix
   (ceux de Ventes → Stock et prix). « En ce moment » se remplit tout seul avec les produits en stock. */
const DIRE_DEFAUT = "Gamins de Talus, maraîchers à Marly\nLégumes de notre champ à Marly, sans traitements ni engrais chimiques\nLivraison possible par nous-mêmes";
const DEMANDER_DEFAUT = "Qui s'occupe des achats de légumes ? (noter le prénom)\nQuels légumes vous intéressent, quelles quantités par semaine ?\nQuel jour de livraison vous arrange ?\nFacture à 30 jours, ça vous va ?\nJe passe avec un échantillon ? Sinon : votre e-mail pour les prix";
const pointsDe = (t) => String(t || '').split('\n').map((x) => x.replace(/^\s*[-•\d.)]+\s*/, '').trim()).filter(Boolean);
function enStockMaintenant() { return typeof stockDe === 'function' ? produits().filter((p) => num(stockDe(p.key)) > 0).map((p) => p.nom) : []; }
function pitchBox() {
  const P = DB.get('cfg:prospection') || {}, ouvert = ls.get('gdt-pitch-ouvert') === '1', st = enStockMaintenant();
  const prods = produits().filter((p) => NIVEAUX.some(([k]) => !vide(prixNiveau(p, k))));
  const prix = prods.length ? `<table class="list pitch-prix"><thead><tr><th></th>${NIVEAUX.map(([k]) => `<th class="r">${esc(NIVEAU_COURT[k])}</th>`).join('')}</tr></thead><tbody>
    ${prods.map((p) => `<tr><td>${esc(p.nom)}${st.includes(p.nom) ? ' <span title="En stock">●</span>' : ''}</td>${NIVEAUX.map(([k]) => `<td class="r num">${vide(prixNiveau(p, k)) ? '—' : money(prixNiveau(p, k))}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p class="hint">CHF par ${esc(prods[0].unite || 'kg')}, tirés de <a href="#/factures/stock">Ventes → Stock et prix</a>. ● en stock.</p>` : '<p class="hint">Aucun prix : ajoute-les dans <a href="#/factures/stock">Ventes → Stock et prix</a>.</p>';
  const ul = (l) => `<ul>${l.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  return `<details class="pitchbox" id="pitchbox"${ouvert ? ' open' : ''}><summary><span>Pitch et prix</span><span class="hint">${ouvert ? 'fermer' : 'ouvrir'}</span></summary>
    <div class="pitch-g">
      <div><h4>À dire</h4>${ul(pointsDe(P.dire ?? DIRE_DEFAUT).concat(st.length ? [`En ce moment : ${st.join(', ')}`] : []))}</div>
      <div><h4>À demander</h4>${ul(pointsDe(P.demander ?? DEMANDER_DEFAUT))}</div>
      <div><h4>Prix</h4>${prix}</div>
    </div>
    ${P.memo ? `<p class="hint pitch-memo">📌 ${esc(P.memo)}</p>` : ''}
    <div class="row-end"><button class="btn link small" type="button" data-act="pitchEdit">Modifier les points</button></div></details>`;
}
ACTIONS.pitchEdit = () => {
  const P = DB.get('cfg:prospection') || {};
  openSheet(`${sheetHead('Pitch : points clés')}<form class="sbody form" data-form="pitch">
    ${txt('pi-d', 'À dire (un point par ligne)', P.dire ?? DIRE_DEFAUT, { name: 'dire', rows: 5, sub: '« En ce moment : … » s\'ajoute tout seul avec les produits en stock.' })}
    ${txt('pi-q', 'À demander (un point par ligne)', P.demander ?? DEMANDER_DEFAUT, { name: 'demander', rows: 6 })}
    ${inp('pi-m', 'Mémo (facultatif)', P.memo, { name: 'memo', attrs: { placeholder: 'Ex. commande minimum 10 kg' } })}
    <div class="row-end"><button class="btn primary" type="submit">Enregistrer</button></div></form>`);
};
FORMS.pitch = (v) => { DB.put('cfg:prospection', Object.assign({}, DB.get('cfg:prospection') || {}, { dire: v.dire, demander: v.demander, memo: v.memo })); closeSheet(); toast('Points enregistrés.'); };
/* Sur la fiche d'un prospect : ses prix (selon sa catégorie) et ce qui est en stock, sous les yeux pendant l'appel */
function prixPourProspect(c) {
  const t = c.type || TYPE_DE_CATEGORIE[(c.prospection || {}).categorie] || 'pro', niv = niveauDeType(t), st = enStockMaintenant();
  const l = produits().filter((p) => !vide(prixNiveau(p, niv))); if (!l.length) return '';
  return `<div class="prix-pour"><span class="hint">Prix ${esc(NIVEAU_COURT[niv])} :</span> ${l.map((p) => `<span class="tpill${st.includes(p.nom) ? ' stock' : ''}">${esc(p.nom)} <b class="num">${money(prixNiveau(p, niv))}</b></span>`).join(' ')}</div>`;
}

/* Pour l'accueil et le calendrier */
function relancesProspection(de, a) { return prospects().filter((c) => { const r = (c.prospection || {}).relanceLe; return r && r >= de && r <= a && !['clos', 'valide'].includes(groupeStatut(pStat(c))); }); }

/* ---------- Choisir un contact en tapant son nom ----------
   (une longue liste déroulante se refermait toute seule sur ordinateur). Les prospects n'y sont que pour une tâche
   de prospection, ou si le contact choisi en est un. Le contact choisi va dans le champ caché qui suit. */
const nomChoixContact = (c) => displayName(c) + (c.prospect ? ' (prospect)' : '');
function optionsChoixContact(avecProspects, cur) {
  return tousContacts().filter((c) => avecProspects || !c.prospect || c.key === cur).sort(byName).map((x) => `<option value="${esc(nomChoixContact(x))}" data-k="${esc(x.key)}"></option>`).join('');
}
function choixContactHtml(id, cur, o = {}) {
  const c = cur ? DB.get(cur) : null;
  return `<div class="choix-ct"><input type="search" id="${id}" list="${id}-l" value="${esc(c ? nomChoixContact(c) : '')}" placeholder="Tape un nom…" autocomplete="off" data-choix-ct="${o.prospects === 'auto' ? 'auto' : o.prospects ? 'avec' : 'sans'}"${o.label ? ` aria-label="${esc(o.label)}"` : ''}>
    <input type="hidden"${o.name ? ` name="${esc(o.name)}"` : ''} value="${esc(cur || '')}" ${o.attrs || ''}>
    <datalist id="${id}-l">${optionsChoixContact(o.prospects === true, cur)}</datalist></div>`;
}
/* « auto » : avec les prospects si la tâche est de la prospection (la précision choisie dans le même formulaire) */
document.addEventListener('focusin', (e) => {
  const i = e.target; if (!i.dataset || i.dataset.choixCt !== 'auto' || !i.list) return;
  const s = i.form && i.form.elements.sous, pro = !!(s && s.value === 'prospection'), h = i.nextElementSibling;
  if (i.list.dataset.pro !== String(pro)) { i.list.innerHTML = optionsChoixContact(pro, h && h.value); i.list.dataset.pro = String(pro); }
});
['input', 'change'].forEach((ev) => document.addEventListener(ev, (e) => {
  const i = e.target; if (!i.dataset || !i.dataset.choixCt) return;
  const h = i.nextElementSibling, v = i.value.trim(), o = [...(i.list ? i.list.options : [])].find((x) => x.value === v);
  const k = !v ? '' : o ? o.dataset.k : null;
  if (k === null) { if (ev === 'change') i.classList.add('invalide'); return; }
  i.classList.remove('invalide');
  if (h && h.value !== k) { h.value = k; h.dispatchEvent(new Event('change', { bubbles: true })); }
}));
