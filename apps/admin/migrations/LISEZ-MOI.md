# Migrations de la base

Chaque évolution qui a besoin d'une nouvelle table, colonne ou index ajoute ici
un fichier `AAAA-MM-JJ-nom.sql` (minuscules, tirets). Il est appliqué **une
seule fois**, par ordre de nom, à l'installation de la version
(`scripts/serveur/appliquer-migrations.sh`, lancé par `installer.sh` du paquet
de livraison et par `deploy.sh`), **après une sauvegarde de la base**.

Règles, pour que les saisies des agents ne soient jamais abîmées :

- **ajouter seulement** : pas de `DROP`, pas de `RENAME`, pas de `DELETE`
  de données. Une colonne devenue inutile reste en place ; la version
  précédente de l'application doit continuer à fonctionner avec la base
  migrée (c'est ce qui rend le retour arrière possible) ;
- **rejouable** : `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`,
  `CREATE INDEX IF NOT EXISTS`… ;
- une nouvelle colonne obligatoire reçoit une valeur par défaut, pour les
  lignes déjà saisies ;
- **ne jamais modifier** une migration déjà livrée : son empreinte est
  enregistrée dans la table `pj_migrations`, et l'installation s'arrête si le
  fichier a changé. Pour corriger, écrire une nouvelle migration ;
- si le code dépend de la migration dès son démarrage, l'ajouter aussi aux
  exigences de `scripts/check-deploy-schema.sh`.

Chaque migration est appliquée dans une transaction : en cas d'erreur, rien
n'est appliqué, les suivantes ne sont pas tentées et l'installation s'arrête
avant de toucher à la version en service.
