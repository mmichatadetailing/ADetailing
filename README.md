# ADetailing Pilotage

Application interne de pilotage opérationnel et financier pour ADetailing Orange. L’application centralise la relation client, le planning, les coûts, les encaissements et la rentabilité. Les factures Henrri peuvent être associées comme justificatifs facultatifs ; les objectifs reposent sur les paiements réellement rattachés aux prestations.

## Démarrage rapide

Prérequis : Node.js 22 ou 24 et npm 11.

```bash
npm install
copy .env.example .env.local
npm run dev
```

Ouvrir `http://localhost:3000`. Sans variables Supabase, l’application démarre en **mode démonstration** : toutes les actions principales fonctionnent et sont persistées dans le navigateur. Les données peuvent être réinitialisées dans Paramètres.

## Commandes

```bash
npm run dev           # développement
npm run lint          # ESLint
npm run typecheck     # TypeScript strict
npm run test          # tests unitaires et d’intégration
npm run test:delivery # contrôles de fusion et de migrations automatiques
npm run test:e2e      # parcours Playwright desktop/mobile
npm run build         # build de production
npm run verify        # lint + typecheck + tests + build
npm run import:preview -- "chemin/vers/fichier.pdf"
```

Le script de prévisualisation nécessite que `npm run dev` soit lancé. Il accepte les PDF Henrri et les classeurs XLSX.

## Architecture

- `src/app` : routes App Router, pages et endpoints serveur.
- `src/lib/domain` : types, calculs en centimes, statuts et rapprochements.
- `src/lib/demo` : données fictives et store Zustand persistant.
- `src/lib/import` : parseur Henrri déterministe et importateur XLSX.
- `src/lib/supabase` : clients Supabase navigateur/serveur.
- `supabase/migrations` : schéma, contraintes, RLS, audit, storage privé.
- `docs` : déploiement, Google Calendar, import historique et périmètre.

## Variables d’environnement

Voir `.env.example`. Les variables `NEXT_PUBLIC_*` sont les seules exposables au navigateur. `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_CLIENT_SECRET`, `OAUTH_TOKEN_ENCRYPTION_KEY` et `CRON_SECRET` restent strictement côté serveur.

Pour générer la clé de chiffrement OAuth :

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Base Supabase

En production, suivre le [guide de publication automatique](docs/PUBLICATION.md). Les changements d’interface ne touchent pas la base. Pour vérifier manuellement ce qui reste à appliquer, sans rien écrire :

```bash
supabase link --project-ref <project-ref>
supabase migration list --linked
supabase db push --linked --dry-run
```

Pour une base neuve, examiner séparément les migrations initiales : elles créent les tables métier, les index, les buckets privés, les politiques RLS, les triggers d’audit et le provisionnement des nouveaux comptes. Les rôles initiaux sont `admin`, `partner` et `employee` ; seuls les administrateurs et associés gèrent l’équipe.

Une fois les variables Supabase renseignées et les migrations appliquées :

1. le premier utilisateur ouvre `/connexion` puis « Créer un compte » ;
2. il invite ses collaborateurs depuis `/equipe` ;
3. chaque collaborateur utilise son lien personnel, avec l’adresse e-mail invitée, pour créer son compte ou connecter un compte existant.

Tous les membres d’une entreprise chargent les mêmes clients, documents, prestations, réglages et indicateurs. Le canal de discussion général est partagé ; les conversations rattachées à un dossier sont filtrées par participants. Un compte invité dans plusieurs entreprises peut changer d’espace depuis le menu de compte.

## Données et confidentialité

Les données de démonstration sont fictives. Les fichiers `.pdf`, `.xlsx` et `private-fixtures/` sont ignorés par Git. Ne placez jamais les PDF clients réels dans un dépôt public.

Voir [fonctionnalités et limites](docs/FEATURES.md), [déploiement Vercel](docs/DEPLOYMENT.md), [Google Calendar](docs/GOOGLE_CALENDAR.md), [connexion et rapprochement Qonto](docs/QONTO.md) et [import historique](docs/IMPORT_GUIDE.md).
