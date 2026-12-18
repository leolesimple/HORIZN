# HORIZN

**API temps réel Île-de-France Mobilités** — prochains passages, perturbations, équipements, horaires GTFS.

Moteur Node.js/Express qui fusionne **PRIM (SIRI)** et **GTFS statique** en une API unique.

---

## 🔥 Quick Start

```bash
docker compose pull && docker compose up -d   # Prod : image GHCR (port 3003, non publié sur l'hôte)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build   # Build local
npm run keys list                   # Gestion des clés API
npm run setup-gtfs                  # Import GTFS (automatique dans l'image Docker)
```

Toutes les routes nécessitent une clé API dans le header `X-API-Key`.

---

## 🩺 Mode dégradé

Les routes qui dépendent d'une source externe (`/next`, `/timetable`, `/traffic`,
`/equipments`, `/search` en mode texte) répondent toujours avec un `status`
global et un tableau `sources` — un objet `{ source, status }` par type de
donnée sollicité, pour afficher un badge par source côté client sans
connaître les clés à l'avance. Jamais le nom du fournisseur interne :

```json
"sources": [
  { "source": "realtime", "status": "up" },
  { "source": "static",   "status": "down" }
]
```

| Label `source` | Type de donnée |
|------------------|-----------------|
| `realtime` | Temps réel (utilisé par `/next`) |
| `static`   | Horaires statiques GTFS (`/next`, `/timetable`) |
| `traffic`  | Perturbations trafic (`/traffic`, `/equipments`) |
| `places`   | Recherche par nom (`/search?q=`) |

Une source non sollicitée par la requête (ex: `static` quand `includeGTFS=false`)
est **omise** du tableau, pas listée en `down`.

| Code HTTP | `status` | Signification |
|-----------|----------|----------------|
| `200` | `ok` | Toutes les sources sollicitées ont répondu |
| `206` | `degraded` | Au moins une source a échoué, réponse partielle |
| `503` | `down` | Toutes les sources sollicitées sont en panne (jamais de 404) |
| `503` | `maintenance` | Mode maintenance manuel actif (voir `POST /admin/maintenance`) |

`/search` en mode géographique (`lat`/`lon`) n'a aucune dépendance externe et
reste toujours `200`, sans `status`/`sources`.

Au démarrage, le serveur sonde une fois chaque source (`realtime`/`static`/`traffic`/`places`)
avant même la première requête cliente — `GET /status` renvoie donc un `sources` complet dès
le boot plutôt qu'un tableau vide en attendant qu'un client déclenche chaque route.

---

## 📡 Endpoints

### Routes publiques — `X-API-Key: <clé frontend>`

| Endpoint | Description | Paramètre clé | Rate limit |
|----------|-------------|---------------|------------|
| `GET /next` | Prochains passages temps réel GTFS + PRIM | `stopId=DU496` | 60/min |
| `GET /timetable` | Horaires GTFS journée complète | `stopId=DU496&date=2026-06-11` | 100/min |
| `GET /traffic` | Perturbations par ligne/arrêt | `lineRef=C01739` ou `stopId=71135` | 100/min |
| `GET /search` | Recherche d'arrêts par nom | `q=austerlitz` | 20/min |
| `GET /equipments` | Pannes ascenseurs/escalators | `stopId=71135` | 100/min |
| `GET /status` | État complet : GTFS, cache, les 4 sources, maintenance | — | 100/min |

### Routes admin — `X-API-Key: <clé admin>`

| Endpoint | Description | Rate limit |
|----------|-------------|------------|
| `GET /admin/horizn` | Dashboard complet (stats, cache, health, clés) | 30/min |
| `GET /admin/stats` | Métriques du jour | 30/min |
| `GET /admin/logs` | Logs JSON avec filtres | 30/min |
| `GET /admin/cache` | État du cache (SQLite) | 30/min |
| `GET /admin/health` | Santé du service | 30/min |
| `GET /admin/keys` | Clés API : dernière utilisation, compteur, quota courant | 30/min |
| `GET /admin/maintenance` | État du mode maintenance | 30/min |
| `POST /admin/maintenance` | Active/désactive le mode maintenance — **double sécurisation** (clé admin + `X-Maintenance-Secret`) | 30/min |

### Sans auth

| Endpoint | Description |
|----------|-------------|
| `GET /health` | Liveness check (Docker HEALTHCHECK) |

---

## `GET /next` (alias `/nextTrains`)

