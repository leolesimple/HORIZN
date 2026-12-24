---
name: ecran-departs
description: >-
  Écran des prochains départs en Île-de-France. À utiliser pour toute demande de prochains trains, RER, métros, trams ou bus à un arrêt : « prochains trains à Versailles ? », « quand passe mon bus ».
---

# Écran de départs

Le nom du service s'écrit toujours **InfoStation**, avec un I et un S majuscules, dans les titres, les widgets et le texte. Jamais « Infostation », « infostation » ni « INFOSTATION », même si l'utilisateur ou le nom technique du serveur l'écrit ainsi.

## Données

Un seul appel : `next_departures` avec le nom de l'arrêt, et `icons: true` si un widget est affiché. Il renvoie les passages, la couleur des lignes et les perturbations.

- Ligne citée par l'utilisateur : la passer dans `line`. Arrêt de métro, tram ou bus : passer `mode`.
- Nom vague (« Nanterre » : quatre gares), dans cet ordre : la gare habituelle de l'utilisateur si la mémoire la donne ; sinon sa position dans `lat` et `lon` si elle est disponible, le serveur prend alors la plus proche ; sinon appeler avec le nom et lui faire choisir dans la liste renvoyée.
- Dire en une phrase quelle gare a été choisie et pourquoi. Ne pas demander la position seulement pour ça.
- « Vers Paris », « vers la banlieue » : ne pas remplir `direction`, qui cherche dans le nom du terminus. Trier ensuite soi-même.
- Pas de `line_status` en plus, sauf si l'utilisateur demande le détail d'une perturbation.
- Départ depuis une adresse : `nearby_stops`, puis `next_departures` avec l'identifiant de l'arrêt choisi.

## Affichage

Si l'interface permet un widget, en faire un. Sinon, un tableau.

1. En-tête : nom de l'arrêt, heure du relevé, et la mention « horaires théoriques » si la réponse l'indique.
2. Une ligne par passage : logo de ligne, destination, code du train, heure, voie.
3. Bandeau du bas : titres des perturbations, les bloquantes d'abord. Rien s'il n'y en a pas.

Règles :

- Logo de ligne : le SVG fourni, inséré tel quel et défini une seule fois s'il se répète. Ne jamais le redessiner. Bus ou logo absent : pastille à la couleur fournie, texte noir ou blanc selon le contraste. Couleur absente : gris neutre, ne pas en inventer une.
- `heure` est l'heure attendue, retard déjà compris : ne pas ajouter `retard min` une seconde fois.
- Passage supprimé : le laisser à sa place, heure barrée, mention « supprimé ». L'état ne repose jamais sur la couleur seule.
- État « théorique » : horaire prévu, non suivi en temps réel. Le marquer discrètement.
- Voie absente : laisser vide, ne pas la deviner.
- Style sobre : pas de halo, pas d'ombre, pas d'animation, sauf demande.
- Un widget est une photo à l'heure du relevé : ne pas simuler de compte à rebours ni d'actualisation.
- « Information trafic indisponible » ne veut pas dire que le trafic est normal : l'écrire tel quel.
