# HORIZN — Architecture & Flux

---

## 1. Arborescence du projet

```
HORIZN/
├── js/
│   ├── index.js                    ← Point d'entrée Express, routes, graceful shutdown
│   ├── middleware/
│   │   ├── auth.js                 ← API keys (frontend/admin) + JWT
│   │   ├── rateLimit.js            ← Rate limiting par route
│   │   └── security.js             ← Fichiers sensibles + headers sécurité
│   ├── services/
│   │   ├── CacheService.js         ← Cache SQLite avec TTL
│   │   ├── DeparturesService.js    ← Fusion GTFS + PRIM StopMonitoring
│   │   ├── GTFSService.js          ← SQLite GTFS statique
│   │   ├── TrafficService.js       ← disruptions_bulk → filtré par lineRef/stopId
│   │   ├── EquipmentService.js     ← disruptions_bulk → filtres équipements
│   │   ├── SearchService.js        ← Recherche d'arrêts par nom
│   │   ├── LoggerService.js        ← Logs JSON lines journaliers
│   │   └── AdminService.js         ← Stats, cache, health, logs
│   └── scripts/
│       ├── setupGTFS.js            ← Import GTFS IDFM (hash checking, swap atomique)
│       ├── keys.js                 ← Gestionnaire de clés API
│       └── migrateStops.js         ← Migration arrêts
├── json/
│   └── arrets-stopPoint.json       ← Référentiel des arrêts (~18 Mo, versionné, embarqué dans l'image)
├── data/
│   ├── infostation.db              ← DB GTFS (2.7 GB)
│   ├── api_keys.json               ← Clés API managées
│   └── logs/                       ← Logs JSON lines (YYYY-MM-DD.jsonl)
├── db/
│   └── schema.sql                  ← Schéma SQLite GTFS
├── docs/
│   └── ARCHITECTURE.md             ← Ce fichier
├── Dockerfile
├── docker-compose.yml              ← Prod (image GHCR)
├── docker-compose.dev.yml          ← Surcharge dev (build local)
├── .env.example
├── README.md
├── AGENT.md
├── CLAUDE.md
├── CHANGELOG.md
└── package.json
```

---

## 2. Middleware stack (ordre d'exécution)

```
1. denySensitivePaths   ← Bloque fichiers sensibles (.env, api_keys.json, .*)
2. securityHeaders       ← X-Content-Type-Options, X-Frame-Options, Cache-Control
3. CORS                  ← Restriction d'origine (infostation.fr, beta.infostation.fr)
4. Request ID            ← X-Request-ID (généré ou transmis)
5. Logging               ← JSON lines (LoggerService)
6. Rate Limiting         ← Par classe de route + par clé API (sha256(clé), fallback IP si clé inconnue)
7. Auth                  ← requireFrontend / requireAdmin (API keys + JWT) + KeyUsageService.record()
8. Route handlers         ← /next, /traffic, /search, /equipments, /timetable, /status, /admin/*
```

---

## 3. Flux de données

### 3.1 Diagramme général

```mermaid
graph TB
    subgraph "Clients"
        C1["🌐 Infostation.fr"]
        C2["🤖 Agents IA / LLM"]
        C3["🔧 curl / Postman"]
    end

    subgraph "HORIZN API (Express :3003)"
        SEC["Middlewares<br/>Sécurité + Auth + Rate Limit"]
        
        subgraph "Services"
            DS["DeparturesService<br/>(/next, /nextTrains)"]
            TS["TrafficService<br/>(/traffic)"]
            ES["EquipmentService<br/>(/equipments)"]
            SS["SearchService<br/>(/search)"]
            GS["GTFSService<br/>(/timetable)"]
        end
        
        subgraph "Cache / Stockage"
            CACHE["CacheService<br/>SQLite (data/cache.db)"]
            STOPMAP["stopsMap<br/>arrets-stopPoint.json"]
        end
    end

    subgraph "Sources externes"
        PRIM["PRIM IDFM"]
        GTFS_FILE["GTFS SQLite<br/>(2.7 GB, 10.4M stop_times)"]
    end

    C1 -->|"X-API-Key: frontend"| SEC
    C2 -->|"X-API-Key: frontend"| SEC
    C3 -->|"X-API-Key"| SEC
    SEC --> DS
    SEC --> TS
    SEC --> ES
    SEC --> SS
    SEC --> GS
    DS --> CACHE
    TS --> CACHE
    ES --> CACHE
    DS --> STOPMAP
    GS --> STOPMAP
    DS --> PRIM
    TS --> PRIM
    ES --> PRIM
    GTFS_FILE --> GS
```

