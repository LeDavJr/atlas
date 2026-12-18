# Atlas — environnement cloud

Projet Supabase de développement : `atlas-dev`  
Région : `eu-west-3` (Paris)  
Projet ref : `tlvnwsttxpqevxuhjtlm`  
Offre de l'organisation : Free

## Schéma actuellement déployé

Toutes les tables du schéma `public` ont RLS activé. Les règles isolent les données par restaurant à partir de `restaurant_members`. Les relations sensibles utilisent des clés étrangères composites incluant `restaurant_id` afin d'empêcher les références croisées entre établissements.

Tables :
- Identités : `profiles`, `restaurant_members`, `employee_profiles`, `restaurant_invites`
- Établissements : `restaurants`, `restaurant_settings`
- Salle : `floor_plan_rooms`, `floor_plan_table_states`, `table_sessions`, `table_session_items`
- Stocks : `stock_areas`, `stock_categories`, `stock_products`, `stock_movements`
- Commandes : `service_orders`, `service_order_items`, `order_station_tickets`
- Réservations : `reservations`, `reservation_requests`

Realtime est activé pour les sessions de table, les paniers, les commandes, les tickets de poste, les stocks, les réservations et les plans de salle.

## Fonctions

- `public.create_restaurant(p_name, p_timezone)` crée un établissement et attribue le rôle owner à l'utilisateur authentifié.
- `private.has_restaurant_role(...)` centralise les vérifications de rôle pour les politiques RLS.
- `private.handle_new_auth_user()` crée automatiquement un profil lorsqu'un compte Supabase Auth est ajouté.

## Sécurité

- Seule la clé publishable `sb_publishable_...` est utilisée côté navigateur.
- Aucune clé `service_role` / `sb_secret_...` n'est présente dans le dépôt.
- La fonction de bootstrap de restaurant est SECURITY INVOKER ; la création est autorisée par les politiques RLS.
- Les tables sont vides ; aucune donnée locale ou réelle n'a été importée.

## Configuration navigateur

La page `cloud-setup.html` permet de créer un compte ou de se connecter et de créer/sélectionner un restaurant. Elle utilise `@supabase/supabase-js` version 2.120.1.
