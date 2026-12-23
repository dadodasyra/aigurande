# Cadastre

Un site de cartes interactives pour préparer un terrain à plusieurs : parcelles cadastrales, notes, tracés, zones, pentes et vue 3D. Chaque lieu est un **projet**, créé depuis le site.

## Fonctionnalités
- **Projets** : l'administrateur choisit un nom, un centre et un rayon. Le site télécharge le cadastre, le relief, la photo aérienne, les bâtiments et les arbres (données publiques Etalab et IGN, France uniquement).
- **Accès** : rien n'est visible sans se connecter, et chacun ne voit que les projets qui lui sont ouverts.
- Carte mobile-first (Leaflet) : OpenStreetMap, plan IGN, photos aériennes, pentes en couleur, position GPS.
- Fiche de chaque parcelle : note commune, messages individuels, évaluation, mise en violet des parcelles du projet.
- Tracés de réseaux, zones avec leur surface, lieux-dits, commentaires, liens de partage. Les modifications des autres apparaissent en quelques secondes.
- Vue 3D : relief, bâtiments, arbres du LiDAR, tracés et zones.
- **Hors ligne** : ce qui est écrit ou dessiné sans réseau est gardé sur l'appareil et envoyé au retour de la connexion.

## Architecture technique
- **Backend** : Serveur Node.js utilisant le framework `express`.
- **Base de données** : Fichier local `SQLite` (`database.sqlite`) généré automatiquement au premier lancement.
- **Frontend** : Pur HTML/CSS/JS pour une légèreté maximale sur mobile, rendu dynamique avec `Leaflet`.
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

### Mise en production
Un push sur `master` vérifie puis déploie automatiquement le site. Voir [AGENTS.md](AGENTS.md).

## Crédits
Ce projet a été intégralement pensé et développé par Intelligence Artificielle, via **GitHub Copilot** propulsé par le modèle **Gemini 3.1 Pro**.
