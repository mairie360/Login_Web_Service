# Login_Web_Service — Documentation technique

## UI partagée 2.9.0 — MAIR-1261

Le front épingle `@mairie360/lib-components@3.1.2` (entrées 3.0.0 à 3.1.2 de `tests/fixtures/shared-ui-releases.json` ; la 3.1.2 rend `DropdownMenu` utilisable au clavier, que Login n’affiche pas, MAIR-1506 ; la 3.0.2 signale les violations de CSP par la seule Reporting API ; la 3.0.1 donne au titre de page son interligne sans `!important`, pour que l’espacement de texte de l’utilisateur s’applique, RGAA 10.12). La version 3 garde les cookies de session sur l’hôte de Login et les transmet par `/api/auth/handoff` (MAIR-1287), se passe de tout attribut `style` et signale les violations de la CSP (MAIR-1307) : la boîte d’un champ porte la couleur du texte, l’input en hérite.

Le front épingle `@mairie360/lib-components@2.9.0` (entrées 2.8.0 et 2.9.0 ajoutées à `tests/fixtures/shared-ui-releases.json`). Les changements 2.7 → 2.9 ne touchent aucun composant rendu par Login, hormis le `municipal-theme.css` partagé. Les routes de connexion et de changement forcé renvoient désormais une `description` à côté de `message` pour une connexion refusée (401) et un nouveau mot de passe refusé (400) ; `use-login-form.ts` l’affiche en seconde ligne de l’`ErrorAlert`.

## Pied de page partagé — MAIR-180

