# Contexte condensé — Dashboard EAT (à relire avant chaque session, à tenir court)

## Socle
- App mono-fichier `index.html` (~9 300 lignes), Supabase `sjuyogpzuieqnrypwjgm`, Netlify https://dashboard-eat.netlify.app (push sur `main` = déploiement : **jamais sans « pousse »**, crédits limités, tester tout l'écran avant).
- Données : table `docs(col,id,data jsonb)` (crews, orgs, tasks, meta/settings…), `profiles(role: superadmin|admin|lecteur|lecteur_simple|equipage|attente, crew_id, org_id, mail_ok)`, `uploads` (pièces équipage), `crew_views` (vue équipage), `eat_private`, `eat_mail_errors`, `eat_reminders`.
- Fonctions edge : `eat-docs` (pièces → Drive eigsaero « EAT 2027 / Équipages / <éq> / À vérifier → Documents »), `eat-crew` (invitations `?bienvenue=`, suppression), `eat-mails` (envoi Gmail, clé `x-eat-key`).
- Mails SQL : `net.http_post` vers `eat-mails`. Cron : sauvegarde, rappels, récap, scan erreurs mail.
- Équipage : `members[]` {id, first, last, email, invitedAt, diet, allergy}. Compte activé = `auth.users.last_sign_in_at` non nul.
- Organisateurs : pas d'invitation (inscription libre puis rôle donné par super-admin).

## Chantier du 21/12/2026 (décisions d'Aurélien)
- Signatures manex / CGV / règlement sportif : option B (case + nom tapé + signature dessinée), **chaque membre** signe, nouvelle version = re-signature. PDF signé (page ajoutée) dans le Drive eigsaero `Équipages / <éq> / Signatures`. Docs à signer dans `EAT 2027 / Documents à signer`. Preuve en table `eat_signatures`.
- Valideurs : case « Valideur » par compte (page Comptes), super-admins toujours valideurs ; seuls eux valident/refusent les pièces.
- Export : feuille « Statut de remplissage » (comptes créés, fiche + avion, pièces, signatures) ; bouton « Relancer » → mail à **tous les membres** de l'équipage ; relance manuelle seulement (hebdo auto peut-être plus tard).
- Alerte 24 h : un mail par personne à eigsaero@gmail.com, **équipages seulement**.

## État au 21/12/2026 12 h 15 : EN LIGNE
- Poussé (commit 6e070c4, Netlify publié 12:13), migration appliquée, eat-docs v4 déployée (identique à `supabase/functions/eat-docs/index.ts`), cron `eat-invitations-24h` (h17).
- Vérifié après mise en ligne : 51 vérifs écran (mock, `/home/claude/tests/run.py`) + 15 vérifs SQL sur la vraie base (transaction annulée).
- Liste des docs à signer : `docs` meta/`signdocs` (écrite par eat-docs seulement). Aucun document publié, aucun valideur coché pour l'instant.
- Doc utilisateur : https://claude.ai/artifact/52s88UrRL3773Aavajat44
- Fiche complète = 100 % (prénom, nom, régime, allergies — « aucune » accepté) ; avion = 100 % des champs, équipements compris.
- Onglet « Guide » équipage fusionné (patch de l'autre session) : ne plus le pousser depuis là-bas.

## Lot du 21/12/2026 soir : dossier d'inscription en ligne (NON poussé, NON appliqué)
- Source : PDF « EAT_2027_Dossier_inscription_equipage » V1 du 10/12/2026 (sections A à H). Décisions : tout en ligne ; pièces = section G (18) ; « + Ajouter une pièce » visible dans le tableau des pièces ; fiche dossier à l'écran + PDF.
- Données : `crews.dossier` (A, F, H : h_e1..4, h_name, h_place, h_signedAt, h_byName, h_changedAt), `crews.dosM[mid]` (B sauf prénom/nom/régime/allergies qui restent dans `members`, + C préfixe `p_`), `crews.planeInfo` (D + E `occ_<eq>_p|model|occ|how`).
- RPC : `eat_crew_dossier_get(p_crew)` (équipage = le sien, orga = tout), `eat_crew_dossier_set(target, mid, key, val)` (équipage seulement, liste blanche `eat_dossier_keys`). Migration hors dépôt : `/home/claude/fn/2026-12-21b_dossier_en_ligne.sql` (+ défauts `eat_doc_keys`/`eat_doc_label` = 18 pièces).
- Pièces : portée `settings.docScope` (member|pilot|plane|crew, défauts DOC_SCOPE_DEF), validité `settings.docValid` (défaut DOC_VALID_DEF). « Chaque pilote » = rôle « pilote » dans `dosM`. Vue équipage : `docDefs` + rôles ; côté équipage `crewDocNames(v)`.
- eat-docs : accepte les clés « pièce~membre » (à redéployer).
- Front : onglet « Dossier » (schéma DOS_A…DOS_H), étapes « Remplir / Signer le dossier », fiche `dossierBox(cid)`, export `DOCS.dossier` (6 pages A4), relance et remplissage basés sur `dosState`.
- Tests : `/home/claude/tests/run.py` (51) + `run2.py` (25), serveur local `python3 -m http.server 8767` à relancer dans la même commande.
