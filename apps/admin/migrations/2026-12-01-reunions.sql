-- Espace « Réunions » : ordre du jour, relevé de décisions, suivi, et idées
-- de points proposées par les animateurs.
--
-- reunions              : une réunion d'équipe. Statut :
--                           'brouillon' → ordre du jour en préparation, vu de l'admin seul ;
--                           'partagee'  → ordre du jour diffusé aux animateurs ;
--                           'cloturee'  → relevé de décisions diffusé (archive consultable).
-- reunion_points        : points de l'ordre du jour, et ce qui s'y est dit (compte_rendu).
-- reunion_decisions     : décisions du relevé, avec responsable, échéance et état de suivi.
-- reunion_propositions  : idées de points envoyées par les animateurs pour une
--                         prochaine réunion ; l'admin les retient (elles deviennent
--                         un point de l'ordre du jour) ou les écarte.
--
-- Ajouts seulement, rejouable : aucune donnée existante n'est modifiée.

CREATE TABLE IF NOT EXISTS reunions (
  id           TEXT PRIMARY KEY,
  tenant_id    VARCHAR(50) NOT NULL,
  titre        TEXT NOT NULL,
  date         DATE NOT NULL,
  heure_debut  TEXT NOT NULL DEFAULT '',
  heure_fin    TEXT NOT NULL DEFAULT '',
  lieu         TEXT NOT NULL DEFAULT '',
  statut       TEXT NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'partagee', 'cloturee')),
  presents     TEXT NOT NULL DEFAULT '',
  excuses      TEXT NOT NULL DEFAULT '',
  notes        TEXT NOT NULL DEFAULT '',
  partagee_le  TIMESTAMPTZ,
  cloturee_le  TIMESTAMPTZ,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reunions_tenant_date ON reunions (tenant_id, date DESC);

CREATE TABLE IF NOT EXISTS reunion_points (
  id              TEXT PRIMARY KEY,
  reunion_id      TEXT NOT NULL REFERENCES reunions (id) ON DELETE CASCADE,
  tenant_id       VARCHAR(50) NOT NULL,
  ordre           INTEGER NOT NULL DEFAULT 0,
  titre           TEXT NOT NULL,
  details         TEXT NOT NULL DEFAULT '',
  porteur         TEXT NOT NULL DEFAULT '',
  duree_minutes   INTEGER CHECK (duree_minutes IS NULL OR duree_minutes BETWEEN 1 AND 600),
  proposition_id  TEXT,
  compte_rendu    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_reunion_points_reunion ON reunion_points (reunion_id, ordre);

CREATE TABLE IF NOT EXISTS reunion_decisions (
  id           TEXT PRIMARY KEY,
  reunion_id   TEXT NOT NULL REFERENCES reunions (id) ON DELETE CASCADE,
  point_id     TEXT REFERENCES reunion_points (id) ON DELETE SET NULL,
  tenant_id    VARCHAR(50) NOT NULL,
  ordre        INTEGER NOT NULL DEFAULT 0,
  texte        TEXT NOT NULL,
  responsable  TEXT NOT NULL DEFAULT '',
  echeance     DATE,
  statut       TEXT NOT NULL DEFAULT 'a_faire' CHECK (statut IN ('a_faire', 'en_cours', 'fait')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reunion_decisions_reunion ON reunion_decisions (reunion_id, ordre);
CREATE INDEX IF NOT EXISTS idx_reunion_decisions_suivi ON reunion_decisions (tenant_id, statut);

CREATE TABLE IF NOT EXISTS reunion_propositions (
  id          TEXT PRIMARY KEY,
  tenant_id   VARCHAR(50) NOT NULL,
  auteur_id   TEXT,
  auteur_nom  TEXT NOT NULL DEFAULT '',
  titre       TEXT NOT NULL,
  details     TEXT NOT NULL DEFAULT '',
  statut      TEXT NOT NULL DEFAULT 'proposee' CHECK (statut IN ('proposee', 'retenue', 'ecartee')),
  reunion_id  TEXT REFERENCES reunions (id) ON DELETE SET NULL,
  reponse     TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  traitee_le  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_reunion_propositions_tenant ON reunion_propositions (tenant_id, statut, created_at DESC);