### 3.2 Flux détaillé : `/next?stopId=DU496&full=true`

```mermaid
sequenceDiagram
    participant C as Client
    participant SEC as Middlewares
    participant DS as DeparturesService
    participant CS as CacheService
    participant TS as TrafficService
    participant ES as EquipmentService
    participant P as PRIM API

    C->>SEC: GET /next?stopId=DU496&full=true
    SEC->>SEC: denySensitivePaths → securityHeaders → CORS → Logging → Rate Limit → Auth
    SEC->>DS: getNextDepartures(stopId, full=true)
    
    DS->>CS: get("IDFM:DU496", 30)
    alt Cache valide (<30s)
        CS-->>DS: cached data
    else Cache expiré
        DS->>P: StopMonitoring(MonitoringRef=DU496)
        P-->>DS: SIRI response
        DS->>CS: set("IDFM:DU496", data)
    end

    alt full=true
        DS->>TS: getLineTraffic(null, stopArea)
        TS->>CS: get("disruptions_bulk", 90)
        alt Cache valide (<90s)
            CS-->>TS: cached disruptions
        else
            TS->>P: disruptions_bulk/v2
            P-->>TS: ~919 disruptions
            TS->>CS: set("disruptions_bulk", data)
        end
        TS-->>DS: filtered disruptions
        
        DS->>ES: getEquipmentStatus(stopArea)
        ES->>CS: get("disruptions_bulk", 90) 🔄 partagé
        ES-->>DS: equipment failures
    end

    DS-->>C: {stopId, departures, traffic?, equipments?}
```

### 3.3 Flux détaillé : `/traffic?lineRef=C01739`

```mermaid
sequenceDiagram
    participant C as Client
    participant TS as TrafficService
    participant CS as CacheService
    participant P as PRIM API

    C->>TS: getLineTraffic("C01739", null)
    TS->>CS: get("disruptions_bulk", 90)
    
    alt Cache valide (<90s)
        CS-->>TS: cached (~1.5 MB)
    else Cache expiré
        TS->>P: disruptions_bulk/v2
        P-->>TS: ~919 disruptions
        TS->>CS: set("disruptions_bulk", data)
    end
    
    TS->>TS: filter(lineId contains "C01739")
    TS-->>C: {lineRef, count, messages}
```

---

## 4. Services détaillés

### 4.1 CacheService.js

Cache SQLite persistant (`data/cache.db`, WAL), une table `cache(key, value, created_at)`. Le TTL est appliqué à la lecture, jamais à l'écriture. Survit aux rebuilds Docker (volume `data` monté).

```javascript
get(key, maxAge)  → data || null   // null si created_at + maxAge dépassé
set(key, data)    → void
```

**Caches actifs :**

| Clé | Données | TTL | Type |
|-----|---------|-----|------|
| `IDFM:{stopId}` | Réponse PRIM StopMonitoring | 30s | SQLite |
| `disruptions_bulk` | Dataset complet disruptions_bulk (partagé par traffic et equipments) | 90s | SQLite |
| `v2:{query}:{count}` | Résultats recherche texte (Navitia places) | 24h | SQLite |
| `nearby:{lat}:{lon}:{radius}:{count}` | Résultats recherche géographique | 24h | SQLite |

### 4.2 DeparturesService.js

Fusionne données temps réel (PRIM StopMonitoring) et GTFS statique.

**Algorithme :**
1. Récupérer départs PRIM via StopMonitoring
2. Compléter avec horaires GTFS si `includeGTFS`
3. Fusionner (temps réel prioritaire)
4. Trier par heure de départ
5. Enrichir avec infos d'arrêt (nom, géopoint, accessibilité)

### 4.3 TrafficService.js

Récupère les perturbations depuis `disruptions_bulk/disruptions/v2` et filtre côté serveur.

**Filtres :**
- `lineRef` → filtre par `impactedSections[].lineId`
- `stopId` → filtre par `impactedSections[].stopArea.id`

### 4.4 EquipmentService.js

Extrait les pannes d'équipements depuis le même dataset `disruptions_bulk`.

**Types détectés :** `ESCALATOR`, `ELEVATOR`, `TRAIN_ACCESS`, `PARKING`, `OTHER`

### 4.5 SearchService.js

Recherche d'arrêts/gares par nom.

**Paramètres :** `q` (min 2 caractères), `count` (max 50). Cache 24h.

### 4.6 GTFSService.js

Accès aux horaires GTFS stockés dans SQLite (2.7 GB, 10.4M stop_times).

