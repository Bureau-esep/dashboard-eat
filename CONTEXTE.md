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

## État au 21/12/2026 midi (rien de poussé, rien d'appliqué en base)
- Fait en local (commit sur `main`, pas poussé) : `index.html` (cartes « Remplissage des dossiers », « Documents à signer », relance, case Valideur, signature équipage), `supabase/functions/eat-docs/index.ts` (routes sign-*, review réservée aux valideurs), `netlify.toml` (cache /supabase/* et CONTEXTE.md).
- Migration SQL **hors dépôt** (contient la clé mail) : `/home/claude/fn/2026-12-21_signatures_valideurs_relances.sql` — à appliquer, puis déployer eat-docs, puis tests SQL en transaction annulée, puis « pousse ».
- Liste des docs à signer : `docs` meta/`signdocs` (écrite par eat-docs seulement). Tests navigateur : `/home/claude/tests/run.py` (mock Supabase `mock.js`, 46 vérifs).
- Au 1er passage du cron, 1 alerte partira (Charles Aubert, ZIGS, invité le 18/12, pas activé).
- Fiche complète = 100 % (prénom, nom, régime, allergies — « aucune » accepté — pour chaque membre) ; avion complet = 100 % des champs, équipements compris. Même règle dans les étapes de l'espace équipage.
- ⚠ L'onglet « Guide » de l'espace équipage (fait le 21/12 dans la conversation « EAT Dashboard 16/12/26 ») n'est PAS dans ce dépôt (commit local de l'autre session, non poussé). À récupérer (patch) puis y ajouter l'étape « Signer les documents » avant tout push, sinon un des deux lots écrase l'autre.
