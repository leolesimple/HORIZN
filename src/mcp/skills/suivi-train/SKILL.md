---
name: suivi-train
description: >-
  Suit un train d'Île-de-France arrêt par arrêt : position, retard, voies, suppressions. À utiliser pour « où est le XURA17 », « détail du train NANI46 », « mon RER arrive quand à Nation ».
---

# Suivi d'un train

Le nom du service s'écrit toujours **InfoStation**, avec un I et un S majuscules, dans les titres, les widgets et le texte. Jamais « Infostation », « infostation » ni « INFOSTATION », même si l'utilisateur ou le nom technique du serveur l'écrit ainsi.

## Données

- `train_info` avec le numéro (`XURA17`, `137633`) et la ligne. Un code de quatre lettres suivi de chiffres est en général un RER A ou B ; en cas de doute, demander la ligne.
- Numéro inconnu de l'utilisateur : `next_departures` à sa gare, puis le train choisi.
- Train introuvable : il n'est publié qu'environ une heure avant son départ. Le dire et proposer de réessayer. Ne pas présenter un autre train à la place.

## Affichage

1. En-tête : logo de ligne (`line_icon`, dans un widget seulement), numéro, ligne, origine → destination, retard actuel.
2. Une frise verticale : arrêts desservis, position du train, arrêts à venir.
3. Pour chaque arrêt : heure prévue, heure réelle ou attendue, voie.

Règles :

- Heure prévue barrée seulement si l'heure réelle ou attendue est différente.
- Arrêt supprimé : nom barré et mention « supprimé ».
- Si l'utilisateur a cité une gare, la mettre en avant et donner son heure en premier.
- Heure réelle absente : laisser vide, ne pas l'estimer.
- Style sobre, sans animation. Ne pas simuler l'avancée du train entre deux relevés.
