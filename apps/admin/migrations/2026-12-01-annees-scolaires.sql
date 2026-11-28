-- Clôture de l'année scolaire (1er septembre → 31 août) et archive annuelle.
--
-- annees_scolaires_clotures : une ligne par année clôturée (qui, quand, combien).
-- archives_annee : chaque élément archivé, tel qu'il était au moment de la
-- clôture (to_jsonb de la ligne d'origine), consultable en lecture seule.
-- Les archives sont supprimées avec leur clôture, 5 ans après la fin de
-- l'année (registre RGPD : 3 ans, puis 2 ans d'archive intermédiaire).
--
-- Ajouts seulement, rejouable : aucune donnée existante n'est modifiée.

CREATE TABLE IF NOT EXISTS annees_scolaires_clotures (
  tenant_id        VARCHAR(50) NOT NULL,
  annee            TEXT NOT NULL CHECK (annee ~ '^[0-9]{4}-[0-9]{4}$'),
  debut            DATE NOT NULL,
  fin              DATE NOT NULL,
  cloturee_le      TIMESTAMPTZ NOT NULL DEFAULT now(),
  cloturee_par     TEXT,
  cloturee_par_nom TEXT,
  sauvegarde       TEXT,
  comptes          JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (tenant_id, annee)
);

CREATE TABLE IF NOT EXISTS archives_annee (
  id          BIGSERIAL PRIMARY KEY,
  tenant_id   VARCHAR(50) NOT NULL,
  annee       TEXT NOT NULL,
  categorie   TEXT NOT NULL,
  id_origine  TEXT,
  donnees     JSONB NOT NULL,
  FOREIGN KEY (tenant_id, annee) REFERENCES annees_scolaires_clotures (tenant_id, annee) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_archives_annee_categorie ON archives_annee (tenant_id, annee, categorie);
