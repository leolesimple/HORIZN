CREATE TABLE IF NOT EXISTS stops (
  stop_id         TEXT PRIMARY KEY,
  stop_name       TEXT,
  stop_lat        REAL,
  stop_lon        REAL,
  zone_id         TEXT,
  location_type   INTEGER,
  parent_station  TEXT
);

CREATE TABLE IF NOT EXISTS routes (
  route_id         TEXT PRIMARY KEY,
  route_short_name TEXT,
  route_type       INTEGER,
  route_color      TEXT
);

CREATE TABLE IF NOT EXISTS trips (
  trip_id      TEXT PRIMARY KEY,
  route_id     TEXT,
  service_id   TEXT,
  shape_id     TEXT,
  trip_headsign TEXT
);

CREATE TABLE IF NOT EXISTS stop_times (
  trip_id        TEXT,
  stop_id        TEXT,
  arrival_time   TEXT,
  departure_time TEXT,
  stop_sequence  INTEGER
);

CREATE TABLE IF NOT EXISTS calendar (
  service_id  TEXT PRIMARY KEY,
  monday      INTEGER NOT NULL DEFAULT 0,
  tuesday     INTEGER NOT NULL DEFAULT 0,
  wednesday   INTEGER NOT NULL DEFAULT 0,
  thursday    INTEGER NOT NULL DEFAULT 0,
  friday      INTEGER NOT NULL DEFAULT 0,
  saturday    INTEGER NOT NULL DEFAULT 0,
  sunday      INTEGER NOT NULL DEFAULT 0,
  start_date  TEXT,
  end_date    TEXT
);

-- Exceptions au calendrier hebdomadaire : 1 = service ajouté, 2 = service supprimé
CREATE TABLE IF NOT EXISTS calendar_dates (
  service_id     TEXT NOT NULL,
  date           TEXT NOT NULL,
  exception_type INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shapes (
  shape_id         TEXT,
  shape_pt_lat     REAL,
  shape_pt_lon     REAL,
  shape_pt_sequence INTEGER
);

CREATE INDEX IF NOT EXISTS idx_shapes_id ON shapes(shape_id);
CREATE INDEX IF NOT EXISTS idx_calendar_dates_date ON calendar_dates(date, exception_type, service_id);
