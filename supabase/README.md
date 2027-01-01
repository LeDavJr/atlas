# Atlas — environnement cloud

Projet Supabase de développement : `atlas-dev`  
Région : `eu-west-3` (Paris)  
Projet ref : `tlvnwsttxpqevxuhjtlm`  
Offre de l'organisation : Free

## Schéma actuellement déployé

Toutes les tables du schéma `public` ont RLS activé. Les règles isolent les données par restaurant à partir de `restaurant_members`. Les relations sensibles utilisent des clés étrangères composites incluant `restaurant_id` afin d'empêcher les références croisées entre établissements. Six tables internes (stockage OAuth Alexa, comptes de fidélité et verrous de consultation) n'exposent aucune politique RLS ni privilège direct à `anon` ou `authenticated` ; elles sont réservées aux opérations serveur autorisées.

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
- La protection Supabase Auth contre les mots de passe compromis est signalée comme désactivée. Supabase réserve cette option aux offres Pro et supérieures ; le projet `atlas-dev` étant sur Free, ce contrôle ne peut pas être activé sans changement d'offre.
- La fonction de bootstrap de restaurant est SECURITY INVOKER ; la création est autorisée par les politiques RLS.
- Les données opérationnelles du projet de développement peuvent évoluer pendant les essais. Ne pas considérer `atlas-dev` comme une base vierge : vérifier les snapshots et historiques présents avant toute remise à zéro.

## Configuration navigateur

La page `cloud-setup.html` permet de créer un compte ou de se connecter et de créer/sélectionner un restaurant. Elle utilise `@supabase/supabase-js` version 2.120.1.


## Envoi des invitations par e-mail

La fonction Edge `send-employee-invite` envoie l'invitation créée depuis Équipe via Resend. Elle exige un JWT Supabase valide et vérifie que l'appelant possède le rôle `owner` ou `manager` sur le restaurant. Elle lit le destinataire depuis l'invitation déjà enregistrée dans `restaurant_app_state`, puis envoie le lien court. La clé Resend n'est jamais chargée dans le navigateur.

Secrets à renseigner dans Supabase → Edge Functions → Secrets :

- `RESEND_API_KEY` : clé API Resend avec droit d'envoi.
- `ATLAS_EMAIL_FROM` : expéditeur appartenant à un domaine vérifié dans Resend, par exemple `Atlas <notifications@votredomaine.fr>`.

Le code source de la fonction est dans `supabase/functions/send-employee-invite/index.ts`. La fonction est déployée avec `verify_jwt=true` : la passerelle Supabase valide le JWT avant l'exécution, puis le code revérifie l'utilisateur et son rôle `owner` ou `manager`.

Resend n'autorise pas l'expéditeur de test `onboarding@resend.dev` à envoyer librement à des destinataires externes ; un domaine d'envoi vérifié est nécessaire pour les e-mails des employés.

## Accès aux pads collaborateurs sans compte administrateur

La page collaborateur accepte un lien court `employee.html#i=<token>`. Le token aléatoire de 128 bits agit comme une clé d'accès limitée au PAD ; aucun identifiant ou mot de passe administrateur n'est demandé au salarié.

La fonction Edge `employee-pad-sync` vérifie le token dans les invitations stockées côté serveur. Elle ne renvoie au PAD qu'un sous-ensemble des données nécessaires (catalogue, plan de salle, réservations, demandes et session de ce collaborateur). À l'enregistrement, elle n'accepte que les mises à jour prévues pour un PAD : quantités de stock, états des tables, réservations/demandes, commandes envoyées et session du collaborateur. Elle ne donne pas accès aux invitations des autres employés ni à l'administration et ne transmet pas le code PIN administrateur.

La fonction utilise la clé `SUPABASE_SERVICE_ROLE_KEY` uniquement côté serveur. Elle est déployée avec `verify_jwt=false` parce qu'elle authentifie elle-même chaque appel à l'aide du token d'invitation aléatoire. Un lien doit rester privé et être communiqué uniquement au collaborateur concerné.


## Gestion des accès employés

