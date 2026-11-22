// Mise à jour par un nouvel annuaire : un fichier CSV d'une ligne par province, contrôlé, puis
// ajouté aux données. Les indicateurs sont recalculés comme dans analyse/06_diagnostic.py ;
// si l'année était prévue, on compare la prévision aux élèves comptés (le test de la prévision).
import { serieEleves } from "./moteur.js?v=62";

export const COLONNES = ["province", "annee", "eleves", "ecoles", "salles", "classes", "enseignants_tenant_classe",
  "titulaires", "suppleants", "directeurs", "deplaces"];
const OBLIGATOIRES = COLONNES.slice(0, 10);
const ALIAS = { KOMANDJARI: "KOMONDJARI", KOURITENGA: "KOURITTENGA" };

const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase()
  .replace(/[^A-Z]+/g, " ").trim();
const nombre = (s) => {
  const t = String(s ?? "").replace(/[\s  ]/g, "").replace(",", ".");
  return t === "" ? null : Number(t);
};

// Modèle à remplir : les chiffres de la dernière année, une ligne par province (séparateur « ; », pour Excel).
export function modeleCsv(donnees) {
  const a = donnees.annees_historique.at(-1);
  const lignes = [COLONNES.join(";")];
  for (const q of donnees.provinces) {
    const h = q.historique[a] ?? {};
    lignes.push([q.nom, a, h.eleves, h.ecoles, h.salles, h.groupes_pedagogiques, h.maitres, h.titulaires, h.suppleants,
      h.directeurs, h.pdi ?? ""].map((x) => (typeof x === "number" ? Math.round(x) : x ?? "")).join(";"));
  }
  return "﻿" + lignes.join("\r\n") + "\r\n";
}

// Lecture et contrôle. Renvoie { annee, lignes: {NOM: {...}}, erreurs, avertissements, controles }.
export function verifier(donnees, texte) {
  const erreurs = [], avertissements = [];
  const brut = texte.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (brut.length < 2) return { erreurs: ["Le fichier est vide ou n'a pas de ligne de données."], avertissements, lignes: {} };
  const sep = (brut[0].match(/;/g) ?? []).length >= (brut[0].match(/,/g) ?? []).length ? ";" : ",";
  const entete = brut[0].split(sep).map((c) => norm(c).toLowerCase().replace(/ /g, "_"));
  const manquantes = OBLIGATOIRES.filter((c) => !entete.includes(c));
  if (manquantes.length) return { erreurs: [`Colonnes manquantes : ${manquantes.join(", ")}. Partez du modèle à télécharger.`], avertissements, lignes: {} };
  const connues = Object.fromEntries(donnees.provinces.map((q) => [norm(q.nom), q.nom]));
  const lignes = {}, annees = new Set();
  brut.slice(1).forEach((l, k) => {
    const cases = l.split(sep), v = Object.fromEntries(entete.map((c, i) => [c, cases[i]?.trim()]));
    const cle = norm(v.province), nom = connues[ALIAS[cle] ?? cle];
    if (!nom) { erreurs.push(`Ligne ${k + 2} : province inconnue « ${v.province} ».`); return; }
    if (lignes[nom]) { erreurs.push(`Ligne ${k + 2} : ${v.province} apparaît deux fois.`); return; }
    annees.add(String(v.annee).replace("/", "-"));
    const x = {};
    for (const c of OBLIGATOIRES.slice(2)) {
      x[c] = nombre(v[c]);
      if (x[c] === null || !Number.isFinite(x[c]) || x[c] < 0) erreurs.push(`Ligne ${k + 2} (${v.province}) : « ${c} » doit être un nombre positif.`);
    }
    x.deplaces = nombre(v.deplaces);
    lignes[nom] = x;
  });
  const absentes = donnees.provinces.filter((q) => !lignes[q.nom]).map((q) => q.nom);
  if (absentes.length) avertissements.push(`${absentes.length} province(s) absente(s) du fichier : ${absentes.join(", ")}. Elles garderont leurs chiffres précédents.`);
  if (annees.size !== 1) erreurs.push(`Le fichier doit porter sur une seule année scolaire (trouvé : ${[...annees].join(", ") || "aucune"}).`);
  const annee = [...annees][0];
  if (annee && !/^\d{4}-\d{4}$/.test(annee)) erreurs.push(`Année « ${annee} » : écrire par exemple 2025-2026.`);
  // contrôles de cohérence, province par province
  for (const [nom, x] of Object.entries(lignes)) {
    if (x.enseignants_tenant_classe > x.classes * 1.2) avertissements.push(`${nom} : plus d'enseignants tenant une classe (${x.enseignants_tenant_classe}) que de classes (${x.classes}).`);
    if (x.enseignants_tenant_classe > x.titulaires + x.suppleants + x.directeurs) erreurs.push(`${nom} : les enseignants tenant une classe dépassent le total titulaires + suppléants + directeurs.`);
    if (x.eleves && x.classes && x.eleves / x.classes > 150) avertissements.push(`${nom} : ${Math.round(x.eleves / x.classes)} élèves par classe, à vérifier.`);
    const prec = donnees.provinces.find((q) => q.nom === nom).historique[donnees.annees_historique.at(-1)];
    if (prec?.eleves && Math.abs(x.eleves / prec.eleves - 1) > 0.5) avertissements.push(`${nom} : élèves ${x.eleves > prec.eleves ? "en hausse" : "en baisse"} de plus de 50 % sur un an, à vérifier.`);
  }
  const total = (c) => Object.values(lignes).reduce((t, x) => t + (x[c] ?? 0), 0);
  const controles = { provinces: Object.keys(lignes).length, eleves: total("eleves"), classes: total("classes"), salles: total("salles"),
    ecoles: total("ecoles"), enseignants_tenant_classe: total("enseignants_tenant_classe"),
    sans_classe: Object.values(lignes).reduce((t, x) => t + Math.max(0, x.titulaires + x.suppleants - x.enseignants_tenant_classe), 0) };
  return { annee, lignes, erreurs, avertissements, controles };
}

