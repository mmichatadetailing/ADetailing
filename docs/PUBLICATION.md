# Publication automatique

Codex pousse le travail demandé sur une branche `codex/…` et ouvre une PR du propriétaire vers `main`. Les questions et les enregistrements intermédiaires dans l’éditeur ne déclenchent pas de publication.

## GitHub et Vercel

1. **Validation ADetailing** teste la fusion avec la version de `main` visée : installation depuis le verrou npm, contrôles du déploiement, essai sur un PostgreSQL jetable, lint, types, tests métier, compilation et parcours navigateur sur ordinateur et mobile. S’il y a une migration, la chaîne SQL est aussi essayée sur un Supabase local au runner. Aucun compte de production n’est utilisé.
2. **Fusion des changements validés** tourne côté GitHub, même si le PC est éteint. Seule une PR interne, non brouillon, de branche `codex/…`, ouverte par le propriétaire du dépôt, est éligible. Le job ne charge que le code présent sur la branche de confiance, ne télécharge aucun artefact de PR et ne conserve pas d’identifiants Git. Il vérifie le résultat du job, les révisions de la PR et de sa base, les fichiers et les règles GitHub, puis fusionne avec vérification de la tête. Aucun push direct sur `main`, privilège administrateur, approbation automatique de revue ou changement global de permissions. Vercel reste relié à `main`.
3. Le résumé du job indique pourquoi une PR n’a pas été fusionnée. Une PR en brouillon ou portant le label `publication-manuelle` ne peut pas être fusionnée par ce job. Une branche dépassée doit être actualisée et retestée. Les scripts de publication, workflows, dépendances, modifications d’accès et zones serveur sensibles passent en revue explicite. Pour un autre type de fichier non reconnu, le comportement par défaut est aussi l’arrêt.

La première installation, ou une modification du mécanisme de publication lui-même, ne s’auto-approuve pas : après accord et succès de la CI, la fusion initiale est faite sur la PR et le SHA effectivement testé. La protection de branche native de GitHub, si configurée, reste applicable : le job n’accorde aucun droit de contournement.

## Supabase : configuration unique

Dans **Settings → Environments → supabase-production**, le propriétaire réserve l’environnement à la branche de déploiement `main`. Dans cet **environnement**, pas dans les variables du site ni dans le dépôt public :

- Variable `SUPABASE_PROJECT_REF` : la référence exacte du projet de production.
- Secret `SUPABASE_DB_URL` : l’URL PostgreSQL de **Connect → Session pooler**, port 5432, pour la base `postgres`, avec le mot de passe encodé dans l’URL. Ne pas utiliser le transaction pooler (6543), une clé API ou une clé `service_role`. L’hôte direct Supabase est aussi accepté si accessible depuis le runner. TLS est obligatoire.

Ne pas communiquer le secret dans le chat. Ces réglages ne sont pas créés par le code. En leur absence, l’application peut être publiée sans migration ; un déploiement SQL échoue avant toute écriture. Ne pas configurer un second mécanisme concurrent d’application automatique des migrations sur la même base.

## Ce qui peut partir sans confirmation

- Sans nouveau fichier dans `supabase/migrations/`, aucune connexion à la base pour un push ordinaire.
- Une migration ajoutée en fin d’historique peut créer un index simple non unique, ou ajouter une colonne nullable de type simple, sans valeur par défaut, sur une table métier reconnue. Pas de modification des anciennes migrations.
- Après fusion, **Migrations Supabase** revalide la révision et lit les versions réellement installées. Si le lot entier est sûr : essai à blanc, application, puis nouvelle lecture de l’historique. Une relance à jour n’écrit rien. Les anciens SQL ne sont jamais rejoués dans la copie d’exécution.
- Le job est appelé explicitement après une fusion par le robot : il ne dépend pas du déclenchement éventuel d’un deuxième événement `push`. Les déploiements sont sérialisés.

## Si un accord est nécessaire

Une suppression, une réécriture de données, un changement de rôles/RLS ou un SQL non reconnu (fonction, SQL dynamique, trigger, nouvelle table exposée…) **bloque tout le lot**. Un historique divergent, une ancienne migration manquante, un projet inattendu ou une connexion non chiffrée bloquent aussi. Aucun workflow ne comporte de flag pour forcer le passage.

1. Examiner les fichiers exacts, la PR, le projet et les effets prévus ; pour une opération sensible, présenter à Melvyn le périmètre et le plan de récupération avant de solliciter son accord.
2. Après son accord explicite seulement, contrôler à nouveau la tête de PR, le projet, les versions et le plan de la CLI (`supabase migration list --linked`, puis `supabase db push --linked --dry-run`). Si le lot ou sa révision a changé, redemander l’accord. Ne pas exécuter des migrations supplémentaires par opportunité.
3. Appliquer le lot approuvé depuis une révision vérifiée, revérifier l’historique et coordonner la fusion avec le schéma attendu par le site. Ne pas lancer `db reset`, `migration repair` ou un seed sur la production. Après une panne de connexion ou la configuration des secrets, on peut relancer **Migrations Supabase → Run workflow → main** ; les mêmes contrôles s’appliquent.
