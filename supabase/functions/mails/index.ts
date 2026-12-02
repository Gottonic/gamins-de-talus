// Gamins de Talus — relève de la boîte mail commune (Infomaniak, IMAP) → lignes mail:… dans la base.
// Appelée par l'app (utilisateur connecté et membre) et, si vous le voulez, par Supabase Cron toutes les 10 minutes
// avec l'en-tête « x-cron: <CRON_SECRET> ».
// Secrets à définir dans Supabase (Edge Functions → Secrets) : IMAP_USER, IMAP_PASSWORD
//   (facultatifs : IMAP_HOST = mail.infomaniak.com, IMAP_PORT = 993, CRON_SECRET).
// Seuls l'expéditeur, l'objet, la date et le début du texte (1500 caractères) sont copiés dans la base (pareil pour les
// mails envoyés, dossier « Envoyés » → lignes mailenv:…). La relève ne modifie
// rien dans la boîte. Le texte complet et les pièces jointes sont lus à la demande et restent chez Infomaniak.
// Mails programmés : lignes mailprog:… envoyées à chaque relève et par Supabase Cron ({ programmes: true }).
// Paiements TWINT reçus : enregistrés tout de suite en vente directe (comme l'app), mail marqué lu.
// Envoi : { envoyer: { a, cc?, objet, texte, inReplyTo?, pieces: [{ nom, type, base64 }] } } par un membre connecté → envoyé par le SMTP
// d'Infomaniak (port 465, mêmes identifiants), et une copie est rangée dans le dossier « Envoyés » de la boîte.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { ImapFlow } from 'npm:imapflow@1';
import PostalMime from 'npm:postal-mime@2';
import nodemailer from 'npm:nodemailer@6.9.16';
import MailComposer from 'npm:nodemailer@6.9.16/lib/mail-composer/index.js';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const APP = 'https://gottonic.github.io/gamins-de-talus/';

function texteDe(m: any) {
  let t = m.text || '';
  if (!t && m.html) t = String(m.html).replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"');
  /* On coupe les anciens messages cités (« Le … a écrit : », lignes en >) */
  t = t.split(/\n(?:>|Le .{5,80} a écrit ?:|On .{5,80} wrote:|-{2,} ?Original|De ?: .+\n(?:Envoyé|Date) ?:)/)[0];
  return t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500);
}

