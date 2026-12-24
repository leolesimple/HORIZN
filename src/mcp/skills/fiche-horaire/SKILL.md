---
name: fiche-horaire
description: >-
  Fiche horaire d'une journée entre deux arrêts d'Île-de-France, en widget, texte ou PDF. À utiliser pour « horaires Houilles Asnières le 25 décembre », « premier et dernier train ».
---

# Fiche horaire

Le nom du service s'écrit toujours **InfoStation**, avec un I et un S majuscules, dans les titres, les widgets et le texte. Jamais « Infostation », « infostation » ni « INFOSTATION », même si l'utilisateur ou le nom technique du serveur l'écrit ainsi.

## Données

1. Pas de `search_stop` avant : `timetable` et `timetable_pdf` acceptent les noms d'arrêts. Passer `line` ou `mode` si l'utilisateur les donne. Nom ambigu : la réponse liste les arrêts, lui faire choisir.
2. `timetable` pour un widget ou du texte, `timetable_pdf` seulement si un PDF est demandé. Ne pas appeler les deux. Dans un widget, appeler `line_icon` en même temps si la ligne est connue.

Seuls les trajets directs existent. Sans résultat, vérifier que les deux arrêts sont du même mode, puis dire qu'il faut une correspondance.

## Lire la réponse

- `Ligne L (rail) C01740 #D282BE` : nom, mode, identifiant, couleur.
- `L POPU → Gare Saint-Lazare, 12 min : 05:02-05:15(13) 05:17-05:30` : train ou direction, durée habituelle, puis départ-arrivée. `(13)` est la durée de ce trajet quand elle diffère.
- La durée vient des secondes : elle peut différer d'une minute de l'écart entre les heures affichées. Garder celle de la réponse.
- La journée va de 03:00 à 03:00 : un départ à 00:38 a lieu le lendemain et se place en fin de fiche.

## Affichage

- Moins de 60 trajets : une ligne par trajet (ligne, train, départ, arrivée, durée).
- Au-delà : une grille, une rangée par heure et les minutes à la suite.
- Mettre en avant le premier et le dernier départ, et marquer « +1 » ceux du lendemain.
- Dans un widget, logo de ligne avec `line_icon`, inséré tel quel et défini une seule fois. Sinon, pastille à la couleur de la ligne. Style sobre.
- Toujours écrire : horaires théoriques, hors perturbations, document non officiel.
- Pour le jour même, proposer les prochains départs en temps réel.