- `getDayTimetable(stopId, date)` → tous les passages de la journée
- `isAvailable()` → vérifie que la base est chargée
- Import : `npm run setup-gtfs` (cron 08:05, 13:05, 17:05)

### 4.7 LoggerService.js

Logs JSON lines dans `data/logs/YYYY-MM-DD.jsonl`.

Champs : `ts`, `reqId`, `method`, `path`, `query`, `status`, `duration`, `ip`, `ua`.

### 4.8 AdminService.js

Stats, logs, cache, health pour les routes admin.

- `getTodaysStats()` → total reqs, erreurs, avg/max/min duration, byPath
- `getRecentLogs(limit, since)` → dernières entrées de logs
- `queryLogs({path, statusMin, statusMax, durationMin, limit})` → logs filtrés
- `getCacheStatus()` → état du cache SQLite (entrées, taille totale, âge)
- `getHealth()` → uptime, GTFS disponible

### 4.9 KeyUsageService.js

Suivi de la dernière utilisation des clés API.

- `record(key)` → accumule un delta en mémoire (appelé par le middleware auth à chaque requête acceptée)
- `flush()` → merge du delta dans `data/api_keys.json` (relecture + write atomique tmp/rename) ; synchrone
- `start()` / `stop()` → timer de flush 30 s (`unref`), pilotés par `js/index.js` (boot / shutdown)
- `report()` → inventaire des clés (aperçu masqué) + quota temps réel (`rateLimit.getUsage`) pour `GET /admin/keys`

Champs persistés par clé : `lastUsedAt` (ISO 8601), `usageCount`. Les clés `.env` sont suivies en mémoire uniquement.

---

## 5. Authentification

### Deux sources (cumulatives)

1. **`.env`** — `FRONTEND_API_KEY`, `ADMIN_API_KEY` (fallback)
2. **`data/api_keys.json`** — clés managées via `npm run keys`

Le middleware auth recharge le fichier à chaud si modifié (stat check). Chemin surchargeable via `API_KEYS_FILE`.

Chaque requête acceptée est enregistrée par `KeyUsageService` (`lastUsedAt`, `usageCount`, flush différé
dans `data/api_keys.json`). `GET /admin/keys` — et le bloc `keys` de `GET /admin/horizn` — exposent
l'inventaire (aperçu masqué), la dernière utilisation et la consommation de quota en temps réel.

### Niveaux

| Niveau | Accès |
|--------|-------|
| `frontend` | Routes publiques |
| `admin` | Routes admin + publiques |

---

## 6. Sécurité

### Fichiers protégés

Tout path avec `.env`, `api_keys.json`, `package.json`, `.*`, `..` → 403 avant toute route.

### Headers

- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Cache-Control: no-store`
- `Referrer-Policy: strict-origin-when-cross-origin`

### Graceful shutdown

```
SIGTERM → stop accept new connections → wait in-flight → close DB → exit (timeout 10s)
```

---

## 7. Déploiement

### Docker

```bash
docker compose pull && docker compose up -d horizn   # prod, image GHCR
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build horizn   # build local
```

- Image : `node:20-alpine`
- Volume mounts : `data` (rw), `.env` (ro) (`json/` embarqué dans l'image) — pas de montage `js/cache` depuis le passage à SQLite
- Network : `heartbeat-net` (external)
- HEALTHCHECK : `GET :3003/health` toutes les 30s, 3 retries

### Cloudflare Tunnel

```
hostname: dev-horizn.infostation.fr → http://horizn:3003
hostname: isa.infostation.fr        → http://horizn:3003 (à venir)
```

---

## 8. GTFS

### Import

```bash
docker exec horizn node js/scripts/setupGTFS.js
```

- Téléchargement si ZIP > 24h
- Hash SHA256 pour détecter les changements
- Skip si inchangé (0.2s)
- Import full : ~118s pour 10.4M stop_times (2.7 GB)
- Swap atomique (`*.tmp` + `renameSync`) : 0 downtime

### Cron

```
5 8,13,17 * * *
```

Lancé en détaché (`docker exec -d`) — retour immédiat, pas de timeout.

---

## 9. Codes HTTP

| Code | Condition |
|------|-----------|
| `200` | Succès |
| `400` | Paramètre manquant/invalide |
| `401` | Auth requise (`X-API-Key` manquant ou invalide) |
| `403` | Fichier sensible / origine non autorisée |
| `404` | Données introuvables / route inexistante |
| `429` | Rate limit dépassé |
| `500` | Erreur interne |
| `502` | Erreur API externe (PRIM) |
| `503` | Base GTFS non chargée |