export async function relever(sb: any, env: (k: string) => string | undefined, log = console.log) {
  const etatRow = await sb.from('rows').select('data').eq('key', 'cfg:mails:etat').maybeSingle();
  const etat = (etatRow.data && etatRow.data.data) || {};
  const client = new ImapFlow({ host: env('IMAP_HOST') || 'mail.infomaniak.com', port: Number(env('IMAP_PORT') || 993), secure: (env('IMAP_SECURE') || 'true') !== 'false', auth: { user: env('IMAP_USER')!, pass: env('IMAP_PASSWORD')! }, logger: false, tls: { rejectUnauthorized: (env('IMAP_TLS_STRICT') || 'true') !== 'false' } });
  const nouveaux: any[] = [];
  let nouvelEtat: any = {}, twPrets: any = { uids: [], lignes: [] };
  await client.connect();
  try {
    const box = await client.mailboxOpen('INBOX', { readOnly: true });
    const uv = String(box.uidValidity);
    let depuis = etat.uidValidity === uv ? Number(etat.dernierUid || 0) : 0;
    let uids: number[] = [];
    if (depuis > 0) uids = (await client.search({ uid: `${depuis + 1}:*` }, { uid: true })) || [];
    else { const d = new Date(Date.now() - 30 * 864e5); uids = ((await client.search({ since: d }, { uid: true })) || []).slice(-20); } // premier passage : les 20 derniers des 30 derniers jours
    uids = uids.filter((u) => u > depuis).sort((a, b) => a - b).slice(0, 50);
    for (const uid of uids) {
      const msg: any = await client.fetchOne(String(uid), { uid: true, envelope: true, internalDate: true, source: { start: 0, maxLength: 400000 } }, { uid: true });
      if (!msg) continue;
      let parsed: any = {};
      try { parsed = await PostalMime.parse(msg.source); } catch (_) { parsed = {}; }
      const env0 = msg.envelope || {}, from = (env0.from && env0.from[0]) || parsed.from || {};
      nouveaux.push({
        key: `mail:${uv}-${uid}`,
        data: { de: { nom: from.name || '', adresse: String(from.address || '').toLowerCase() }, objet: env0.subject || parsed.subject || '', date: new Date(env0.date || msg.internalDate || Date.now()).toISOString(), extrait: texteDe(parsed), uid, messageId: env0.messageId || '', statut: '', vus: {}, recuLe: new Date().toISOString() },
        deleted: false,
      });
      depuis = Math.max(depuis, uid);
    }
    nouvelEtat = { uidValidity: uv, dernierUid: depuis };
    /* Paiements TWINT : préparés ici (traités tout de suite, sans attendre qu'on ouvre l'app), et marqués « lus » chez Infomaniak */
    try {
      twPrets = await preparerTwint(sb, nouveaux, log);
      if (twPrets.uids.length) { await client.mailboxOpen('INBOX'); await client.messageFlagsAdd(twPrets.uids.join(','), ['\\Seen'], { uid: true }).catch(() => {}); }
    } catch (e) { log('twint : ' + String((e as Error).message || e)); }
    /* Les mails envoyés (depuis l'app, le webmail ou un téléphone) : copiés aussi, en lignes mailenv:… (pas de notification) */
    try {
      const l = await client.list(); const d = l.find((x: any) => x.specialUse === '\\Sent') || l.find((x: any) => /^(sent|envoy)/i.test(x.name));
      if (d) {
        const sbox = await client.mailboxOpen(d.path, { readOnly: true }); const suv = String(sbox.uidValidity);
        let sdepuis = etat.envoyesUv === suv ? Number(etat.envoyesUid || 0) : 0, su: number[] = [];
        if (sdepuis > 0) su = (await client.search({ uid: `${sdepuis + 1}:*` }, { uid: true })) || [];
        else { const dd = new Date(Date.now() - 30 * 864e5); su = ((await client.search({ since: dd }, { uid: true })) || []).slice(-30); }
        su = su.filter((u) => u > sdepuis).sort((a, b) => a - b).slice(0, 50);
        const envoyes: any[] = [];
        for (const uid of su) {
          const msg: any = await client.fetchOne(String(uid), { uid: true, envelope: true, internalDate: true, source: { start: 0, maxLength: 200000 } }, { uid: true });
          if (!msg) continue;
          let parsed: any = {}; try { parsed = await PostalMime.parse(msg.source); } catch (_) { parsed = {}; }
          const e0 = msg.envelope || {};
          envoyes.push({ key: `mailenv:${suv}-${uid}`, data: { a: (e0.to || []).map((x: any) => ({ nom: x.name || '', adresse: String(x.address || '').toLowerCase() })), objet: e0.subject || parsed.subject || '', date: new Date(e0.date || msg.internalDate || Date.now()).toISOString(), extrait: texteDe(parsed), uid, messageId: e0.messageId || '', inReplyTo: e0.inReplyTo || parsed.inReplyTo || '', pieces: (parsed.attachments || []).filter((a: any) => a.filename).map((a: any) => a.filename).slice(0, 8) }, deleted: false });
          sdepuis = Math.max(sdepuis, uid);
        }
        if (envoyes.length) await sb.from('rows').upsert(envoyes, { onConflict: 'key', ignoreDuplicates: true });
        nouvelEtat.envoyesUv = suv; nouvelEtat.envoyesUid = sdepuis;
      }
    } catch (e) { log('envoyés : ' + String((e as Error).message || e)); }
  } finally { await client.logout().catch(() => {}); }
  if (nouveaux.length) {
    const { error } = await sb.from('rows').upsert(nouveaux, { onConflict: 'key', ignoreDuplicates: true }); // ne jamais écraser un mail déjà traité
    if (error) throw error;
  }
  if (twPrets.lignes.length) { const { error } = await sb.from('rows').upsert(twPrets.lignes, { onConflict: 'key', ignoreDuplicates: true }); if (error) log('twint : ' + error.message); }
  await envoyerProgrammes(sb, env, log).catch((e) => log('programmés : ' + String((e as Error).message || e)));
  await sb.from('rows').upsert({ key: 'cfg:mails:etat', data: { ...etat, ...nouvelEtat, derniere: new Date().toISOString(), erreur: '', nouveaux: nouveaux.length }, deleted: false }, { onConflict: 'key' });
  /* Discord : c'est la fonction notifier qui prévient (selon les choix de chacun, ses heures, et le référent de l'adresse) */
  log(`mails : ${nouveaux.length} nouveau(x)`);
  return nouveaux.length;
}