Chaque invitation possède un champ `accessEnabled` (actif par défaut). Le responsable peut le désactiver ou le réactiver depuis l'administration, après saisie du code administrateur à 6 chiffres. Les invitations sont supprimées en retirant leurs tokens du snapshot `employeeInvitations`, ce qui révoque immédiatement les anciens liens au prochain contrôle du PAD.

Le code administrateur est conservé sous forme d'empreinte SHA-256 dans `restaurant_settings.settings.managerPinHash`, et non dans le snapshot partagé avec les employés. La politique de lecture de `restaurant_settings` est réservée aux rôles `owner` et `manager`. La passerelle PAD ne renvoie jamais cette empreinte au navigateur d'un employé.

La fonction Edge `employee-pad-sync` vérifie le token court à chaque chargement et chaque synchronisation :
- accès actif : données nécessaires au PAD et synchronisation des sessions, commandes, stocks et réservations ;
- accès désactivé : écran « Vous n'êtes pas en services », puis accès limité aux réservations ; côté serveur, seules les modifications de réservations sont acceptées ;
- invitation supprimée : le PAD reçoit un statut révoqué et quitte l'espace collaborateur.

Le mode hors service continue à autoriser la prise de réservations, mais pas la prise de commande, l'occupation des tables ni la gestion des stocks.

## ATLAS Analytics

The Admin analytics module is a separate frontend feature (`js/analytics.js`, `css/analytics.css`) integrated into the existing Admin navigation. It does not replace `AtlasCloud`, `app.js`, the employee PAD, or the cash-closing workflow.

### Data semantics

- Sales reports use normalized `service_orders` and `service_order_items`. Their amount is the value of ordered line items (`quantity * unit_price`), not cash received.
- Real cash payments are normalized into `restaurant_analytics_payments`. The idempotent importer reads transaction IDs from the existing `restaurant_app_state.payload.cashRegister.closings[].transactions` and the current cycle. The existing cash snapshot remains the source of truth; Analytics adds a searchable, deduplicated ledger without deleting or changing the snapshot.
- The payment report separates settled sales (`amountCents`), explicit card tips, and total received (settled sales plus tips). The cash register's `amountCents` already excludes card tips; tips must never be subtracted a second time. The payment method and timestamp are preserved from the cash transaction.
- New normalized order lines snapshot their VAT rate and calculated VAT at insertion. The trigger resolves product/category VAT from the current legacy stock catalogue, including inherited parent-category rates. If a legacy product name/category match is ambiguous, no rate is guessed.
- Old order lines without a historical VAT rate remain marked as unknown. The report never reconstructs past VAT using today's product rate.
- Discounts are stored as a line snapshot field; the current UI/report does not yet expose a complete discount/refund accounting workflow.

### Reports, filters and exports

- Reports: overview, orders trend, product sales, sales by employee, stock movements, reservations, actual cash payments, and historical VAT.
- Server-side filters support employee, product and service. Service buckets currently use the restaurant timezone: lunch 10:00–14:59, dinner 17:00–23:59, and other hours.
- Custom reports are saved per user in `restaurant_analytics_custom_reports`, including the selected report, date range and filters. They do not create or alter operational data.
- CSV export remains available. XLSX uses SheetJS and PDF uses jsPDF; exports are audited through `restaurant_analytics_audit` and require the export permission.
- Alia's `atlas-intelligence` Edge Function now receives trusted Analytics aggregates for financial questions: the last 30 days of cash transactions, ordered-item value, and VAT coverage. The Edge Function verifies the active owner membership before reading or importing financial data. The existing Alexa-linked authentication path is retained.

### Tables, permissions and RPCs

- `restaurant_analytics_preferences`: per-user hidden reports, favorites, and display order.
- `restaurant_user_permissions`: explicit per-user permission grants.
- `restaurant_analytics_settings`: restaurant-level analytics settings.
- `restaurant_analytics_audit`: report-view and export audit trail.
- `restaurant_analytics_payments`: deduplicated cash transactions imported from the existing cash snapshot.
- `restaurant_analytics_custom_reports`: per-user saved report definitions.
- `service_order_items` now has nullable historical VAT and discount snapshot columns. Existing rows are not retroactively assigned a tax rate.
- `private.has_analytics_permission` checks active restaurant membership and explicit grants. Owners retain full access. Other users receive no Analytics access until the owner grants the relevant permissions. Permission administration is owner-only.
- Report, payment-import and tax RPCs run as the calling user (`SECURITY INVOKER`) and rely on tenant RLS policies. Date ranges are limited to 731 days.