Le paquet est épinglé à `@mairie360/lib-components@0.6.8`, publié par
[la publication réussie de 0.6.8](https://github.com/mairie360/lib-components/actions/runs/36836970818), qui inclut la correction du pied de page #388.
Login reste une page de connexion seule : aucun AppShell, header, sidebar ou footer
n’est ajouté par cette mise à jour.
Les contrats, les API/BFF et les approbations de déploiement sont inchangés.
Le suivi de l’adoption reste dans [l’issue partagée #387](https://github.com/mairie360/lib-components/issues/387).

## Destinations frontend explicites (MAIR-177, MAIR-360)

Les redirections utilisent uniquement des URL HTTP(S) configurées, sans
identifiants intégrés. Aucun repli implicite vers localhost. Renseigner à
l’exécution les variables existantes `LOGIN_FRONT_URL` (fronts protégés) et
`DASHBOARD_FRONT_URL` (destination par défaut de Login), même en local. Login
accepte toujours un retour vers un front autorisé si sa destination par défaut
manque. Sans destination Login valide, le middleware répond 503 sans cache ;
Login affiche un état indisponible sans formulaire si aucune destination ne
peut être résolue. La variable existante `DASHBOARD_FRONT_URL` doit être fournie
à Login dans chaque environnement ; aucun contrat API/BFF ni secret ajouté.


[Présentation du module](module.md) · [English](../en/technical.md) · [README](../../README.md)

## Architecture et traitement des requêtes

Application Next.js 16.4.5, React 19 et TypeScript utilisant l’App Router. Le navigateur appelle des routes de même origine ; le serveur Next.js appelle directement l’**API d’authentification** (`Auth_API`). Il n’y a pas de BFF entre les deux.

```mermaid
flowchart LR
  Browser --> Next["Login_Web_Service"]
  Next --> API["Auth_API"]
```

La page valide son paramètre `redirect` côté serveur : seule une URL HTTP(S) absolue dont l’origine correspond à un `*_FRONT_URL` configuré est acceptée ; sinon elle utilise `DASHBOARD_FRONT_URL`. La destination validée sert après la connexion normale et après le changement de mot de passe de première connexion. `/api/auth/login` vérifie le format de l’e-mail et la présence du mot de passe avant d’appeler l’API, puis envoie l’e-mail, le mot de passe et le user-agent comme `device_info` (`Navigateur inconnu` si le navigateur n’en envoie pas) à `POST /api/v1/auth/login`. Un 412 avec jeton devient une réponse `requiresPasswordChange` ; un `202` (`2fa_required`, `2fa_setup_required`) garde son jeton dans un cookie HttpOnly et ouvre la seconde étape ou l’enrôlement obligatoire. Un succès livre la session dans l’en-tête de réponse `Authorization: Bearer` (JWT d’accès) et dans le corps (`refresh_token`) : le handler en fait les cookies HttpOnly partagés et ne les envoie jamais au JavaScript du navigateur. Le changement de mot de passe convertit `newPassword` en `new_password` et transmet le jeton temporaire ; un 401 ou un 403 (jeton refusé, expiré, ou compte qui n’est plus en première connexion) l’efface et demande de se reconnecter. Les statuts amont sont conservés, mais le message affiché est choisi par le front selon le statut : l’API refuse en `text/plain` avec des textes techniques en anglais, jamais affichés. Trois de ces textes sont lus pour distinguer un refus d’un code erroné (`src/lib/auth-refusal.ts`) : `Invalid or expired login token.`, `Invalid or expired enrolment token.` (l’agent repart du mot de passe) et `Backup code already used.`.

Les écrans affichés juste après une connexion appellent l’API avec la session qui vient d’être ouverte (le cookie d’accès de Login envoyé comme jeton Bearer) : la proposition de passkey (`/api/passkeys*` → `/api/v1/user/me/passkeys/…` ; les options de création portent le mot de passe avec lequel l’agent vient de se connecter, `{ currentPassword }` → `current_password`, car une session seule ne démarre aucun enregistrement, et la proposition n’est pas affichée quand aucun mot de passe n’a été saisi) et l’alerte d’activité inhabituelle (`/api/security-alert*` → `/api/v1/user/me/security-alert/…`).

Une réinitialisation de mot de passe sur un compte qui a, ou doit enrôler, un second facteur reçoit un `202` de l’API : le mot de passe est changé mais aucune session n’est ouverte. `/api/auth/reset-password` répond alors `{ success: true, signInRequired: true }` sans aucun cookie, et la page envoie l’agent vers la connexion, qui déroule la seconde étape avec le nouveau mot de passe.

Un nouveau mot de passe utilisé récemment (l’actuel ou l’un des cinq derniers) est refusé par l’API avec `409 text/plain` `password_reused: …` sur `force_change_password` et `reset_password` (MAIR-1417). `/api/auth/force-change-password` et `/api/auth/reset-password` répondent `409 { message: "Ce mot de passe a déjà été utilisé, choisissez-en un nouveau." }` : le jeton à usage unique n’est pas consommé, donc le cookie `passwordChangeToken` est conservé, aucun `restartLogin` n’est envoyé et le lien de réinitialisation reste valable. Les deux écrans affichent ce seul message et gardent la saisie ; un autre `409` garde le message générique.

Le lien d’un changement d’adresse e-mail (`<PUBLIC_URL>/confirm-email?token=<token>`, envoyé par l’API métier quand l’agent demande une nouvelle adresse dans Paramètres) ouvre `/confirm-email` (MAIR-1512). L’ouvrir n’envoie rien : le jeton ne sert qu’une fois et les analyseurs de messagerie ouvrent les liens, donc seul le bouton appelle `POST /api/auth/confirm-email`, qui transmet `{ token }` à `POST /api/v1/auth/confirm_email`. Aucune session n’est nécessaire, ouverte ni fermée, et aucun cookie n’est modifié. L’API refuse en `text/plain` ; la route garde son statut et la page affiche son propre message (`src/lib/email-confirmation.ts`) :

| Réponse | Ce que la page affiche | Nouvel essai |
| --- | --- | --- |
| 200 | la nouvelle adresse est l’adresse de connexion, lien vers la connexion | non |
| jeton absent ou malformé | lien incomplet, rouvrir le lien reçu (aussi après un rechargement : le jeton quitte la barre d’adresse) | non |
| 400, 401 | lien expiré ou déjà utilisé, se connecter avec la nouvelle adresse ou refaire la demande dans Paramètres | non |
| 409 | l’adresse a été prise entre-temps par un autre compte, en demander une autre dans Paramètres | non |
| 429 | trop de tentatives, avec le délai `Retry-After` ; cet essai ne consomme pas le lien | oui |
| 5xx, délai dépassé, réseau | la confirmation n’a pas abouti | oui |

L’API consomme le jeton avant d’écrire l’adresse : après un 5xx ou un délai dépassé, un second essai peut répondre 401 alors que l’adresse a changé, ou alors qu’elle n’a pas changé. Un 429 peut aussi suivre un tel échec. C’est pourquoi aucun de ces messages n’affirme que l’adresse ou le lien est intact. La page et ses réponses sont en `no-store` et `no-referrer`, comme la réinitialisation du mot de passe.

Le proxy générique lit le contrat OpenAPI versionné et ne relaie que les sondes de l’API (`/health`, `/ready`, voir plus bas). Il filtre les en-têtes de transport, désactive le cache et ne suit pas les redirections. Son délai maximal est de 15 secondes.

## Données et persistance

Ce dépôt ne définit aucune base de données. L’API d’authentification porte l’état de la connexion : elle vérifie les mots de passe, les seconds facteurs et les passkeys dans PostgreSQL, garde les jetons à usage unique et l’état des sessions dans Redis, signe les JWT de session et envoie les liens de récupération par e-mail. Les comptes, les rôles et toute l’administration relèvent de l’API métier, que ce front n’appelle jamais.

L’état React gère l’affichage et les opérations en cours. Le seul état que ce front conserve est dans des cookies : la paire de session propre à Login (`__Host-accessToken` / `__Secure-refreshToken` en production, `accessToken` / `refreshToken` sinon) et les jetons de courte durée d’une connexion en cours (`passwordChangeToken`, `twoFactorToken`, `twoFactorSetupToken`).

## Installation et lancement local

Utiliser Node.js 24.21.0 (la version épinglée en CI et dans Docker) pour reproduire le job de contrats et npm avec le fichier de verrouillage versionné. Les versions des autres jobs et de Docker sont précisées plus bas.

Les dépendances privées `@mairie360/*` nécessitent un accès GitHub Packages. Configurer `NODE_AUTH_TOKEN` dans l’environnement avec un jeton autorisé à lire ces packages, conformément à `.npmrc`. Ne pas enregistrer la valeur dans Git.

```bash
npm ci
```

Créer `.env.local` à la racine. Exemple pour une API d’authentification exécutée sur la même machine :

```dotenv
AUTH_API_URL=http://localhost:3007
DASHBOARD_FRONT_URL=http://localhost:5008/
PROJECT_FRONT_URL=http://localhost:5001/
```

Démarrer l’API d’authentification, seul service appelé par ce web service, puis lancer le web service. Le port `5000` ci-dessous est un choix local explicite pour éviter les collisions ; il ne décrit pas les ports de tous les fichiers Compose.

```bash
npm run dev -- --port 5000
```

Ouvrir `http://localhost:5000`. Pour exécuter le build avec le script Next.js:

```bash
npm run build
npm run start -- --port 5000
```

## Configuration

Les valeurs ci-dessous sont des exemples locaux ou des comportements explicitement indiqués, pas des identifiants de production.

| Variable ou priorité | Exemple / repli indiqué | Rôle |
| --- | --- | --- |
| `AUTH_API_URL` | http://localhost:3007 | URL de base de l’API d’authentification, seul amont ; une URL HTTP(S) explicite, sans identifiants, paramètres ni fragment. Une configuration absente ou invalide renvoie un 503 non mis en cache, sans appel amont. `BFF_USER_API_URL` / `USER_BFF_URL` ne sont plus lues. |
| `COOKIE_DOMAIN` | — | Domaine parent sur lequel les anciens fronts partageaient leurs cookies. Facultatif : les cookies de session sont limités à l’hôte ; s’il est défini, les `accessToken` / `refreshToken` restés sur ce domaine sont expirés à chaque connexion. |
| `TRUST_INGRESS_IP_HEADERS` | `false` | Mettre `true` uniquement quand le front n’est joignable que par un ingress qui maîtrise `X-Forwarded-For` et `X-Real-IP` (accès direct aux pods bloqué). Les routes de connexion, de changement de mot de passe, de session et le proxy relaient alors ces en-têtes à l’API d’authentification, qui limite le débit par adresse cliente. Les requêtes directes ou locales les écartent par défaut. L’API doit de son côté faire confiance à ce front comme proxy (`TRUSTED_PROXIES`) ; ce drapeau ne la configure pas. |
| `DASHBOARD_FRONT_URL` | — | Destination par défaut si `redirect` est absent ou invalide. Nécessaire sauf retour explicite autorisé. |
| `PROJECT_FRONT_URL` | — | Origine Projects autorisée pour un `redirect` explicite ; ce n’est plus le repli. |
| `*_FRONT_URL` | — | Origines publiques des fronts acceptées pour `redirect`, lues à l’exécution côté serveur. |
| `FEATURE_FLAGS` | `*` dans toutes les stacks locales et de test | Drapeaux de fonctionnalité de l’instance (MAIR-1463), lus par le serveur à chaque requête : noms séparés par des virgules, ou `*` pour toutes. Absente ou vide, toute fonctionnalité est désactivée. Jamais une variable `NEXT_PUBLIC_*` : l’image est promue sans reconstruction. |

Dans un conteneur, `localhost` désigne le conteneur lui-même. Utiliser le nom DNS du service de l’API sur le réseau Docker (`http://auth-api:3000` dans les fichiers Compose de ce dépôt) ou une adresse hôte joignable.

## Drapeaux de fonctionnalité (MAIR-1463)

Une fonctionnalité est livrée désactivée tant que la recette ne l’a pas validée (épopée MAIR-1457). Les drapeaux de l’instance viennent de `FEATURE_FLAGS`, que le chart Helm de Deploiment injecte dans chaque front (`*` en dev et en staging, la liste validée en prod) ; les stacks docker compose de ce dépôt fixent `*`. Un nom de drapeau est en minuscules kebab-case, nommé d’après la fonctionnalité (`magic-link`), jamais un numéro de ticket, et déclaré dans `features.yaml` de Deploiment ; une entrée invalide est ignorée avec un avertissement, un nom qu’aucun code ne vérifie n’active rien.

- `src/lib/feature-flags.ts` : `parseFeatureFlags`, `readFeatureFlags` (l’environnement du serveur, à chaque requête), `isFeatureEnabled`, et la forme sérialisable `{ all, names }`.
- Le layout racine lit les drapeaux côté serveur et les transmet à `FeatureFlagsProvider` (`src/components/FeatureFlagsProvider`, avec `useFeature(name)`) ; le layout lui-même (pied de page) peut tester `isFeatureEnabled` directement.
- Un bouton, un lien ou un bloc : l’envelopper dans `<Feature name="…">` (`src/components/Feature`, `fallback` facultatif). Une fonctionnalité désactivée ne laisse rien dans le DOM ; envelopper tout le `li` ou la région, pour ne laisser ni élément de liste ni repère vide.
- Une page : appeler `requireFeature('…')` (`src/lib/require-feature.ts`) en premier dans son composant serveur : un accès direct répond la 404 de Next. Les routes de l’API d’authentification d’une fonctionnalité désactivée répondent 404 côté API.

## Routes et contrat de données

Inventaire extrait de `contracts/openapi.json`, reconstruit depuis le paquet publié `@mairie360/auth-api-openapi` épinglé dans `package.json`. Remplacer les paramètres entre accolades par des identifiants réels. Les types détaillés et les champs obligatoires sont définis dans ce contrat. Le paquet (sortie orval) ne type que les réponses de succès, notées `2XX` : les refus (texte brut), les formats et les en-têtes de réponse n’en font pas partie.

Le navigateur n’atteint jamais ces opérations directement, sauf les deux sondes. Toute opération qui ouvre, renouvelle ou ferme une session répond des jetons dans un en-tête ou un corps : elle n’est donc appelée que par les route handlers de `src/app/api/`, qui gardent les jetons dans des cookies HttpOnly. Le relais générique (`src/app/[...path]/route.ts`) ne sert que sa liste blanche (`src/lib/relayed-paths.ts`) : `/health` et `/ready`. Tout autre chemin, opérations du contrat comprises, répond 404 sans contacter l’API ; une méthode que le contrat ne déclare pas répond 405. Les routes métier que l’ancien BFF relayait (`/me`, `/session/me`, `/check_apis`, `/admin/*`) ont disparu : les autres fronts les lisent par leur propre BFF.

| Méthode | Chemin | Corps déclaré | Statuts déclarés |
| --- | --- | --- | --- |
| POST | `/api/v1/auth/2fa/confirm` | application/json | 2XX |
| POST | `/api/v1/auth/2fa/setup` | application/json | 2XX |
| POST | `/api/v1/auth/confirm_email` | application/json | 2XX |
| POST | `/api/v1/auth/force_change_password` | application/json | 2XX |
| POST | `/api/v1/auth/forgot_password` | application/json | 2XX |
| GET | `/api/v1/auth/jwks` | — | 2XX |
| POST | `/api/v1/auth/login` | application/json | 2XX |
| POST | `/api/v1/auth/login/2fa` | application/json | 2XX |
| POST | `/api/v1/auth/logout` | application/json | 2XX |
| POST | `/api/v1/auth/passkey` | application/json | 2XX |
| POST | `/api/v1/auth/passkey/options` | — | 2XX |
| POST | `/api/v1/auth/passkey/setup` | application/json | 2XX |
| POST | `/api/v1/auth/passkey/setup/options` | application/json | 2XX |
| POST | `/api/v1/auth/reset_password` | application/json | 2XX |
| POST | `/api/v1/sessions/refresh` | application/json | 2XX |
| POST | `/api/v1/user/me/passkeys/` | application/json | 2XX |
| POST | `/api/v1/user/me/passkeys/options/` | — | 2XX |
| PATCH | `/api/v1/user/me/passkeys/{id}/` | application/json | 2XX |
| GET | `/api/v1/user/me/security-alert/` | — | 2XX |
| POST | `/api/v1/user/me/security-alert/{alertId}/acknowledge/` | — | 2XX |
| GET | `/health` | — | 2XX |
| GET | `/ready` | — | 2XX |

### Pages et adaptateurs locaux

| Page | Source |
| --- | --- |
| `/` | [src/app/page.tsx](../../src/app/page.tsx) |
| `/confirm-email` | [src/app/confirm-email/page.tsx](../../src/app/confirm-email/page.tsx) |

| Méthode | Route locale | Source |
| --- | --- | --- |
| POST | `/api/auth/confirm-email` | [src/app/api/auth/confirm-email/route.ts](../../src/app/api/auth/confirm-email/route.ts) |
| POST | `/api/auth/force-change-password` | [src/app/api/auth/force-change-password/route.ts](../../src/app/api/auth/force-change-password/route.ts) |
| POST | `/api/auth/force_change_password` | [src/app/api/auth/force_change_password/route.ts](../../src/app/api/auth/force_change_password/route.ts) |
| POST | `/api/auth/login` | [src/app/api/auth/login/route.ts](../../src/app/api/auth/login/route.ts) |
| POST | `/api/auth/login/2fa` | [src/app/api/auth/login/2fa/route.ts](../../src/app/api/auth/login/2fa/route.ts) |
| POST | `/api/auth/2fa/setup` | [src/app/api/auth/2fa/setup/route.ts](../../src/app/api/auth/2fa/setup/route.ts) |
| POST | `/api/auth/2fa/confirm` | [src/app/api/auth/2fa/confirm/route.ts](../../src/app/api/auth/2fa/confirm/route.ts) |
| POST | `/api/auth/passkey/options` | [src/app/api/auth/passkey/options/route.ts](../../src/app/api/auth/passkey/options/route.ts) |
| POST | `/api/auth/passkey` | [src/app/api/auth/passkey/route.ts](../../src/app/api/auth/passkey/route.ts) |
| POST | `/api/passkeys/options` | [src/app/api/passkeys/options/route.ts](../../src/app/api/passkeys/options/route.ts) |
| POST | `/api/passkeys` | [src/app/api/passkeys/route.ts](../../src/app/api/passkeys/route.ts) |
| POST | `/api/passkeys/name` | [src/app/api/passkeys/name/route.ts](../../src/app/api/passkeys/name/route.ts) |
| GET | `/api/security-alert` | [src/app/api/security-alert/route.ts](../../src/app/api/security-alert/route.ts) |
| POST | `/api/security-alert/acknowledge` | [src/app/api/security-alert/acknowledge/route.ts](../../src/app/api/security-alert/acknowledge/route.ts) |


## Session, permissions et erreurs

La page de connexion n'a plus d'écran de déconnexion ni de reprise de session (MAIR-900), et ne sert plus
`POST /api/auth/logout` ni `POST /api/auth/refresh` : le front unique renouvelle et ferme sa session par son BFF.
Aucun route handler, proxy, contrat publié ou règle de cookie ne change.

Les tests HTTP du vrai consommateur chargent `Login.tsx` et `Logout.tsx` avec
les source maps TSX embarquées : la couverture Node mesure leurs vraies
lignes source. Les seuils existants de 60 % restent inchangés. Les statuts
d'erreur mockés sont des exceptions explicites au contrat avec corps
`ErrorResponse` validé. La recette native loopback utilise des cookies
jetables, sans certifier une authentification réelle, une révocation globale
ou un déploiement. Les travaux RGAA restent séparés ; les contrôles déjà
sur main ne sont ni désactivés ni reconfigurés.

Les mutations d’authentification du navigateur exigent `Sec-Fetch-Site: same-origin`. Un en-tête `Origin` fourni doit correspondre au `LOGIN_FRONT_URL` public, ou à l’origine de la requête quand cette URL n’est pas définie. Les POST de connexion et de changement de mot de passe exigent le type `application/json` (un charset est accepté). Les handlers appliquent ces contrôles avant de lire un corps ou de contacter l’API d’authentification. Des métadonnées d’origine invalides renvoient un 403 non mis en cache ; un type de formulaire simple renvoie un 415 non mis en cache. Aucun de ces refus ne modifie un cookie.

Les cookies de session sont limités à l’hôte (sans `Domain`) : `__Host-accessToken` (chemin `/`) et `__Secure-refreshToken` (chemin `/api`) en production, `accessToken` / `refreshToken` en développement. Ils sont HttpOnly, SameSite strict et Secure en production. Sa durée ne dépasse jamais l’expiration `exp` du JWT ni 24 heures ; un jeton opaque ou mal formé reçoit une durée d’une heure, et un JWT expiré est refusé. Les handlers de connexion lisent la session que livre l’API d’authentification (`src/lib/auth-api-session.ts`) : le JWT d’accès de l’en-tête de réponse `Authorization: Bearer` et le `refresh_token` du corps, puis appliquent les portées de cookie propres au front. Un en-tête ou un jeton absent ou mal formé n’ouvre aucune session (502), et les cookies posés par l’amont ne sont jamais repris ni transmis.

Le refresh token reste dans le cookie de rafraîchissement séparé décrit plus haut (chemin `/api`, limité à l’hôte comme le cookie d’accès). Le front unique renouvelle et ferme la session par son BFF ; Login ne fait ni l’un ni l’autre. Les stacks de test lancent l’API d’authentification et la base sur le tag mobile de l’étape testée, `${UPSTREAM_TAG:-dev}`.

Le proxy générique répond 400 pour un chemin invalide, 404 pour un chemin hors de sa liste blanche, 405 pour une méthode interdite et 502 quand l’API est injoignable ou dépasse le délai. Les réponses des sondes sont conservées.

Toutes les réponses portent `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` et `Cross-Origin-Resource-Policy`, `Cross-Origin-Embedder-Policy` et `Cross-Origin-Opener-Policy` (`next.config.ts`), et `X-Powered-By` est désactivé. [src/middleware.ts](../../src/middleware.ts) ajoute sur chaque page une `Content-Security-Policy` avec un nonce propre à chaque requête (la page de connexion est publique, il n'y a pas de garde d'authentification), que Next.js applique à ses scripts. Les pages sont donc rendues à la demande (`dynamic = "force-dynamic"` dans le layout). Les feuilles de style sont limitées à l'origine et au nonce ; les attributs `style` sont refusés (`style-src-attr 'none'`, lib-components 3, MAIR-1307 : les composants partagés passent par des classes) et chaque violation est signalée à `POST /api/csp-report` (`report-to csp-endpoint` avec l’en-tête `Reporting-Endpoints` ; depuis lib-components 3.0.2 plus de `report-uri`, que ZAP signale comme obsolète, donc les navigateurs sans Reporting API n’envoient pas de rapport), qui journalise la directive, l’origine ou le mot-clé bloqué et le chemin de la page, rien d’autre ; et `next dev` autorise aussi `'unsafe-eval'`. Toute nouvelle ressource externe (image, police, API appelée depuis le navigateur) doit être ajoutée à la politique dans `src/lib/content-security-policy.ts`.

## Synchronisation et vérifications

Le seul contrat est celui de l’API d’authentification, tel que **publié** dans `@mairie360/auth-api-openapi`, épinglé à une version exacte : une release `X.Y.Z`, ou le paquet `0.0.0-dev-<sha7>` que la CICD publie pour chaque commit du `main` de l’API, ou, une fois ce commit passé en staging, son paquet `0.0.0-staging.<sha7>` (jamais une plage, jamais une copie d’un checkout de l’API, qui peut être en avance sur ce qui est publié). Après une nouvelle release ou un nouveau paquet dev de l’API :

```bash
npm install --save-exact @mairie360/auth-api-openapi@<version>
npm run contracts:sync
npm run contracts:check
npm test
npm run lint
npm run build
```

Le paquet contient du TypeScript orval, pas d’`openapi.json` : [scripts/orval-contract.mjs](../../scripts/orval-contract.mjs) en reconstruit le document OpenAPI et `contracts:sync` l’écrit dans `contracts/openapi.json` (lu par le proxy et les tests). `contracts:check` échoue si la version n’est pas une version exacte acceptée ([scripts/contract-version.mjs](../../scripts/contract-version.mjs)), si le paquet installé diffère de `package.json`, si un paquet `@mairie360/bff-*-openapi` apparaît (ce front n’a pas de BFF) ou si l’instantané est périmé. Les route handlers importent leurs types depuis `@mairie360/auth-api-openapi/model` et leurs chemins depuis les helpers `get…Url()` du paquet (`src/lib/auth-api.ts`). Les fichiers `docker-compose*.yml` ne bougent pas : ils lancent `auth-api` sur `${UPSTREAM_TAG:-dev}`.

Une pull request peut aussi épingler `0.0.0-pr-<n>-<sha7>`, la préversion que la CICD publie pour une pull request ouverte de l’API (MAIR-1244), pour tester un changement de contrat avant sa fusion ; la vérification `contract_pins` de mairie360/CICD échoue tant qu’elle n’est pas remplacée par la `0.0.0-dev-<sha7>` du commit de fusion.

Les tests unitaires exécutent les route handlers et le proxy avec le vrai `fetch` contre une fausse API d’authentification servie en HTTP ([tests/support/contract-mock-server.cjs](../../tests/support/contract-mock-server.cjs)) et pilotée par `contracts/openapi.json` : toute requête hors contrat (chemin, méthode, paramètre, corps), tout succès mocké non conforme à son schéma ou tout appel vers une autre origine fait échouer le test. Les refus, que le paquet ne type pas, sont mockés tels que l’API les envoie : en `text/plain`. [tests/network-calls.test.cjs](../../tests/network-calls.test.cjs) recense chaque `fetch` du code et échoue sur un appel qui n’est ni une opération déclarée atteinte par `authApiUrl()` ni un route handler de même origine, ainsi que sur toute variable d’amont autre que `AUTH_API_URL`.

Pour une modification purement documentaire, vérifier les liens, l’exactitude dans les deux langues et `git diff --check` ; ne pas régénérer les contrats sans changer la version du paquet.

## CI/CD et exécution Docker

Le job `contracts.yml` utilise Node.js 24.21.0 avec checkout et setup-node épinglés par commits immuables. Il s’exécute sur pull request, lancement manuel et push vers `main` uniquement (MAIR-436); il installe avec `npm ci`, contrôle les contrats et lance les tests dédiés.

`cicd.yml` appelle `mairie360/CICD/.github/workflows/frontend-cicd.yml` épinglé sur un commit CICD, avec le même `cicd_version` et `node_version: "24.21.0"`. Il s’exécute sur les pull requests, au déclenchement manuel et sur les push vers `main` uniquement ; son jeton est en lecture seule par défaut et seul le job qui appelle le pipeline de release reçoit les droits d’écriture `contents`, `packages` et `id-token` (MAIR-436, `tests/workflow-permissions.test.cjs`). Les étapes réutilisables et les environnements GitHub déterminent les contrôles, publications et déploiements effectifs.

Le lint et le build sont assurés par la CICD frontend partagée sur Node.js 24.21.0. Le doublon `nextjs.yml` est supprimé pour MAIR-403. Les workflows distincts de cohérence de contrat et de dérogation Dev, les contrôles requis, scanners, environnements et approbations sont conservés.

Le Dockerfile épingle `NODE_VERSION=24.21.0` bookworm-slim par digest et le build Next.js `standalone` ; la commande de l’image est `["node", "server.js"]` avec l’utilisateur non-root `nextjs`. Le port de l’image et les mappings Compose peuvent différer du port local proposé plus haut.

Avant un lancement Docker, vérifier les variables de service, les secrets de build et les réseaux dans les fichiers du dépôt. Une CI verte valide ses jobs; elle ne prouve pas la disponibilité des services métier dans un environnement distant.

### Comparaison avec l’artefact (MAIR-1389, epic MAIR-1386)

Le job `design_match` de la CI (mairie360/CICD `actions/design-match`, informatif jusqu’à la correction des écarts)
compare les écrans à l’artefact « Login Mairie360 » ; son résumé donne, par frame, la part de pixels différents,
les textes dont le style calculé diffère (regroupés par composant de la lib) et les variables `--mairie-*` qui
diffèrent. Tout ce dont il a besoin est dans `design-match/` :

- `artifact/index.html` : la copie de l’artefact (privé sur claude.ai, la CI ne peut pas le télécharger), recopiée
  quand l’artefact est validé.
- `artifact/maquette/frames.js` : les frames du parcours de connexion (`connexion/<vue>/<état>/clair`). L’artefact
  n’a pas encore de mode « Maquette » : ce fichier est écrit ici, le moteur l’injecte avec son pilote de référence
  dans la page (plan `inject: true`), et il passe dans l’artefact (avec `maquette/driver.js` et `maquette.html`) à
  sa prochaine validation.
- `design-match.json` : le plan, frame → route, scénario de l’API simulée et étapes ; `skip` dit pourquoi une frame
  n’est pas comparée (la fenêtre WebAuthn du navigateur, l’alerte après une connexion réussie, la déclaration
  d’accessibilité).
- `mock-auth-api.mjs` + `dataset.mjs` + `contract-sample.mjs` : l’API d’authentification simulée (ce front n’a pas
  de BFF). Selon le scénario (`default`, `refused`, `unavailable`, `first-connection`, `two-factor`,
  `setup-required`), elle répond à la connexion comme l’API, et la plus petite réponse du contrat ailleurs.
  `tests/design-match-dataset.test.cjs` valide les réponses contre `contracts/openapi.json`.
- `start.mjs` : l’API simulée sur 4011 et le serveur standalone du build sur 5000.

En local : `npm run build`, `node design-match/start.mjs`, puis depuis un checkout de mairie360/CICD
`node actions/design-match/run.mjs --plan <front>/design-match/design-match.json --out /tmp/design-match`.

Première mesure (15/12/2026, lib-components 2.15.1, 11 frames comparées, 3 sautées) : la racine de la page était à
17 px (la règle `html:has(body.mairie-ui)` de la lib l’emportait sur les 16 px de MAIR-1261 ; `globals.css` répète
désormais ce sélecteur). Ce qui reste vient des composants de la lib et est listé dans MAIR-1389 : titre de page en
750 / -0,4 px (artefact 700 / -0,2 px), boutons et liens en 600 (550), pied de page en 14 px / 500 (12 px / 400),
libellés des champs et marque d’obligation en 16 px / 400 (14 px / 500), « Mot de passe oublié ? » en 14 px
(16 px), couleur du bouton passkey.

Règles des feuilles, tenues par `tests/styles-guard.test.cjs` : pas de `font-family`, pas de `font-size` en pixels,
pas de règle sur un élément nu (html, body, un titre, un contrôle) hors du socle de `globals.css`.
`e2e/login.spec.ts` vérifie la racine à 16 px, la police de la lib et la hauteur des champs sur les écrans de
connexion, de mot de passe oublié et de réinitialisation.

### Parcours de bout en bout (MAIR-603)

`./e2e_test.sh` démarre `docker-compose-e2e.yml` (la stack de performance avec un exécuteur
Playwright à la place de k6) et lance les parcours de `e2e/` sur la vraie API d’authentification : connexion d’un agent et redirection vers le front demandé, première connexion qui demande un nouveau mot de passe, refus d’identifiants erronés et d’une connexion envoyée depuis un autre site, renouvellement puis fermeture de la session auprès de l’API, et relais limité aux sondes ; puis la réinitialisation d’un mot de passe oublié depuis le lien reçu par e-mail, la connexion avec un code d’application d’authentification et avec un code de secours (code déjà utilisé refusé, cinq codes faux qui mettent fin à la session de connexion), une passkey créée après une connexion par mot de passe puis utilisée seule (authentificateur virtuel de Chromium), une alerte de sécurité en attente affichée puis acquittée, et une nouvelle adresse e-mail confirmée depuis son lien (utilisable une fois, refusée quand un autre compte possède l’adresse). L’API métier, qui enregistre les changements d’adresse, n’est pas dans la stack : `email-changes` les écrit dans Redis comme elle le fait (`e2e/seed/email-changes.sh`). La stack ajoute un faux Resend (WireMock, `e2e/fake-resend/`) dont le journal contient le lien de réinitialisation, crée ces comptes avec `e2e/seed/init-e2e.sql` (passkeys acceptées par la politique) et scelle leur secret d’authentification au démarrage avec la `TOTP_ENCRYPTION_KEY` du lancement (`e2e/seed/seal-totp.mjs`, `stack_secrets.sh`). La limitation de débit de l’API reste coupée : son `429` n’est couvert que par les tests des routes et des composants. La promotion prod lance
le même script sur l'image `staging-<sha>` vérifiée (job `e2e_tests`, action `actions/e2e/fronts`
de mairie360/CICD, MAIR-602) et bloque la release si un parcours échoue ou si le dossier manque.
Le rapport (HTML, traces et vidéos des parcours en échec) est conservé dans `e2e-report/`. Pour
itérer en local, démarrer la stack avec `docker compose -f docker-compose-e2e.yml up -d login-front`
puis lancer `E2E_BASE_URL=http://localhost:5000 npm run e2e` (après `npm run e2e:install`) ; la
supprimer avec `docker compose -f docker-compose-e2e.yml down -v` avant un nouveau lancement.

## Diagnostic

Si toutes les connexions répondent 503, vérifier `AUTH_API_URL`. Un 502 ou un 504 signifie que l’API est injoignable ou lente : vérifier sa sonde `/ready`, que ce front relaie. Un 502 sur une connexion alors que `/ready` répond signifie que l’API a répondu sans la session attendue par ce front : un succès doit porter l’en-tête de réponse `Authorization: Bearer` et un `refresh_token` dans son corps (vérifier leur présence, ne jamais journaliser leur valeur), et un proxy intermédiaire ne doit pas retirer cet en-tête. Si le changement de mot de passe de première connexion échoue, vérifier le jeton temporaire (dix minutes) et le Redis de l’API. Un `429` vient des limites de débit de l’API : vérifier qu’elle voit la vraie adresse cliente (`TRUST_INGRESS_IP_HEADERS` ici, `TRUSTED_PROXIES` côté API).

Pour un 401 juste après une connexion, vérifier le passage de session (ci-dessous), la route `/api/auth/handoff` du front et la clé publique avec laquelle les autres services le vérifient (`JWT_PUBLIC_KEY`, la clé de l’API d’authentification). Un 404 sur un chemin comme `/me` est attendu : ce front ne relaie plus de route métier.

## Repères dans le dépôt

- [src/app/page.tsx](../../src/app/page.tsx)
- [src/components/Login/Login.tsx](../../src/components/Login/Login.tsx)
- [src/app/api/auth/login/route.ts](../../src/app/api/auth/login/route.ts)
- [src/app/api/auth/force-change-password/route.ts](../../src/app/api/auth/force-change-password/route.ts)
- [src/lib/auth-api.ts](../../src/lib/auth-api.ts)
- [src/lib/auth-api-proxy.ts](../../src/lib/auth-api-proxy.ts)
- [src/app/[...path]/route.ts](../../src/app/%5B...path%5D/route.ts)
- [contracts/openapi.json](../../contracts/openapi.json)
- [scripts/orval-contract.mjs](../../scripts/orval-contract.mjs)
- [scripts/contracts.mjs](../../scripts/contracts.mjs)
- [package.json](../../package.json)
- [.github/workflows/contracts.yml](../../.github/workflows/contracts.yml)
- [.github/workflows/cicd.yml](../../.github/workflows/cicd.yml)
- [Dockerfile](../../Dockerfile)
- [docker-compose.yml](../../docker-compose.yml)

Compléments historiques: [BFF.md](../../BFF.md), [BACKEND.md](../../BACKEND.md). Les besoins proposés doivent rester distincts du comportement effectivement implémenté.


### Session partagée

Login ne fait qu’ouvrir la session partagée. Il ne sert ni renouvellement ni déconnexion : le front métier unique (`Mairie360_Web_Service`) détient les cookies de session, et renouvelle et ferme la session par son propre BFF, qui relaie l’API d’authentification (`POST /api/v1/sessions/refresh`, `POST /api/v1/auth/logout`). `POST /api/auth/refresh` et `POST /api/auth/logout` répondent ici le 404 du relais, sans atteindre l’API.

## Pages légales (MAIR-292)

`/mentions-legales` et `/confidentialite` sont des pages publiques de ce front, rendues à la demande
à partir de `LEGAL_CONFIG` : le JSON de `global.legal` de l'instance, transmis par le chart de
Devops/Deploiment (identité de la mairie, directeur de la publication, DPO, hébergeur, durées de
conservation et sous-traitants décidés dans `compliance/<org>/`). Une seule image sert toutes les
mairies ; une valeur absente s'affiche « À compléter par la mairie », jamais inventée. Chaque page
de ce front renvoie vers les deux (pied de page du layout) ; les autres fronts y renvoient via
`LOGIN_FRONT_URL`.

`/accessibilite` est la déclaration d'accessibilité (article 47 de la loi 2005-102, RGAA), publique
elle aussi et lue dans le bloc `accessibility` de `LEGAL_CONFIG` : `status` (`full`, `partial` ou
`none`), `rate` (0 à 100), `date`, `contact` et `nonCompliant` (liste des contenus pas encore
accessibles). Un statut absent ou inconnu vaut `none` (« non conforme »), ce que la loi impose sans
audit ; les autres valeurs absentes s'affichent « À compléter par la mairie ». Le pied de page de
chaque page affiche « Accessibilité : <statut> » (prop `accessibility` du `Footer` de la lib) et y mène.

## Passage de session vers le front

Les cookies de session sont limités à l’hôte : le front ne lit jamais ceux de Login. Après une connexion (ou une réinitialisation du mot de passe qui ouvre une session), la page navigue vers `GET /api/auth/handoff?redirect=<URL du front>` (`src/app/api/auth/handoff/route.ts`), accepté seulement depuis la page de Login elle-même (`Sec-Fetch-Site: same-origin`) et seulement vers un front configuré (`resolveLoginRedirect`). La route échange le jeton de renouvellement de Login contre un code à usage unique auprès de l’API d’authentification (`POST /api/v1/auth/session/handoff`, 60 s), efface les cookies de Login et répond un `303` vers la route `/api/auth/handoff?code=…&next=…` du front, qui échange le code via son BFF et pose ses propres cookies. Sans session, l’agent part vers le front tel quel ; une session terminée ou renouvelée ailleurs (401/409) renvoie à la connexion avec le même `redirect` ; une limite répond 429, une API indisponible 503 (la session de Login est gardée pour réessayer).