// Test de la prévision : si l'année importée était prévue, élèves prévus contre élèves comptés.
export function testPrevision(donnees, p, maj) {
  const ap = [...(donnees.annees_sans_plan ?? []), ...donnees.annees_projection];
  if (!ap.includes(maj.annee)) return null;
  const lignes = donnees.provinces.filter((q) => maj.lignes[q.nom]).map((q) => {
    const prevu = serieEleves(p, q, ap.slice(0, ap.indexOf(maj.annee) + 1)).eleves[maj.annee];
    const compte = maj.lignes[q.nom].eleves;
    return { province: q.nom, prevu: Math.round(prevu), compte, ecart_pct: Math.round((prevu / compte - 1) * 1000) / 10 };
  });
  const prevu = lignes.reduce((t, l) => t + l.prevu, 0), compte = lignes.reduce((t, l) => t + l.compte, 0);
  return { annee: maj.annee, prevu, compte, ecart_pct: Math.round((prevu / compte - 1) * 1000) / 10,
    a5pct: lignes.filter((l) => Math.abs(l.ecart_pct) <= 5).length, lignes: lignes.sort((a, b) => Math.abs(b.ecart_pct) - Math.abs(a.ecart_pct)) };
}

// Ajoute l'année aux données (en mémoire) : historique, offre de départ du plan, années du plan.
export function appliquer(donnees, maj) {
  const a = maj.annee, ah = donnees.annees_historique, prec = ah.at(-1);
  for (const q of donnees.provinces) {
    const x = maj.lignes[q.nom], hp = q.historique[prec] ?? {};
    if (!x) { q.historique[a] = { ...hp }; continue; }
    const h0 = q.historique["2018-2019"] ?? {};
    const pdi = x.deplaces ?? hp.pdi ?? null;
    const sansClasse = Math.max(0, x.titulaires + x.suppleants - x.enseignants_tenant_classe);
    const h = { eleves: x.eleves, maitres: x.enseignants_tenant_classe, ecoles: x.ecoles, salles: x.salles,
      groupes_pedagogiques: x.classes, suppleants: x.suppleants, titulaires: x.titulaires, directeurs: x.directeurs,
      enseignants_total: x.titulaires + x.suppleants + x.directeurs, sans_classe: sansClasse,
      eleves_par_maitre: x.enseignants_tenant_classe ? Math.round((x.eleves / x.enseignants_tenant_classe) * 100) / 100 : null,
      eleves_par_salle: x.salles ? Math.round((x.eleves / x.salles) * 100) / 100 : null,
      var_eleves_pct: hp.eleves ? Math.round((x.eleves / hp.eleves - 1) * 10000) / 100 : null,
      var_maitres_pct: hp.maitres ? Math.round((x.enseignants_tenant_classe / hp.maitres - 1) * 10000) / 100 : null,
      ecoles_pct_2018: h0.ecoles ? Math.round((x.ecoles / h0.ecoles) * 10000) / 100 : null,
      pdi, pdi_pct_pop: pdi !== null && q.pop_2019 ? Math.round((pdi / q.pop_2019) * 10000) / 100 : null,
      paillote_min: hp.paillote_min ?? null, paillote_max: hp.paillote_max ?? null };
    h.ecart_var_eleves_maitres = h.var_eleves_pct !== null && h.var_maitres_pct !== null ? Math.round((h.var_eleves_pct - h.var_maitres_pct) * 100) / 100 : null;
    q.historique[a] = h;
    q.offre_2024 = { eleves: x.eleves, classes: x.classes, salles: x.salles, maitres: x.enseignants_tenant_classe,
      suppleants: x.suppleants, titulaires: x.titulaires, directeurs: x.directeurs, sans_classe: sansClasse,
      enseignants_total: h.enseignants_total };
  }
  if (!ah.includes(a)) ah.push(a);
  ah.sort();
  donnees.annees_projection = donnees.annees_projection.filter((y) => y > a);
  donnees.annees_sans_plan = (donnees.annees_sans_plan ?? []).filter((y) => y > a);
  const somme = (k) => donnees.provinces.reduce((t, q) => t + (q.historique[a]?.[k] ?? 0), 0);
  donnees.national[a] = { ...(donnees.national[prec] ?? {}), eleves: somme("eleves"), maitres: somme("maitres"),
    enseignants_total: somme("enseignants_total"), suppleants: somme("suppleants"), salles: somme("salles"),
    titulaires: somme("titulaires"), directeurs: somme("directeurs"), classes: somme("groupes_pedagogiques") };
  donnees.import = { annee: a };
  return donnees;
}
