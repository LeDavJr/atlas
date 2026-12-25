# Alia Browser Companion

Compagnon local Windows pour permettre à Alia d'utiliser un navigateur Google Chrome contrôlé, avec un profil dédié.

## Installation
1. Installer Node.js LTS depuis https://nodejs.org/
2. Décompresser ce dossier.
3. Double-cliquer sur `start.bat`.
4. Copier le jeton affiché dans le terminal dans les réglages de connexion navigateur d'Alia (l'intégration UI/API doit être activée).
5. Utiliser la fenêtre Chrome Alia et s'y connecter aux sites voulus.

Le navigateur utilise un profil séparé dans `chrome-profile`; il ne lit pas les cookies du profil Chrome personnel existant. C'est volontaire pour isoler les sessions.

## Sécurité
- Le serveur écoute uniquement sur 127.0.0.1.
- Requêtes limitées aux origines ATLAS autorisées et protégées par un jeton aléatoire.
- Navigation HTTP(S) seulement; accès localhost refusé.
- Le compagnon ne soumet pas de formulaires avec l'action fill.
- Ne pas communiquer le jeton. Fermer le terminal arrête l'accès.
- Les clics peuvent déclencher des actions sur les sites; surveiller la fenêtre et ne pas demander d'achat, paiement, suppression ou envoi sans confirmation humaine.

## Configuration
Variables facultatives : `ALIA_BROWSER_PORT`, `ALIA_BROWSER_TOKEN`.
