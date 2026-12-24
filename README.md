# Cadastre

Un site de cartes interactives pour préparer un terrain à plusieurs : parcelles cadastrales, notes, tracés, zones, pentes et vue 3D. Chaque lieu est un **projet**, créé depuis le site.

## Fonctionnalités
- **Projets** : l'administrateur choisit un nom, un centre et un rayon. Le site télécharge le cadastre, le relief, la photo aérienne, les bâtiments et les arbres (données publiques Etalab et IGN, France uniquement).
- **Accès** : rien n'est visible sans se connecter, et chacun ne voit que les projets qui lui sont ouverts.
- Carte pensée pour le téléphone : OpenStreetMap, plan IGN, photos aériennes, pentes en couleur, position GPS.
- Fiche de chaque parcelle : surface, pente moyenne, note commune, messages, étoiles, et « parcelle du projet » (en violet sur la carte).
- Zones avec leur surface, tracés avec leur longueur, lieux avec un symbole, messages et liens de partage.
- **Scénarios** : plusieurs versions d'un même plan, à copier, comparer et montrer à tout le monde en même temps. Les modifications des autres apparaissent en quelques secondes.
- **Tableau** des parcelles, zones, tracés et lieux : tri, recherche, total, modification directe et fichier Excel.
- Vue 3D : relief, bâtiments, arbres du LiDAR, tracés et zones, avec une version simplifiée pour les téléphones qui n'ouvrent pas la 3D habituelle.
- **Hors ligne** : un projet déjà ouvert sur l'appareil s'ouvre sans réseau, 3D comprise, avec les fonds de carte déjà vus. Ce qui est écrit ou dessiné sans réseau est gardé sur l'appareil et envoyé au retour de la connexion.

## Architecture technique
- **Backend** : Serveur Node.js utilisant le framework `express`.
- **Base de données** : Fichier local `SQLite` (`database.sqlite`) généré automatiquement au premier lancement.
- **Frontend** : Pur HTML/CSS/JS pour une légèreté maximale sur mobile, rendu dynamique avec `Leaflet` et `three.js`, sans étape de compilation.
- **Sécurité** : Chiffrement des mots de passe avec `bcrypt` et authentification par `JSON Web Tokens (JWT)`.

## Comment déployer

### Prérequis
- [Node.js](https://nodejs.org/) installé sur votre machine.

### Lancement
1. Placez les fichiers du projet dans un dossier de votre choix.
2. Ouvrez un terminal dans ce dossier et installez les paquets requis :
   ```bash
   npm install
   ```
3. Copiez `.env.example` vers `.env` et remplissez `SECRET_KEY` et `DEFAULT_ADMIN_PASSWORD`.
4. Démarrez le serveur (il va automatiquement créer le fichier `database.sqlite` s'il n'existe pas) :
   ```bash
   npm start
   ```
5. Ouvrez votre navigateur et accédez à [http://localhost:3000](http://localhost:3000) (ou via l'adresse IP locale de l'ordinateur hébergeur si vous consultez avec votre téléphone).

*(Le premier compte est **Nom d'utilisateur :** `admin`, avec le mot de passe choisi dans `.env`).* Il crée ensuite les projets et les autres comptes depuis la page d'accueil.

### Tests
```bash
npm run check          # quelques secondes : serveur, base de données, préparation des projets, logique des pages
npm run test:browser   # environ une minute : le site dans un vrai navigateur (Chrome ou Chromium)
```
Rien ne touche au réseau ni aux vraies données. Détails dans [AGENTS.md](AGENTS.md).

### Mise en production
Un push sur `master` vérifie puis déploie automatiquement le site. Voir [AGENTS.md](AGENTS.md).

## Crédits
Ce projet a été intégralement pensé et développé par Intelligence Artificielle, via **GitHub Copilot** propulsé par le modèle **Gemini 3.1 Pro**.