Prochains passages temps réel GTFS + PRIM fusionnés.

**Paramètres :**

| Param | Type | Défaut | Description |
|-------|------|--------|-------------|
| `stopId` | `string` | **requis** | ID zdaid de l'arrêt (ex: `DU496` pour La Défense) |
| `stopArea` | `string` | =`stopId` | ID stop_area pour traffic/equipments |
| `full` | `bool` | `false` | Si `true`, inclut aussi `traffic` + `equipments` |
| `horizon` | `number` | `5` | Fenêtre en heures (max 12) |
| `includeGTFS` | `bool` | `true` | Ajouter les horaires GTFS statiques |

```bash
curl -H "X-API-Key: hzn_..." "http://localhost:3003/next?stopId=DU496&full=true"
```

```json
{
  "stopId": "DU496",
  "stopName": "La Défense (Grande Arche)",
  "accessible": true,
  "geopoint": { "lon": 2.238, "lat": 48.892 },
  "horizon": 5,
  "status": "ok",
  "sources": [
    { "source": "realtime", "status": "up" },
    { "source": "static",   "status": "up" }
  ],
  "departures": [
    {
      "line": "STIF:Line::C01742:",
      "destination": "Cergy le Haut",
      "quai": "1",
      "times": {
        "scheduled": { "departure": "2026-06-11T14:32:00Z" },
        "realtime": { "departure": null }
      },
      "status": "onTime"
    }
  ],
  "traffic": { "count": 3, "messages": [...] },
  "equipments": { "count": 0, "equipments": [] }
}
```