/* ---------- Paiements TWINT reçus par mail → vente directe, au jour du mail (comme l'app : mêmes clés, jamais en double) ----------
   Sauf : montant = une facture ouverte (l'app demande « c'est elle ? »), ou une vente déjà notée payée par TWINT ce jour-là (on la relie). */
const estPaiementTwint = (d: any) => /twint/i.test(((d.de && d.de.adresse) || '') + ' ' + ((d.de && d.de.nom) || '') + ' ' + (d.objet || '')) && /re[çc]u|recevoir|transaction|paiement|payment|zahlung|erhalten|bezahlt|pagamento|transazione/i.test((d.objet || '') + ' ' + (d.extrait || ''))
  && !/annul|rembours|storn|gutschrift|r[üu]ckerstatt|refund|d[ée]compte|abrechnung|auszahlung|versement|[ée]chou|refus/i.test(d.objet || '');
/* Date et heure de la transaction écrites dans le mail (« 18.11.2026, 11:10 »), et la référence de commande (orderUuid = ID de commande du relevé) */
const dateTwint = (d: any) => { const r = /(\d{1,2})\.(\d{1,2})\.(\d{4}),?\s*(?:à\s*|um\s*)?(\d{1,2})[:.h](\d{2})/.exec((d.objet || '') + ' ' + (d.extrait || '')); return r ? { jour: `${r[3]}-${r[2].padStart(2, '0')}-${r[1].padStart(2, '0')}`, heure: `${r[4].padStart(2, '0')}:${r[5]}` } : null; };
const commandeTwint = (d: any) => [/orderUuid=([0-9a-f-]{36})/i, /(?:Num[ée]ro de transaction|Transaktionsnummer|Transaction number)\s*:?\s*([0-9a-f-]{36})/i].map((re) => (re.exec(d.extrait || '') || [])[1]).filter(Boolean);
function montantDansTexte(t: string) {
  const r = /(?:CHF|Fr\.?)\s*([0-9'’]{1,7}(?:[.,]\d{1,2})?)|([0-9'’]{1,7}(?:[.,]\d{1,2})?)\s*(?:CHF|Fr\.)/i.exec(String(t || ''));
  if (!r) return 0; const v = Number(String(r[1] || r[2]).replace(/['’]/g, '').replace(',', '.')); return v > 0 ? Math.round(v * 100) / 100 : 0;
}
const payeurDansTexte = (t: string) => { for (const r of String(t || '').matchAll(/(?:de|von|from|par)\s+([A-ZÀ-Ý][\p{L}'’-]+(?:\s+[A-ZÀ-Ý][\p{L}'’.-]*){0,2})/gu)) if (!/^(CHF|Fr|TWINT|Gamins)\b/i.test(r[1])) return r[1]; return ''; };
const jourZurich = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(new Date(iso));
const heureZurich = (iso: string) => new Intl.DateTimeFormat('fr-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const fmtJour = (d: string) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
async function preparerTwint(sb: any, nouveaux: any[], log: (s: string) => void) {
  const tws = nouveaux.filter((m) => estPaiementTwint(m.data)), out = { uids: [] as number[], lignes: [] as any[] };
  if (!tws.length) return out;
  const lire = async (p: string) => ((await sb.from('rows').select('key,data').like('key', p + '%').eq('deleted', false)).data || []).map((r: any) => Object.assign({ key: r.key }, r.data || {}));
  const [facs, selfs, twsDeja, reg] = [await lire('fac:'), await lire('self:'), await lire('tw:'), ((await sb.from('rows').select('data').eq('key', 'cfg:reglages').maybeSingle()).data || {}).data || {}];
  const pris = new Set(twsDeja.map((t: any) => t.utilise).filter(Boolean));
  for (const m of tws) {
    const d = m.data, mt = montantDansTexte((d.objet || '') + ' ' + (d.extrait || '')); if (!mt) continue;
    if (Date.now() - Date.parse(d.date) > 3 * 864e5) continue; /* un vieux mail (boîte réorganisée) : pas tout seul */
    const dt = dateTwint(d), jour = dt ? dt.jour : jourZurich(d.date), cmd = commandeTwint(d), id = String(m.key).replace(/^mail:/, '').replace(/[^\w-]/g, ''), payeur = payeurDansTexte((d.objet || '') + ' ' + (d.extrait || '')), maintenant = new Date().toISOString();
    const ouvertes = facs.filter((f: any) => (f.numero || f.attenteTwint) && f.statut === 'ouverte' && Math.abs(Number(f.total) - mt) < 0.005);
    if (ouvertes.length) { d.twAttente = { montant: mt, factures: ouvertes.map((f: any) => f.key), payeur }; continue; } /* l'app demandera */
    const tw: any = { cle: 'mail:' + m.key, src: 'mail', mail: m.key, date: jour, heure: dt ? dt.heure : heureZurich(d.date), montant: mt, ref: '', ...(cmd.length ? { refs: cmd } : {}), texte: payeur || d.objet || '', importe: maintenant, par: '', auto: 'serveur' };
    const vt = facs.find((f: any) => f.statut === 'payee' && f.payeePar === 'twint' && (f.payeeLe || f.date) === jour && Math.abs(Number(f.total) - mt) < 0.005 && !pris.has(f.key));
    if (vt) { tw.utilise = vt.key; pris.add(vt.key); }
    else {
      const s = selfs.filter((x: any) => x.date <= jour && (!x.closeLe || x.closeLe >= jour)).sort((a: any, b: any) => String(b.date).localeCompare(String(a.date)))[0];
      const rk = 'rec:twm-' + id; tw.utilise = rk;
      out.lignes.push({ key: rk, deleted: false, data: Object.assign({ date: jour, montant: mt, moyen: 'TWINT', par: reg.compteDe || '', client: s ? s.lieu || 'Self-service' : 'Vente directe', vd: true,
        libelle: `Vente directe${s ? ' du ' + fmtJour(s.date) : ''} · TWINT${payeur ? ' de ' + payeur : ''}`, remarque: 'Enregistré tout seul depuis le mail TWINT : ' + String(d.objet || '').slice(0, 80), cree: maintenant, creePar: '' }, s ? { self: s.key } : {}) });
    }
    out.lignes.push({ key: 'tw:twm-' + id, deleted: false, data: tw });
    Object.assign(d, { statut: 'traite', traitePar: '', twAuto: true });
    out.uids.push(Number(d.uid));
  }
  if (out.uids.length) log(`twint : ${out.uids.length} paiement(s) enregistré(s)`);
  return out;
}

/* ---------- Mails programmés : lignes mailprog:<id> = { a, cc?, objet, texte, pieces?: [{ chemin, nom, type }], le (date et heure ISO), rec: '' | 'semaine' | 'mois', statut: 'prevu' | 'envoye' | 'erreur' } ----------
   Envoyés à chaque relève, et toutes les 15 minutes par Supabase Cron ({ programmes: true }). Récurrent : la prochaine date est recalculée. */
async function envoyerProgrammes(sb: any, env: (k: string) => string | undefined, log: (s: string) => void) {
  const { data } = await sb.from('rows').select('key,data').like('key', 'mailprog:%').eq('deleted', false);
  const maintenant = new Date().toISOString(), dus = (data || []).filter((r: any) => r.data && r.data.statut === 'prevu' && r.data.le && r.data.le <= maintenant);
  if (!dus.length) return 0;
  const reg = ((await sb.from('rows').select('data').eq('key', 'cfg:reglages').maybeSingle()).data || {}).data || {};
  let n = 0;
  for (const r of dus) {
    const o = r.data, suite: any = { envois: (o.envois || []).concat([maintenant]).slice(-24), envoyeLe: maintenant, erreur: '' };
    try {
      /* Les pièces jointes attendent dans le stockage privé (seau « fichiers ») */
      const pieces: any[] = [];
      for (const x of o.pieces || []) {
        const { data: f, error } = await sb.storage.from('fichiers').download(x.chemin); if (error || !f) throw new Error('pièce jointe introuvable : ' + x.nom);
        pieces.push({ nom: x.nom, type: x.type || 'application/octet-stream', base64: b64(new Uint8Array(await f.arrayBuffer())) });
      }
      await envoyerMail(env, { a: o.a, cc: o.cc || undefined, objet: o.objet, texte: o.texte, pieces }, reg.nom || 'Gamins de Talus'); n++;
    }
    catch (e) { suite.erreur = String((e as any).response || (e as Error).message || e).slice(0, 300); suite.statut = 'erreur'; }
    if (!suite.erreur) {
      if (o.rec === 'semaine' || o.rec === 'mois') {
        const d = new Date(o.le); do { if (o.rec === 'semaine') d.setUTCDate(d.getUTCDate() + 7); else d.setUTCMonth(d.getUTCMonth() + 1); } while (d.toISOString() <= maintenant);
        suite.le = d.toISOString(); suite.statut = 'prevu';
      } else suite.statut = 'envoye';
    }
    await sb.from('rows').update({ data: Object.assign({}, o, suite) }).eq('key', r.key);
  }
  log(`programmés : ${n} envoyé(s)`);
  return n;
}

/* ---------- Gestion d'un mail de la boîte de réception (à la demande, rien n'est stocké dans Supabase) ----------
   { boite: { action: 'lire' | 'piece' | 'supprimer' | 'archiver' | 'lu' | 'nonlu', uid, uv, index? } }
   lire : texte complet + liste des pièces jointes (et marque « lu ») ; piece : une pièce jointe en base64 ;
   supprimer : vers la corbeille Infomaniak ; archiver : vers « Archives » ; lu / nonlu : drapeau « lu » chez Infomaniak. */
const imapDe = (env: (k: string) => string | undefined) => new ImapFlow({ host: env('IMAP_HOST') || 'mail.infomaniak.com', port: Number(env('IMAP_PORT') || 993), secure: (env('IMAP_SECURE') || 'true') !== 'false', auth: { user: env('IMAP_USER')!, pass: env('IMAP_PASSWORD')! }, logger: false, tls: { rejectUnauthorized: (env('IMAP_TLS_STRICT') || 'true') !== 'false' } });
function htmlVersTexte(h: string) { return String(h || '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/tr>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim(); }
const b64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
export async function gererBoite(env: (k: string) => string | undefined, o: any) {
  const c = imapDe(env); await c.connect();
  try {
    const box = await c.mailboxOpen('INBOX', { readOnly: o.action === 'piece' });
    if (o.uv && String(box.uidValidity) !== String(o.uv)) throw new Error('la boîte a été réorganisée chez Infomaniak : ce mail n\'est plus retrouvable ici');
    const uid = String(Number(o.uid)); if (!(Number(uid) > 0)) throw new Error('mail inconnu');
    const dossier = async (special: string, motif: RegExp, creer: string) => {
      const l = await c.list(); const d = l.find((x: any) => x.specialUse === special) || l.find((x: any) => motif.test(x.name));
      if (d) return d.path; if (!creer) throw new Error('dossier introuvable'); await c.mailboxCreate(creer); return creer;
    };
    if (o.action === 'lire' || o.action === 'piece') {
      const msg: any = await c.fetchOne(uid, { uid: true, source: true }, { uid: true });
      if (!msg) throw new Error('ce mail n\'est plus dans la boîte de réception (déplacé ou supprimé chez Infomaniak)');
      const p: any = await PostalMime.parse(msg.source);
      const pieces = (p.attachments || []).filter((a: any) => a.disposition !== 'inline' || a.filename).map((a: any, i: number) => ({ index: i, nom: a.filename || `piece-${i + 1}`, type: a.mimeType || 'application/octet-stream', taille: (a.content && (a.content.byteLength ?? a.content.length)) || 0, a }));
      if (o.action === 'piece') {
        const x = pieces.find((y: any) => y.index === Number(o.index)); if (!x) throw new Error('pièce jointe introuvable');
        if (x.taille > 15 * 1024 * 1024) throw new Error('pièce jointe trop lourde pour passer par l\'app (plus de 15 Mo) : ouvre-la dans Infomaniak');
        const u = x.a.content instanceof ArrayBuffer ? new Uint8Array(x.a.content) : new TextEncoder().encode(String(x.a.content));
        return { nom: x.nom, type: x.type, base64: b64(u) };
      }
      await c.messageFlagsAdd(uid, ['\\Seen'], { uid: true }).catch(() => {});
      const texte = (p.text && p.text.trim()) || htmlVersTexte(p.html || '');
      return { texte: texte.slice(0, 60000), de: p.from || null, a: p.to || [], cc: p.cc || [], date: p.date || '', pieces: pieces.map(({ a, ...r }: any) => r) };
    }
    if (o.action === 'lu') { await c.messageFlagsAdd(uid, ['\\Seen'], { uid: true }); return { ok: true }; }
    if (o.action === 'nonlu') { await c.messageFlagsRemove(uid, ['\\Seen'], { uid: true }); return { ok: true }; }
    if (o.action === 'supprimer') { const d = await dossier('\\Trash', /^(trash|corbeille|deleted)/i, ''); await c.messageMove(uid, d, { uid: true }); return { ok: true, dossier: d }; }
    if (o.action === 'archiver') { const d = await dossier('\\Archive', /^archive/i, 'Archives'); await c.messageFlagsAdd(uid, ['\\Seen'], { uid: true }).catch(() => {}); await c.messageMove(uid, d, { uid: true }); return { ok: true, dossier: d }; }
    throw new Error('action inconnue');
  } finally { await c.logout().catch(() => {}); }
}

/* Envoi d'un mail (facture…) avec pièces jointes, puis copie dans « Envoyés » */
export async function envoyerMail(env: (k: string) => string | undefined, m: any, nomExp = 'Gamins de Talus') {
  const user = env('IMAP_USER')!, pass = env('IMAP_PASSWORD')!;
  if (!m || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(m.a || '').trim())) throw new Error('adresse du destinataire invalide');
  const mail: any = { from: { name: nomExp, address: user }, to: String(m.a).trim(), cc: m.cc || undefined, subject: String(m.objet || '').slice(0, 200), text: String(m.texte || ''),
    inReplyTo: m.inReplyTo || undefined, references: m.inReplyTo ? [m.inReplyTo] : undefined,
    attachments: (m.pieces || []).slice(0, 8).map((x: any) => ({ filename: String(x.nom || 'document.pdf'), contentType: x.type || 'application/pdf', content: x.base64, encoding: 'base64' })) };
  const brut: Uint8Array = await new MailComposer(mail).compile().build();
  const port = Number(env('SMTP_PORT') || 465);
  const t = nodemailer.createTransport({ host: env('SMTP_HOST') || 'mail.infomaniak.com', port, secure: (env('SMTP_SECURE') || (port === 465 ? 'true' : 'false')) === 'true', auth: { user, pass }, tls: { rejectUnauthorized: (env('IMAP_TLS_STRICT') || 'true') !== 'false' } });
  const cc = String(m.cc || '').split(/[,;\s]+/).filter(Boolean);
  await t.sendMail({ envelope: { from: user, to: [mail.to].concat(cc) }, raw: brut });
  /* Copie dans le dossier « Envoyés » (si ça échoue, le mail est quand même parti) */
  let copie = false;
  try {
    const c = new ImapFlow({ host: env('IMAP_HOST') || 'mail.infomaniak.com', port: Number(env('IMAP_PORT') || 993), secure: (env('IMAP_SECURE') || 'true') !== 'false', auth: { user, pass }, logger: false, tls: { rejectUnauthorized: (env('IMAP_TLS_STRICT') || 'true') !== 'false' } });
    await c.connect();
    try { const l = await c.list(); const d = l.find((x: any) => x.specialUse === '\\Sent') || l.find((x: any) => /^(sent|envoy)/i.test(x.name)); if (d) { await c.append(d.path, brut, ['\\Seen']); copie = true; } }
    finally { await c.logout().catch(() => {}); }
  } catch (_) { /* pas grave */ }
  return { ok: true, copie };
}

if (typeof Deno !== 'undefined' && Deno.serve) Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const env = (k: string) => Deno.env.get(k);
  const sb = createClient(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  /* Qui appelle ? Soit Supabase Cron (secret), soit un membre connecté de l'app */
  const cron = env('CRON_SECRET'), h = req.headers.get('x-cron');
  if (!(cron && h && h === cron)) {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
    const { data: u } = await sb.auth.getUser(jwt);
    if (!u || !u.user) return json({ erreur: 'non connecté' }, 401);
    const { data: m } = await sb.from('membres').select('personne').eq('user_id', u.user.id).maybeSingle();
    if (!m) return json({ erreur: 'pas membre' }, 403);
  }
  if (!env('IMAP_USER') || !env('IMAP_PASSWORD')) return json({ erreur: 'IMAP_USER et IMAP_PASSWORD manquent dans les secrets' }, 500);
  const corps = await req.json().catch(() => ({}));
  if (corps && corps.boite) {
    if (cron && h && h === cron) return json({ erreur: 'réservé aux membres' }, 403);
    try { return json(await gererBoite(env, corps.boite)); }
    catch (e) { return json({ erreur: String((e as any).responseText || (e as Error).message || e).slice(0, 300) }, 500); }
  }
  if (corps && corps.programmes) {
    try { return json({ envoyes: await envoyerProgrammes(sb, env, console.log) }); }
    catch (e) { return json({ erreur: String((e as Error).message || e).slice(0, 300) }, 500); }
  }
  if (corps && corps.envoyer) {
    if (cron && h && h === cron) return json({ erreur: 'envoi réservé aux membres' }, 403);
    try { return json(await envoyerMail(env, corps.envoyer, corps.envoyer.nomExp || 'Gamins de Talus')); }
    catch (e) { return json({ erreur: 'Envoi impossible : ' + String((e as any).response || (e as Error).message || e).slice(0, 300) }, 500); }
  }
  try { return json({ nouveaux: await relever(sb, env) }); }
  catch (e) {
    const msg = String((e && (e as any).responseText) || (e as Error).message || e).slice(0, 300);
    const prec = await sb.from('rows').select('data').eq('key', 'cfg:mails:etat').maybeSingle().then((r: any) => (r.data && r.data.data) || {}, () => ({}));
    await sb.from('rows').upsert({ key: 'cfg:mails:etat', data: { ...prec, derniere: new Date().toISOString(), erreur: msg }, deleted: false }, { onConflict: 'key' }).then(() => {}, () => {});
    return json({ erreur: msg }, 500);
  }
});
