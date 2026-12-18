# JibLi-vraison backend

This development branch contains the first connected version of the order-management backend and draft interfaces. It is not merged into `main` and the customer website has not been changed in production.

## Project
- Supabase project ref: `oubilgmfviouzyaivbvg`
- Customer interface draft: `/app/`
- Admin interface draft: `/admin/`
- Courier interface draft: `/livreur/`
- Edge Function: `jibli-api`

The browser uses only the Supabase publishable key. Never place a secret key or service-role key in HTML, JavaScript, GitHub files, or a QR code.

## Database migrations already applied to Supabase
- `20261215012349_initial_jibli_order_management_schema`
- `20261215012400_lock_down_auth_profile_trigger_function`
- `20261215012718_add_order_handover_and_notes`

Tables: `profiles`, `orders`, `order_events`. RLS is enabled on all three. Direct browser writes to orders and order events are not granted. The security advisor returned no findings at the last check.

## Edge Function
`jibli-api` is deployed and ACTIVE. Current actions include:
- public order creation with required sender/receiver and parcel declarations
- customer tracking using a private tracking token
- admin order list, status changes, courier assignment, courier account creation and activation
- courier assigned-order list and start-delivery action
- one-time QR completion that checks the assigned courier and order state

The function stores hashes of tracking and QR tokens. The raw QR token is returned only once during order creation. The QR payload is intended to contain the order UUID and QR token.

## First administrator account
New Auth users receive the `courier` role by default. To set up the first administrator:
1. Create the owner's email/password account in Supabase Authentication.
2. Find that user's UUID in Authentication > Users.
3. Promote only that UUID in SQL Editor:
   `update public.profiles set role = 'admin' where id = 'AUTH_USER_UUID';`

Do not send passwords or secret keys in chat. Courier accounts can then be created from the admin interface using temporary passwords.

## Important before launch
The static interfaces and API are under development and have not completed end-to-end browser testing. The customer app on `main` still uses the existing flow. Do not merge this branch or treat it as production-ready until authentication, order creation, tracking, assignment, QR reuse prevention, route pricing validation, spam protection and mobile camera scanning have been tested.