### Verification and known limits

### Contrôles supplémentaires (2027-01-01)

- Les helpers privés `atlas_try_bigint(text)` et `atlas_try_timestamptz(text)` sont des parseurs défensifs sans effet de bord. Leur exécution est accordée à `authenticated` pour permettre à la RPC protégée `atlas_analytics_sync_cash_snapshot` d'importer les paiements ; les droits directs sur les tables financières restent gouvernés par RLS.
- Le test de synchronisation de la caisse avec un contexte owner authentifié a importé/mis à jour 3 paiements récents. Les 3 transactions du snapshot courant sont désormais toutes présentes dans `restaurant_analytics_payments`.
- Tests RPC authentifiés exécutés : synchronisation caisse, rapport caisse, rapport TVA, pertes, annulations de paiements et ventes par employé.
- Dans les données de développement testées, 6 anciennes lignes de commande n'ont pas de taux TVA historique ; elles restent explicitement inconnues, sans reconstruction à partir des taux actuels.


- Supabase migrations were applied additively to `atlas-dev`.
- Cash snapshot import was tested against the existing development data: 4 unique payment transactions were imported, totaling 6,135 cents (61.35 €), with 0 cents of explicit tips.
- The development database currently has no normalized service orders or order items, so sales and VAT reports currently return empty/zero results until those operational records are written.
- The VAT snapshot trigger resolves from the legacy catalogue by normalized product mapping or a unique exact product/category name match. If neither is reliable, the rate remains unknown by design.
- Alia's Analytics context is limited to a rolling 30-day window; detailed arbitrary-period natural-language queries are not yet exposed as a dedicated Alia tool.
- No browser-based visual smoke test has been completed. The code is prepared for GitHub Pages, but the live Pages deployment still needs to be checked in a browser.



## Alexa / Alia

- La fonction de liaison de compte Alexa est versionnée dans `supabase/functions/alexa-alia/index.ts`.
- Le endpoint du Skill Alexa est versionné dans `supabase/functions/alexa-skill/index.ts` et déployé séparément.
- Les sources suivies dans GitHub doivent rester la référence avant tout redéploiement. Le Skill Alexa utilise son propre mécanisme de validation des requêtes Alexa ; son endpoint reste déployé avec `verify_jwt=false`.

## Historique des migrations

Le projet `atlas-dev` possède un historique Supabase de 53 migrations appliquées. Les fichiers de migration sont nommés avec les versions de l'historique Supabase ; les SQL dont le contenu divergeait ont été réalignés sur les instructions effectivement enregistrées dans la base. Deux scripts SQL exécutés manuellement hors de l'historique de migrations sont conservés dans `supabase/manual-sql-history/` : ils ne doivent pas être déplacés dans `supabase/migrations/` ni rejoués aveuglément. Ils documentent notamment le nettoyage des empreintes PIN d'employés supprimés et la lecture Analytics des ventes employés depuis le snapshot cloud. Avant toute remise à zéro ou reconstruction, comparer `supabase_migrations.schema_migrations` et le schéma courant.

## Helpers RLS privés

- Les helpers de fidélité `atlas_loyalty_can_manage_brand` et `atlas_loyalty_is_restaurant_member` sont dans le schéma `private`, hors des RPC publiques exposées. La gestion des paramètres d'un programme fidélité est réservée aux membres actifs `owner` ou `manager`; la gestion des données de marque reste réservée aux propriétaires.
- Les implémentations privilégiées de verrouillage de table sont dans `private`. Les RPC publiques `claim_restaurant_table_view_lock` et `release_restaurant_table_view_lock` sont de simples wrappers `SECURITY INVOKER` conservant les noms appelés par Admin.
- Les tables de verrous ne sont pas directement accessibles aux rôles `anon` et `authenticated`; les opérations passent par les fonctions qui vérifient l'utilisateur actif, le restaurant, le rôle `owner` ou `manager` et le détenteur du verrou.
