# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

API REST Node.js/Express pour les transports Île-de-France. Fusionne le temps réel **PRIM**
(SIRI StopMonitoring + `disruptions_bulk`) et le **GTFS statique** IDFM (SQLite) en une API unique.
Backend pur : aucun fichier statique servi. Docker + Cloudflare Tunnel, port 3003.

## Stack
Node.js 24, Express 5, better-sqlite3, axios, rate-limiter-flexible, jsonwebtoken. Pas de TypeScript, pas de framework de test.

## Commandes

```bash
npm run dev                       # nodemon js/index.js (dev local)
npm start                         # node js/index.js
npm run setup-gtfs                # télécharge + importe le GTFS IDFM dans data/infostation.db
npm run migrate-stops             # recharge stops.txt (colonnes parent_station/location_type)
npm run keys list | generate | revoke   # gestion des clés API (data/api_keys.json)
npm run maintenance -- on|off|status --reason "texte"   # mode maintenance (data/maintenance.json)

docker compose pull && docker compose up -d   # prod : image GHCR (tag fixé dans docker-compose.yml)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build   # build local depuis le Dockerfile
docker restart horizn
docker exec horizn node js/scripts/setupGTFS.js   # refresh GTFS dans le conteneur
```

### Tests / CI

`npm test` n'est pas implémenté (exit 1). La CI (`.github/workflows/ci.yml`) tient lieu de suite :
`npm audit --audit-level=moderate`, `npm ls --all`, `node --check` sur chaque `js/**/*.js`, puis un
smoke test qui démarre le serveur et `curl` `/health`. Avant de pousser, reproduire localement :

```bash
find js -type f -name '*.js' -print0 | xargs -0 -n1 node --check
PORT=3003 QUIET_MODE=1 node js/index.js &   # puis curl http://127.0.0.1:3003/health
```

## Architecture

### Pipeline de requête (`js/index.js`, ordre strict)

