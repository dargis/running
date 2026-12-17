# Running

Application web (PWA) de suivi de **marche**, de **course** et de **vélo**, pensée d'abord pour le téléphone.
Gratuite, sans compte, sans serveur : les sorties restent sur le téléphone. Français et anglais.

**Ouvrir l'application :** https://dargis.github.io/running/
Sur le téléphone : ouvrir le lien, puis *Partager › Sur l'écran d'accueil* (iPhone) ou *⋮ › Installer l'application* (Android).

## Fonctionnalités

**Marche et course : l'écran d'effort**
- Grand chrono (temps en mouvement avec pause automatique, ou temps écoulé), distance, allure ou vitesse actuelle et moyenne, énergie (kcal), pas et cadence, dénivelé, fréquence cardiaque (ceinture Bluetooth).
- Annonce vocale et vibration à chaque kilomètre, mode poche (écran noir, appui long pour revenir), carte facultative.

**Vélo : la navigation**
- Recherche d'une adresse ou d'un point sur la carte ; jusqu'à 3 itinéraires cyclables avec durée, distance, dénivelé (profil) et part du trajet face au vent.
- Carte qui suit et s'oriente (vue inclinée), bandeau de la prochaine manœuvre, guidage vocal, heure d'arrivée, recalcul automatique hors itinéraire.
- Trois vitesses moyennes : **en mouvement** (feux et arrêts exclus), **hors pauses**, **effective** (porte à porte) ; nombre d'arrêts et temps perdu ; puissance estimée.

**Le bilan**
- Carte colorée selon l'allure/vitesse, l'altitude, la fréquence cardiaque ou les **passages** (bleu, orange, rouge, violet selon le nombre de fois où l'on est passé au même endroit) ; détection des **tours**.
- Graphiques allure/vitesse, altitude (corrigée par un modèle de terrain), cardio : glisser le doigt montre l'endroit sur la carte.
- Kilomètre par kilomètre, tours, meilleurs efforts (1 km, 5 km, 10 km, semi, marathon ; 5 à 100 km à vélo), records personnels.
- « Ce que dit ta sortie » : conseils tirés des données (split négatif, régularité, cadence, arrêts, relief).
- Export GPX (Strava, Garmin…), partage, historique avec totaux par semaine et par année, sauvegarde/restauration.

**Apprendre** : une fiche par mesure (ce que c'est, comment c'est calculé, comment s'en servir). Toucher un chiffre pendant la sortie ouvre sa fiche.

**Exemples** : bilans de démonstration et simulation d'une sortie en direct (`?sim=1&rate=8`).

## Fiabilité des chiffres
- Rejet des points GPS imprécis (> 30 m) et des sauts impossibles, filtre de Kalman, pas de distance ajoutée à l'arrêt (aucune « distance fantôme » aux feux).
- Détection mouvement/arrêt avec hystérésis ; arrêts comptés au-delà de 4 à 5 s.
- Énergie : équations de l'ACSM (marche, course) et modèle physique de puissance (vélo).
- Enregistrement continu dans la base locale : une fermeture accidentelle propose de reprendre la sortie.

## Limite d'une application web
Le GPS d'une application web s'arrête quand l'écran est verrouillé. Running garde l'écran allumé (Wake Lock) et propose un mode poche noir pour économiser la batterie ; un éventuel trou est relié et signalé.

## Services utilisés (gratuits, sans clé)
Cartes [OpenFreeMap](https://openfreemap.org) (© OpenMapTiles, © contributeurs OpenStreetMap) avec MapLibre GL ;
itinéraires [OSRM de FOSSGIS](https://routing.openstreetmap.de) ; adresses [Photon](https://photon.komoot.io) / Nominatim ;
relief et météo [Open-Meteo](https://open-meteo.com).

## Développement
```bash
npm install
npm test          # tests du moteur (GPS, temps, arrêts, tours, efforts, énergie, podomètre)
npm run vendor    # recopie MapLibre dans vendor/
npm run serve     # http://localhost:8080
```

```
index.html, sw.js, manifest*.webmanifest   Structure, hors ligne, installation
locales/              Textes FR / EN (dont les fiches pédagogiques)
src/core/             Moteur pur et testé : geo, filters, tracker, analysis, energy, steps, nav, sim
src/services/         store (IndexedDB), net (itinéraires, adresses, relief, météo), sensors, gpx
src/ui/               map (MapLibre), charts (SVG), icons, format, feedback (voix, vibrations)
src/main.js           Écrans et logique de l'application
vendor/maplibre/      MapLibre GL JS (BSD-3)
```