L'entrée `static` est omise du tableau `sources` si `includeGTFS=false` (source
non sollicitée, pas en panne). Voir [Mode dégradé](#-mode-dégradé) pour le
détail des codes HTTP.

Cache : 30s par stopId (PRIM StopMonitoring).

---

## `GET /timetable`

Horaires GTFS statiques complets pour une journée entière. Nécessite une base GTFS chargée (`npm run setup-gtfs`, ou le réimport automatique
de l'image Docker : au démarrage puis toutes les 6 h, activé par `GTFS_AUTO_REFRESH=1`).

| Param | Type | Défaut | Description |
|-------|------|--------|-------------|
| `stopId` | `string` | **requis** | ID zdaid |
| `date` | `string` | aujourd'hui | `YYYY-MM-DD` |

Répond `count: 0` + `status: "down"` (503) si la base GTFS est indisponible ou si
son calendrier ne couvre pas la date demandée,
plutôt que l'erreur dédiée d'avant — voir [Mode dégradé](#-mode-dégradé).

---

## `GET /traffic`

Perturbations trafic RATP, SNCF/Transilien, Bus via l'API `disruptions_bulk` d'IDFM.

| Param | Type | Défaut | Description |
|-------|------|--------|-------------|
| `lineRef` | `string` | — | ID technique IDFM (`C01739` = Transilien J) |
| `stopId` | `string` | — | `stop_area:IDFM:X` ou `X` seul |

Les deux peuvent être combinés (intersection). Cache : 90s (SQLite, partagé avec `/equipments`).
Réponse enrichie de `status` + entrée `traffic` dans `sources` — voir [Mode dégradé](#-mode-dégradé).

---

## `GET /search`

Recherche d'arrêts/gares par nom, ou stations à proximité d'un point.

**Mode texte** (recherche PRIM + enrichissement zdaid local) :

| Param | Type | Défaut | Description |
|-------|------|--------|-------------|
| `q` | `string` | **requis** | Texte (min 2 car.) |
| `count` | `int` | `10` | Max 50 |

**Mode géographique** (recherche 100% locale, sans appel PRIM) — activé dès que `lat`/`lon` sont fournis :

| Param | Type | Défaut | Description |
|-------|------|--------|-------------|
| `lat` | `float` | **requis** | Latitude WGS84 |
| `lon` | `float` | **requis** | Longitude WGS84 |
| `radius` | `int` (mètres) | `1000` | Max 5000 |
| `count` | `int` | `10` | Max 50 |

Ex : `/search?lat=48.8443&lon=2.3743&radius=500` (stations autour de Gare d'Austerlitz)

Cache : 24h (SQLite). Les arrêts changent rarement. Le mode texte renvoie
`status` + entrée `places` dans `sources` — voir [Mode dégradé](#-mode-dégradé).
Le mode géographique n'a aucune dépendance externe et reste toujours `200`.

---

## `GET /equipments`

Pannes d'ascenseurs et escalators. Même source que `/traffic` (disruptions_bulk).

| Param | Type | Défaut | Description |
|-------|------|--------|-------------|
| `stopId` | `string` | — | `stop_area:IDFM:X` — si absent, toutes les pannes |

Cache : 90s (SQLite, partagé avec `/traffic`). Réponse enrichie de `status`
+ entrée `traffic` dans `sources` — voir [Mode dégradé](#-mode-dégradé).

---

## `GET/POST /admin/maintenance`

Active/désactive le mode maintenance manuel (toutes les routes de données
répondent alors `503 { status: "maintenance" }`, sans même tenter les appels
amont). **Double sécurisation** : clé admin (`X-API-Key`) **et** un secret
dédié (`X-Maintenance-Secret`, vérifié contre `MAINTENANCE_SECRET` en `.env`)
— une clé admin seule ne suffit pas à couper le service. Persisté dans
`data/maintenance.json`, relu à chaud par le serveur (< 1s).

```bash
curl -H "X-API-Key: <admin>" http://localhost:3003/admin/maintenance

curl -X POST -H "X-API-Key: <admin>" -H "X-Maintenance-Secret: <secret>" \
  -H "Content-Type: application/json" \
  -d '{"enabled": true, "reason": "maintenance planifiée"}' \
  http://localhost:3003/admin/maintenance
```

Équivalent en CLI, sans passer par l'API (utile si le secret n'est pas
configuré) :

```bash
npm run maintenance -- on --reason "maintenance planifiée"
npm run maintenance -- off
npm run maintenance -- status
```

---

## `GET /admin/keys`

Inventaire des clés API — clé admin requise. Les clés brutes ne sont jamais renvoyées (aperçu masqué).

```json
{
  "generatedAt": "2026-06-11T14:00:00.000Z",
  "count": 2,
  "keys": [
    {
      "keyPreview": "hzn_1a2b3c4d…9f0e",
      "role": "frontend",
      "name": "infostation prod",
      "source": "file",
      "createdAt": "2026-05-01T09:00:00.000Z",
      "lastUsedAt": "2026-06-11T13:59:58.000Z",
      "lastUsedRelative": "il y a 2s",
      "usageCount": 14203,
      "quota": {
        "next":   { "limit": 60, "consumed": 12, "remaining": 48, "usedPct": 20, "blocked": false, "resetInSeconds": 41 },
        "search": { "limit": 20, "consumed": 0,  "remaining": 20, "usedPct": 0,  "blocked": false, "resetInSeconds": 0 },
        "public": { "limit": 100, "consumed": 3, "remaining": 97, "usedPct": 3,  "blocked": false, "resetInSeconds": 22 },
        "admin":  { "limit": 30, "consumed": 0,  "remaining": 30, "usedPct": 0,  "blocked": false, "resetInSeconds": 0 },
        "worstPct": 20
      }
    }
  ]
}
```

| Champ | Description |
|-------|-------------|
| `source` | `file` (`data/api_keys.json`) ou `env` (`FRONTEND_API_KEY` / `ADMIN_API_KEY`, usage non persisté) |
| `lastUsedAt` / `usageCount` | Dernière requête acceptée + total cumulé. Persistés (flush 30 s + arrêt) pour les clés `file` |
| `quota.<classe>` | Consommation courante du rate limiter (`consumed`/`limit`), fenêtre glissante 60 s |
| `quota.worstPct` | Classe la plus consommée — indicateur unique « % du quota » |

Également inclus dans `GET /admin/horizn` sous la clé `keys`.

---

## 🔐 Authentification

Deux niveaux de clés API. Gérées via le fichier `data/api_keys.json`.

### Gestion des clés

```bash
npm run keys list                              # Lister (rôle, dernière utilisation, compteur)
npm run keys generate -- --role frontend --name "infostation prod"  # Créer
npm run keys revoke -- --name "infostation prod"                     # Révoquer
```

Chaque requête acceptée met à jour `lastUsedAt` et `usageCount` dans `data/api_keys.json`
(écriture différée : flush toutes les 30 s + à l'arrêt). `GET /admin/keys` ajoute la
consommation de quota en temps réel par classe de route.

### Niveaux d'accès

| Niveau | Accès |
|--------|-------|
| `frontend` | Routes publiques (`/next`, `/traffic`, …) |
| `admin` | Routes admin + publiques |

Les clés définies dans `.env` (`FRONTEND_API_KEY`, `ADMIN_API_KEY`) servent de fallback si `api_keys.json` est absent.

---

## 🛡️ Rate Limiting

Quota **par clé API** (indexé sur `sha256(clé)`). Les requêtes sans clé connue — donc rejetées
par l'auth juste après — sont limitées par IP, ce qui protège contre le brute-force de clés.

| Route | Limite | Blocage |
|-------|--------|---------|
| `/next` | 60 req/min | 30s |
| `/search` | 20 req/min | 60s |
| `/traffic`, `/equipments`, `/timetable`, `/status` | 100 req/min | 30s |
| `/admin/*` | 30 req/min | 60s |
| `/health` | illimité | — |

---

## 🧱 Architecture

### Middleware stack (ordre)

1. `denySensitivePaths` — bloque fichiers sensibles (`.env`, `api_keys.json`, `package.json`, `.*`, `..`)
2. `securityHeaders` — `X-Content-Type-Options`, `X-Frame-Options`, `Cache-Control`, `Referrer-Policy`
3. CORS — restreint à `infostation.fr`, `beta.infostation.fr`
4. Request ID — `X-Request-ID` (généré ou transmis)
5. Logging — JSON lines dans `data/logs/YYYY-MM-DD.jsonl`
6. Rate Limiting — par route
7. Auth — `requireFrontend` / `requireAdmin`

### Services

| Service | Rôle |
|---------|------|
| `DeparturesService` | Fusion GTFS + PRIM StopMonitoring |
| `TrafficService` | disruptions_bulk filtré par ligne/arrêt |
| `EquipmentService` | Pannes équipements (partage le cache Traffic) |
| `SearchService` | Recherche d'arrêts par nom ou géolocalisation |
| `GTFSService` | Horaires GTFS depuis SQLite |
| `CacheService` | Cache SQLite avec TTL |
| `LoggerService` | Logs JSON lines journaliers |
| `AdminService` | Stats, logs, cache, health |

### Déploiement

- **Docker Compose** — conteneur `horizn`, réseau `heartbeat-net`, port `3003`
- **Cloudflare Tunnel** — ingress vers `horizn:3003`
- **HEALTHCHECK** — `GET /health` toutes les 30s
- **Graceful shutdown** — SIGTERM/SIGINT → fin des requêtes → fermeture DB (timeout 10s)

---

## 📦 Volumes Docker

| Hôte | Conteneur | Mode |
|------|-----------|------|
| `./json` | `/app/json` | `ro` |
| `./data` | `/app/data` | `rw` |
| `./js/cache` | `/app/js/cache` | `rw` |
| `./.env` | `/app/.env` | `ro` |

---

## 🗺️ Référence lignes

### Métro
| Ligne | LineRef | Ligne | LineRef |
|-------|---------|-------|---------|
| M1 | `C01361` | M10 | `C01379` |
| M2 | `C01362` | M11 | `C01380` |
| M3 | `C01363` | M12 | `C01381` |
| M4 | `C01374` | M14 | `C01384` |
| M5 | `C01375` | M15 | `C01385` |
| M6 | `C01376` | M16 | `C01386` |
| M7 | `C01377` | M17 | `C01387` |
| M8 | `C01378` | M18 | `C01388` |
| M9 | `C01373` | | |

### RER
| Ligne | LineRef |
|-------|---------|
| RER A | `C01742` |
| RER B | `C01726` |
| RER C | `C01727` |
| RER D | `C01728` |
| RER E | `C01732` |

### Transilien
| Ligne | LineRef | Ligne | LineRef |
|-------|---------|-------|---------|
| H | `C01737` | N | `C01736` |
| J | `C01739` | P | `C01730` |
| K | `C01738` | R | `C01731` |
| L | `C01740` | U | `C01741` |


---

## 🔗 Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Flux de données, diagrammes, détail des services
- [`AGENT.md`](AGENT.md) — Contexte complet pour agents IA (Cursor, Windsurf)
- [`CLAUDE.md`](CLAUDE.md) — Contexte pour Claude Code
- [`CHANGELOG.md`](CHANGELOG.md) — Historique des versions

---

## ⛔ Règles strictes

- **NE PAS** ajouter `express.static()` — HORIZN ne sert aucun fichier statique
- **NE PAS** servir de code frontend (HTML, JS, CSS)
- **NE PAS** commit les clés, tokens, ou `.env`

---

*HORIZN v2.1 — Léo Lesimple*