1. `denySensitivePaths` — 403 sur `..`, tout segment commençant par `.`, et les noms exacts de `SENSITIVE_FILES` (`js/middleware/security.js`)
2. `securityHeaders` — `nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`, `Referrer-Policy`
3. CORS maison — whitelist `infostation.fr` / `beta.infostation.fr`. **Rejette (403) toute requête dont `Origin` OU `Referer` n'est pas whitelisté** ; une requête sans `Origin`/`Referer` (serveur-à-serveur, curl) passe. Le contrôle d'accès réel, c'est la clé API — pas le CORS.
4. Request ID (`X-Request-ID`, transmis ou généré)
5. Logging — `res.on('finish')` → `LoggerService` écrit une ligne JSON dans `data/logs/YYYY-MM-DD.jsonl`
6. Rate limiting **par classe de route** (`rateLimitNext` 60/min, `rateLimitSearch` 20/min, `rateLimitPublic` 100/min, `rateLimitAdmin` 30/min) — `RateLimiterMemory`, remis à zéro au redémarrage. Quota indexé sur `sha256(clé API)` si la clé est connue (`auth.isKnownKey`), sinon sur `req.ip` (fallback pour les requêtes non authentifiées, rejetées à l'étape 7).
7. Auth — `requireFrontend` / `requireAdmin`. Toute clé valide déclenche `KeyUsageService.record()` (suivi `lastUsedAt` / `usageCount`).
8. Handler

`/health` court-circuite tout (ni auth ni rate limit) pour le HEALTHCHECK Docker, mais reste
`200` seulement si `status === 'ok'` (sinon `503` — `degraded`/`down`/`maintenance`), lu depuis
`SystemStatusService` (mémoire, aucun appel réseau propre). Les routes de données (`/next`,
`/timetable`, `/traffic`, `/equipments`, `/search`) ajoutent un `maintenanceGuard` après
`requireFrontend`/`requireAdmin` (401 avant 503 : le mode maintenance ne fuite pas aux non-authentifiés).

### Mode dégradé (`SystemStatusService`, v2.2.1+)

Registre **passif** en mémoire (`reportSourceOk`/`reportSourceDown`, alimenté par
`DeparturesService`/`TrafficService`/`SearchService` à chaque tentative réelle vers une source
externe — jamais sur un hit de cache) + mode maintenance persisté (`data/maintenance.json`,
chemin surchargeable par `MAINTENANCE_FILE`, reload stat-throttlé à 1 s comme `getFileKeys()`
dans `auth.js`).

Vocabulaire de sources exposé en API — **jamais** `prim`/`gtfs`/`navitia` dans une réponse
publique (fuite d'architecture interne) :

| Label | Source réelle | Route |
|---|---|---|
| `realtime` | SIRI StopMonitoring | `/next` |
| `static` | GTFS SQLite | `/next`, `/timetable` |
| `traffic` | `disruptions_bulk` | `/traffic`, `/equipments` |
| `places` | Navitia `places` | `/search` mode texte (le mode géo n'a aucune dépendance externe) |

`SystemStatusService.classify(sources)` → `200/ok`, `206/degraded` (au moins une source en panne,
réponse partielle) ou `503/down` (toutes en panne, tableau vide — **plus jamais de 404**), à
partir de l'objet interne `{ realtime, static, ... }` (boolean ou `null` si non sollicitée).
`formatSources(sources)` convertit ce même objet en tableau `[{ source, status: 'up'|'down' }]`
exposé dans la réponse — une entrée `null` (non sollicitée) est omise, pas listée `down`. Le
mode maintenance court-circuite ces mêmes routes en amont via `maintenanceGuard` → toujours
`503/maintenance`, sans tenter les appels amont.

Au boot, `_warmupSources()` (`js/index.js`) sonde une fois chaque source (fire-and-forget, ne
bloque pas `listen`) via un appel réel — `getNextDepartures('DU496')` couvre `realtime` **et**
`static`, `getLineTraffic(null, null)` couvre `traffic`, `search('la défense')` couvre `places` —
pour que `/status` reflète un état réel dès le démarrage plutôt qu'un tableau `sources` vide tant
qu'aucun client n'a sollicité chaque route.

`POST /admin/maintenance` (+ `GET`) — **double sécurisation** : `requireAdmin` (clé admin) **et**
un header `X-Maintenance-Secret` vérifié contre `MAINTENANCE_SECRET` (`.env`). Sans cette
variable configurée, la route refuse en 501 (fail-closed, pas de repli sur la seule clé admin).
`npm run maintenance -- on|off|status` écrit directement le même fichier via
`SystemStatusService`, sans passer par l'API (utile si `MAINTENANCE_SECRET` n'est pas configuré).

### Couche services (`js/services/`, tous des singletons `module.exports = new X()` ou objet)

- **DeparturesService** — cœur de `/next` et `/nextTrains`. Appelle PRIM StopMonitoring (cache 30 s), complète avec `GTFSService.getScheduledDepartures`, puis `_mergeAndNormalize` : tous les passages PRIM sont gardés, un passage GTFS n'est ajouté que si aucun PRIM ne tombe dans son bucket de ±3 min (`Math.floor(ts/60000)`). Tri chronologique final.
- **GTFSService** — SQLite lazy-open en `readonly` + WAL. Toutes les requêtes de départs font `JOIN calendar` et résolvent le stopId via `_resolveAreaId` (`43082` → `IDFM:monomodalStopPlace:43082`, sinon inchangé si déjà préfixé `IDFM:`). Fenêtre horaire GTFS pouvant dépasser `24:00:00` (services de nuit).
- **TrafficService** — récupère **tout** le dataset `disruptions_bulk/v2` (~900 perturbations), le met en cache SQLite sous la clé `disruptions_bulk` (TTL 90 s), puis filtre en mémoire par `impactedSections[].lineId` (`line:IDFM:<lineRef>`) et/ou par arrêt (`stop_area:IDFM:<id>`).
- **EquipmentService** — ne fait aucun appel réseau propre : réutilise `TrafficService.getLineTraffic(null, null)` (même cache) et filtre sur les mots-clés `ascenseur`/`escalator`/…
- **SearchService** — deux modes sous `GET /search` selon les query params (branchement dans `index.js`, pas dans le service) :
  - texte (`q=`) : proxy vers Navitia `places` (`type=stop_area`), enrichit chaque résultat avec les `zdaids[]` issus de `json/arrets-stopPoint.json` (index nom normalisé, chargé une fois, `_zdaidByName`). Cache 24 h, clé `v2:<q>:<count>`.
  - géo (`lat=`/`lon=`) : `searchNearby`, recherche **100 % locale** (aucun appel PRIM) via un index en grille (`_zdaidByCoord`, cellules de 0.01°) sur les mêmes données, distance par haversine, rayon 1 km par défaut (max 5 km). Cache clé `nearby:<lat>:<lon>:<radius>:<count>`.
- **CacheService** — cache **SQLite** (`data/cache.db`, WAL), une seule table `cache(key, value, created_at)`. Le TTL est appliqué **à la lecture** (`get(key, maxAge)` compare `created_at`), jamais à l'écriture (`set(key, data)` sans TTL). Migré du cache fichier `js/cache/*.json` en v2.2.0 (#16) — ce répertoire n'existe plus.
- **KeyUsageService** — suivi d'usage des clés. `record(key)` accumule un delta en mémoire (`_pending`), `flush()` le reverse dans `data/api_keys.json` : lecture atomique (fd + `fstat`) → merge → write `tmp` (mode du fichier préservé) → garde anti-course sur `mtime` → `rename`. Retire du delta uniquement les clés fichier réécrites (`_pending.delete`), garde les clés `.env`. `_dirty` conservé sur toute erreur de lecture/écriture (retry). `_loadKeyFile()` **lève** sur erreur réelle (perms, JSON invalide) et ne renvoie `[]` que si le fichier est absent. `start()`/`stop()` = timer de flush 30 s (`unref`), appelés par `index.js` (boot + shutdown). `report()` = inventaire masqué + `rateLimit.getUsage()` pour `/admin/keys`.
- **LoggerService** / **AdminService** — write-stream par jour ; stats/logs/cache/health servis sous `/admin/*` (lecture des `.jsonl`).
- **SystemStatusService** — registre passif de santé des sources + mode maintenance persisté. Voir « Mode dégradé » ci-dessous. Ne fait aucun appel réseau propre.

### Deux sources de clés API (cumulatives, `js/middleware/auth.js`)

1. `.env` : `FRONTEND_API_KEY`, `ADMIN_API_KEY` (fallback) — usage suivi en mémoire seulement
2. `data/api_keys.json` (géré par `js/scripts/keys.js`, préfixe `hzn_`) — rechargé à chaud via `fs.statSync` mtime. Champs d'usage ajoutés par `KeyUsageService` : `lastUsedAt`, `usageCount`. Chemin surchargeable par `API_KEYS_FILE` (auth, keys.js, KeyUsageService).

Rôles : `frontend` (routes publiques) et `admin` (admin + publiques). JWT `Bearer` accepté si `JWT_SECRET` est défini (rôle `user`).
`GET /admin/keys` (et `keys` dans `/admin/horizn`) expose rôle/nom/source/`lastUsedAt`/`usageCount` + quota temps réel par classe.

⚠️ Cycle de `require` : `auth` → `KeyUsageService` (top-level) ; `rateLimit` → `auth` (top-level) ; `KeyUsageService` → `rateLimit` **en lazy dans `report()` uniquement**. Ne pas remonter ce dernier `require` en haut du fichier.

### GTFS import (`js/scripts/setupGTFS.js`)

Télécharge le ZIP IDFM si > 24 h, hash SHA256 → skip si inchangé, sinon rebuild complet dans
`data/infostation.db.tmp` (pragmas rapides, batches de 50 000) puis `fs.renameSync` atomique
(downtime < 1 ms). `GTFSService` rouvre la base quand son inode change, sans redémarrage.

La base n'est pas remplacée si `stop_times` est vide ou si `calendar` ne va pas jusqu'à aujourd'hui.
Un verrou `data/.gtfs_lock` (ignoré après 1 h) interdit deux imports simultanés.

**Planification** : `GTFSRefreshService` lance ce script dans un processus séparé, au démarrage puis
toutes les 6 h, si `GTFS_AUTO_REFRESH=1` (posé dans le `Dockerfile`, absent en dev et en CI). Aucun
cron externe.

Le script importe `stops`, `routes`, `trips`, `stop_times`, `calendar`, `shapes`. Pour reconstruire une base après un changement d'import sans nouveau ZIP, supprimer `data/.gtfs_hash` avant de relancer (sinon le hash identique fait un skip).

## Pièges connus

- **Port par défaut** : `index.js` fait `process.env.PORT || '3000'` ; tout le reste (compose, Dockerfile, docs, Tunnel) suppose **3003**. Toujours exporter `PORT` en local.
- **`trust proxy` = 1** (`index.js`) : suppose un seul proxy devant (le Tunnel). Le port `3003` n'est pas publié sur l'hôte : l'API n'est joignable que via `heartbeat-net`. Le publier permettrait de forger `X-Forwarded-For` et de contourner le quota par IP des requêtes non authentifiées.

## Déploiement

`docker-compose.yml` ne monte que `./data` et `./.env` (ro) (`json/` est embarqué dans l'image) — `./js/cache` n'est plus
monté depuis le passage du cache à SQLite (le cache vit désormais sous `./data`, déjà monté).
**Le code n'est pas monté** → toute modif de `js/` exige une nouvelle image : en prod, release puis
bump du tag dans `docker-compose.yml` et `docker compose pull && docker compose up -d` ; en local,
`docker-compose.dev.yml` (build depuis le `Dockerfile`) ou un `docker cp` temporaire.
`docker-compose.yml` référence `ghcr.io/leolesimple/horizn:<version>` (paquet privé : `docker login ghcr.io`
sur le serveur avec un PAT `read:packages`). `mem_limit: 4g` (relevé pour l'import GTFS). Réseau `heartbeat-net`
(externe). Graceful shutdown SIGTERM/SIGINT : arrêt des nouvelles connexions → fermeture DB GTFS →
`exit` (timeout forcé 10 s).

## Règle absolue

**NE JAMAIS AJOUTER `express.static()`** ni servir de HTML/JS/CSS. Toute route est explicite, avec
auth si nécessaire. Le dashboard admin vit ailleurs (Next.js sur `admin.horizn.infostation.fr`).
`robots.txt` / `.htaccess` à la racine sont pour un reverse-proxy externe, pas pour Express.

## Conventions de commit

`type(scope): description` — types : `feat` `fix` `perf` `docs` `chore`. Scopes vus : `auth`, `next`,
`gtfs`, `deps`, `readme`. Voir `.gitmessage`.

⚠️ **Depuis `semantic-release` (job `release` dans `ci.yml`), ces types pilotent directement la
version publiée** (preset `angular` du `commit-analyzer`) :

| Type / marqueur | Effet |
|---|---|
| `feat` | minor |
| `fix`, `perf`, `revert` | patch |
| `docs(readme: ...)` | patch (scope `readme` uniquement) |
| `BREAKING CHANGE:` en pied de commit, ou `!` après le type (`feat!:`) | major |
| `docs`, `chore`, `style`, `refactor`, `test`, `build`, `ci` (sans le cas ci-dessus) | pas de release |

**Ne plus jamais bumper `package.json`/`CHANGELOG.md` à la main, ni créer de tag/PR
`chore(release): x.y.z`, ni de GitHub Release manuelle.** Tout ça part automatiquement au push
d'un `feat`/`fix`/`perf` sur `main` — voir `## Release` ci-dessous.

## Release

`.releaserc.json` + job `release` (`.github/workflows/ci.yml`, `needs: [node, docker]`,
uniquement sur `push` direct vers `main`, jamais sur PR ni sur push de tag) :

1. `commit-analyzer` détermine le bump depuis les commits accumulés depuis le dernier tag
   (tableau ci-dessus). Si tout est `docs`/`chore`/`ci` → aucune release, le job sort sans rien faire.
2. `release-notes-generator` + `changelog` génèrent les notes et les insèrent en tête de
   `CHANGELOG.md` (style Angular en anglais — différent des sections manuelles précédentes,
   rédigées en français).
3. `npm` (avec `npmPublish: false` — le repo est `private`) réécrit la version dans `package.json`.
4. `git` commit `package.json` + `package-lock.json` + `CHANGELOG.md` (`chore(release): x.y.z`,
   **sans** `[skip ci]` volontairement) et pousse sur `main`, puis crée+pousse le tag `vx.y.z`.
5. `github` crée la GitHub Release.
6. Le push du tag (étape 4) redéclenche `ci.yml` → job `publish` → image GHCR.

**Le job `release` pousse sur `main` avec un PAT** (`secrets.RELEASE_TOKEN`, compte admin), pas le
`GITHUB_TOKEN` par défaut — nécessaire pour contourner la protection « PR obligatoire » (les admins
ne sont pas soumis, `enforce_admins: false`). **Sans ce secret configuré, le job échoue** à l'étape
`git push` ; ça ne bloque rien d'autre (seuls `Node.js checks` et `Docker build` sont des checks
requis par la protection de branche).

`semantic-release` et ses plugins exigent Node ≥ 22 (`engines`) — sans rapport avec le runtime de
l'app (Node 24). Le job `release` a son propre `setup-node` à `22`.

Pas de `[skip ci]` sur le commit de release : sinon GitHub Actions saute aussi le push de tag qui
en découle (même commit, même message) et `publish` ne se déclenche jamais. Le re-run de
`node`/`docker`/`release` sur ce commit est un no-op rapide (aucun commit après le dernier tag),
pas une boucle infinie.
