# [2.4.0](https://github.com/[secure]/HORIZN/compare/v2.3.1...v2.4.0) (2026-12-24)


### Features

* **mcp:** serveur MCP InfoStation, skills et logos de lignes ([#44](https://github.com/[secure]/HORIZN/issues/44)) ([529736c](https://github.com/[secure]/HORIZN/commit/529736c8b31d740bbe061b38b686378cbc533249)), closes [#25](https://github.com/[secure]/HORIZN/issues/25)

## [2.3.1](https://github.com/[secure]/HORIZN/compare/v2.3.0...v2.3.1) (2026-12-18)


### Bug Fixes

* **ci:** récupère les fichiers lfs avant le build de l'image ([#31](https://github.com/[secure]/HORIZN/issues/31)) ([6a2db03](https://github.com/[secure]/HORIZN/commit/6a2db03d65dbdae96a74f0c369e8a20e5505dd0d))

# [2.3.0](https://github.com/[secure]/HORIZN/compare/v2.2.3...v2.3.0) (2026-12-18)


### Features

* **docker:** embarque arrets-stopPoint.json et rend l'image ghcr autonome ([#29](https://github.com/[secure]/HORIZN/issues/29)) ([6366aa7](https://github.com/[secure]/HORIZN/commit/6366aa7318f8f84f73686ddaf37dc41b062483f7))

## [2.2.3](https://github.com/[secure]/HORIZN/compare/v2.2.2...v2.2.3) (2026-12-18)


### Bug Fixes

* **gtfs:** planifie le réimport dans l'application et signale une base périmée ([#27](https://github.com/[secure]/HORIZN/issues/27)) ([1c02ba1](https://github.com/[secure]/HORIZN/commit/1c02ba1cab2e49a6ff52e35f3741e38d029760e1))

## [2.2.2](https://github.com/[secure]/HORIZN/compare/v2.2.1...v2.2.2) (2026-11-06)


### Bug Fixes

* **ci:** utilise l'adresse noreply GitHub pour le commit de release ([#19](https://github.com/[secure]/HORIZN/issues/19)) ([2e5f040](https://github.com/[secure]/HORIZN/commit/2e5f040507e0e8a90178c34d4987702ce88f0290))
* **deps:** corrige les vulnérabilités body-parser, follow-redirects, proxy-addr et qs ([#18](https://github.com/[secure]/HORIZN/issues/18)) ([1182839](https://github.com/[secure]/HORIZN/commit/118283926074e1415313518c68f949eec0a5c5f1))
* **deps:** corrige les vulnérabilités proxy-addr et follow-redirects ([2a90c42](https://github.com/[secure]/HORIZN/commit/2a90c423f5434bb55ce98bc1afbee3c1ea91c2af))
* **git:** ignore à nouveau le cache IDFM ([7ad2859](https://github.com/[secure]/HORIZN/commit/7ad2859a3f582bad161202ce0c772be96118a81d))

## [2.2.1](https://github.com/[secure]/HORIZN/compare/v2.2.0...v2.2.1) (2026-10-03)


### Bug Fixes

* **gtfs:** importer calendar.txt et shapes.txt, attendre la fin du rebuild ([74cbde7](https://github.com/[secure]/HORIZN/commit/74cbde7646a8efb2998c13774403a69fcead9a95))
* **next:** lire les numéros de train dans TrainNumberRef ([2aa6337](https://github.com/[secure]/HORIZN/commit/2aa633731df726fd9f0eb09a3f26cfc2b29d7c2a))
* **rate-limit:** activer trust proxy derrière le Tunnel ([15082fc](https://github.com/[secure]/HORIZN/commit/15082fc73edff6da110ff35e79d162c468164b9e))
* **status:** mode dégradé par source et mode maintenance ([3709a31](https://github.com/[secure]/HORIZN/commit/3709a3149275a4784f31eb192db517da3e15f316))

# [2.2.0](https://github.com/[secure]/HORIZN/compare/v2.1.0...v2.2.0) (2026-09-15)


### Features

* **search:** recherche géographique de stations + cache SQLite ([#16](https://github.com/[secure]/HORIZN/issues/16)) ([49bf49f](https://github.com/[secure]/HORIZN/commit/49bf49f72521fc6459cb7583644fca7e28a0066f))

# [2.1.0](https://github.com/[secure]/HORIZN/compare/v2.0.2...v2.1.0) (2026-09-14)


### Features

* **health:** exposer le numéro de version dans /health et /admin/health ([6c68be7](https://github.com/[secure]/HORIZN/commit/6c68be7e1ff355dbaa65326cbac224a8a31a9a8d))

## [2.0.2](https://github.com/[secure]/HORIZN/compare/v2.0.1...v2.0.2) (2026-09-14)


### Bug Fixes

* **security:** retirer la clé PRIM en dur et corriger la variable SearchService ([bc8561d](https://github.com/[secure]/HORIZN/commit/bc8561de3b6597e814d545c82881350bba277cd9))

# Changelog

Toutes les modifications notables de HORIZN sont documentées ici.

Le format est basé sur [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/),
et ce projet suit [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

La [ROADMAP](ROADMAP.md) liste ce qui est prévu.

## [Non publié]

### CI

- Publication de l'image Docker sur `ghcr.io/leolesimple/horizn` à chaque tag `v*`,
  après passage de la CI (`node` + `docker`). Tags générés : `{version}`,
  `{major}.{minor}`, `{major}`, plus `latest` pour les versions stables. Le
  déploiement continue de reconstruire l'image localement pour l'instant.

## [2.0.1] — 2026-09-10

### Ajouté

- **Suivi de la dernière utilisation des clés API** — chaque requête acceptée met à jour `lastUsedAt` et `usageCount` dans `data/api_keys.json`. Écriture différée (`KeyUsageService` : flush toutes les 30 s + à l'arrêt) : lecture atomique `fd`+`fstat`, écriture `tmp`+`rename` avec préservation du mode du fichier et garde anti-course (mtime) contre les écritures concurrentes de `keys.js`. Les clés `.env` sont suivies en mémoire uniquement.
- `GET /admin/keys` — inventaire des clés (aperçu masqué) : rôle, nom, source (`file`/`env`), dernière utilisation, compteur cumulé, et consommation de quota en temps réel par classe de route (`quota.<classe>`, `quota.worstPct`). Également exposé sous `keys` dans `GET /admin/horizn`.
- `npm run keys list` affiche la dernière utilisation et le nombre d'utilisations par clé.
- Support de `API_KEYS_FILE` (chemin du fichier de clés) dans `auth.js`, `keys.js` et `KeyUsageService.js`.

### Modifié

- **Rate limiting par clé API** au lieu de par IP : le quota est indexé sur `sha256(clé)` pour les clés connues, avec repli sur l'IP pour les requêtes sans clé connue (avant auth, anti-brute-force). `js/middleware/rateLimit.js` expose `getUsage(key)` pour l'introspection.

## [2.0.0] — 2026-09-08

Première version **stable** de HORIZN — promotion de `2.0.0-beta.1` (périmètre
fonctionnel identique, voir la section ci-dessous).

### Corrigé

- `fix(deps)` — résolution des vulnérabilités signalées par Dependabot (`npm audit`).

### Ajouté

- Workflow CI GitHub Actions (`.github/workflows/ci.yml`) : `npm audit`, `npm ls --all`,
  `node --check` sur tout `js/`, smoke test `/health`, build de l'image Docker.

## [2.0.0-beta.1] — 2026-06-11

Première version beta de HORIZN, remplaçant l'ancien ISA (Infostation API v1.2).
Fusion complète des données PRIM temps réel et GTFS statique.

### Ajouté

#### Endpoints API
- `GET /next` — Prochains passages temps réel (SIRI StopMonitoring)
- `GET /nextTrains` — Version enrichie avec trafic + équipements
- `GET /timetable` — Grille horaire GTFS journalière
- `GET /traffic` — État du trafic par ligne (lineRef) ou arrêt (stopId)
- `GET /search` — Recherche d'arrêts avec retour des zdaids
- `GET /equipments` — Pannes d'ascenseurs/escalators
- `GET /health` — Healthcheck Docker
- `GET /status` — État détaillé (GTFS, cache, PRIM, uptime)
- `GET /admin/*` — Routes admin protégées (stats, logs, cache, health)

#### Authentification & Sécurité
- Middleware `requireFrontend` et `requireAdmin` avec clés API fichier
- Support JWT (`Authorization: Bearer`)
- CLI de gestion des clés : `npm run keys list|generate|revoke`
- Rate limiting différencié : 100/min public, 20/min `/search`, 60/min `/next`, 30/min admin
- Middleware `denySensitivePaths` bloque `.env`, `api_keys.json`, `package.json` etc.
- Headers sécurité : `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`
- CORS restreint à `infostation.fr`
- Clés rechargées à chaud (fichier `data/api_keys.json`)

#### GTFS & Cache
- Import GTFS avec téléchargement, hash check (skip si ZIP inchangé), atomic swap (downtime <1ms)
- DB SQLite : 10.4M stop_times, 2.7 GB, calendar + shapes chargés
- Cache fichier persistant : TTLs 30s `/next`, 90s `/traffic`/`/equipments`, 24h `/search`
- Volume `./js/cache` et `./data` montés (persistance entre rebuilds)
- Refresh GTFS programmé 08:05/13:05/17:05 via crontab

#### Opérations
- Graceful shutdown (SIGTERM/SIGINT, timeout 10s)
- Logs JSON lines dans `data/logs/YYYY-MM-DD.jsonl`
- Docker HEALTHCHECK (interval 30s, 3 retries, start 10s)
- Request ID (header `X-Request-ID` ou généré)
- Script `refresh-gtfs.sh` avec hash skip

#### Documentation
- `README.md` complet avec endpoints, auth, exemples
- `docs/ARCHITECTURE.md` — middleware stack, flux Mermaid, sécurité, Docker
- `AGENT.md` + `CLAUDE.md` — contexte pour IA (règle ⛔ pas d'express.static())

### Modifié
- **ISA → HORIZN** : renommage complet du projet, nouveau déploiement Docker
- `SearchService.js` v2 : index zdaid depuis `arrets-stopPoint.json` (33k entrées), `zdaids[]` dans les résultats
- `NextService.js` : parsing `trainNum` corrigé (`TrainNumbers.TrainNumberRef[0].value` au lieu de `TrainNumbers[0].value`)
- Middleware stack refactoré avec auth, rate limiting, sécurité en couches
- Endpoints harmonisés : 200 + tableau vide si pas de données (pas de 404/204)
- Ancienne DB GTFS 5.7M → 10.4M stop_times

### Technique
- Version pré-release semver `2.0.0-beta.1` — compatible semver
- Application Node.js/Express derrière Docker
- Base SQLite avec better-sqlite3
- API PRIM IDFM : SIRI StopMonitoring + General Message
- API Navitia pour le Geocoding (places)
- Authentification : fichier `data/api_keys.json` + JWT
- Taux de requêtes : `rate-limiter-flexible` avec stockage fichier

---

[Non publié]: https://github.com/leolesimple/HORIZN/compare/v2.0.1...HEAD
[2.0.1]: https://github.com/leolesimple/HORIZN/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/leolesimple/HORIZN/compare/v2.0.0-beta.1...v2.0.0
[2.0.0-beta.1]: https://github.com/leolesimple/HORIZN/compare/v1.2.0...v2.0.0-beta.1
