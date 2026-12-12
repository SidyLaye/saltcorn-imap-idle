// La relève ne doit plus charger le texte de tous les mails (panne du 10/12/2026 :
// 27 000 mails relus en entier toutes les 5 minutes, mémoire pleine).
// Sidy, 10/12 : on ne change pas ce qui est pris. La relève traite exactement
// les mêmes mails qu'avant, quel que soit leur âge ; seule la lecture change.
const assert = require("node:assert/strict");
const test = require("node:test");
const Module = require("node:module");
const { fausseTable } = require("./fausse-table.cjs");

const JOUR = 24 * 3600 * 1000;
const ilYA = (jours) => new Date(Date.now() - jours * JOUR);
const mail = (id, uid, jours, issue = null) => ({
  id, uid, issue, date_envoi: ilYA(jours), objet: `objet ${id}`, expediteur: "a@example.org", destinataire: "b@example.org",
  corps_texte: `texte complet ${id}`, corps_html: `<p>html complet ${id}</p>`,
});

const tables = {};          // nom de table -> fausse table
let boite = null;           // comportement de la fausse boîte pour l'essai en cours
class FakeImap {
  async connect() {}
  async mailboxOpen() { return { uidValidity: 1, uidNext: boite.uidNext }; }
  async search(criteres) { return criteres.seen === false ? boite.nonLus : boite.recents; }
  async *fetch(plage) { boite.lus.push(plage); for (const m of boite.messages[plage] || []) yield m; }
  async messageFlagsAdd(uids) { boite.marques.push(...uids); }
  async logout() {}
}
const nouvelleBoite = (b) => (boite = { uidNext: 1, nonLus: [], recents: [], messages: {}, lus: [], marques: [], ...b });

const original = Module._load;
Module._load = function (name, parent, isMain) {
  if (name === "@saltcorn/data/models/table") return { findOne: ({ name: n }) => tables[n] || null };
  if (name === "@saltcorn/data/db") return { getTenantSchema: () => "test" };
  if (name === "imapflow") return { ImapFlow: FakeImap };
  if (name === "mailparser") return { simpleParser: async () => ({ subject: "Demande", text: "Un prospect", from: { text: "a@example.org" }, to: { text: "b@example.org" } }) };
  if (name === "@saltcorn/data/models/eventlog") return { default: { log: () => {} } };
  return original.call(this, name, parent, isMain);
};
const sync = require("./sync-v21.cjs");
const cfg = (nom) => ({ table_dest: nom, host: "example.org", username: nom, folder: "INBOX" });
const CORPS = ["corps_texte", "corps_html"];

test("la relève ne demande jamais le texte des mails en lot, et rejoue les mêmes mails qu'avant, anciens compris", async () => {
  const t = (tables.memoire = fausseTable([mail(1, 11, 200), mail(2, 12, 200), mail(3, 13, 200), mail(4, 14, 1), mail(5, 15, 1), mail(6, 16, 1)]));
  nouvelleBoite({ uidNext: 17 });
  const recus = [];
  const bilan = await sync.runSync(cfg("memoire"), async (p) => recus.push(p));
  assert.ok(t.appels.length > 0);
  for (const a of t.appels) {
    assert.ok(Array.isArray(a.opts.fields), `lecture en lot sans liste de colonnes : ${JSON.stringify(a.where)}`);
    assert.equal(a.opts.fields.some((f) => CORPS.includes(f)), false, `texte demandé en lot : ${a.opts.fields}`);
  }
  assert.equal(bilan.replayed, 6);
  assert.deepEqual(recus.map((p) => p.id), [1, 2, 3, 4, 5, 6]);
  assert.equal(recus[0].corps_texte, "texte complet 1");
  assert.equal(recus[0].corps_html, "<p>html complet 1</p>");
});

test("un non-lu déjà traité est marqué lu, quel que soit son âge", async () => {
  tables.non_lus = fausseTable([mail(1, 11, 200, "TRAITE"), mail(2, 12, 1, "TRAITE"), mail(3, 13, 1, "TRAITE")]);
  const traite = (id, n) => ({ mail: { id: 100 + n, message_id: `email_brut_selection_habitat:${id}` }, lead: { id: 200 + n, mail_id: 100 + n, traite_le: new Date() },
    envoi: { reference: `lead ${200 + n}`, statut: "envoye", envoye_le: new Date() } });
  const faits = [traite(1, 1), traite(2, 2)];   // les mails 1 et 2 sont traités et envoyés ; le 3 ne l'est pas
  tables.ld_mails = fausseTable(faits.map((f) => f.mail));
  tables.ld_leads = fausseTable(faits.map((f) => f.lead));
  tables.dzf_envois = fausseTable(faits.map((f) => f.envoi));
  nouvelleBoite({ uidNext: 14, nonLus: [11, 12, 13] });
  await sync.runSync(cfg("non_lus"), async () => {});
  delete tables.ld_mails; delete tables.ld_leads; delete tables.dzf_envois;
  assert.deepEqual(boite.marques.sort(), [11, 12]);
});

test("le plus grand numéro vient de toute la table : rien n'est relu si aucun mail n'est récent", async () => {
  tables.tout_ancien = fausseTable([mail(1, 48, 200, "TRAITE"), mail(2, 49, 200, "TRAITE"), mail(3, 50, 200, "TRAITE")]);
  nouvelleBoite({ uidNext: 51, recents: [] });
  const bilan = await sync.runSync(cfg("tout_ancien"), async () => {});
  assert.equal(bilan.inserted, 0);
  assert.deepEqual(boite.lus, []);
});

test("un numéro déjà rangé n'est jamais relu, même si la date du mail est ancienne", async () => {
  const t = (tables.trous = fausseTable([mail(1, 48, 200, "TRAITE"), mail(2, 50, 200, "TRAITE")]));
  nouvelleBoite({ uidNext: 51, recents: [48, 49, 50],
    messages: { "49": [{ uid: 49, source: Buffer.from("message"), envelope: { subject: "Demande" }, internalDate: new Date() }] } });
  const bilan = await sync.runSync(cfg("trous"), async () => {});
  assert.deepEqual(boite.lus, ["49"]);
  assert.equal(bilan.inserted, 1);
  assert.deepEqual(t.lignes.map((l) => l.uid).sort(), [48, 49, 50]);
});

test("le prochain numéro négatif se calcule sans charger la table", async () => {
  const t = fausseTable([{ id: 1, uid: -3 }, { id: 2, uid: -1 }, { id: 3, uid: 5 }, { id: 4, uid: null }]);
  assert.equal(await sync.nextNegativeUid(t, {}), -4);
  assert.equal(await sync.nextNegativeUid(fausseTable([{ id: 1, uid: 5 }]), {}), -1);
  for (const a of t.appels) assert.ok(Array.isArray(a.opts.fields) && a.opts.limit === 1);
});
