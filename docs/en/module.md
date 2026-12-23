# Login_Web_Service — Module overview

[Technical documentation](technical.md) · [Français](../fr/module.md) · [README](../../README.md)

Provide the Mairie360 sign-in entry point and mandatory first-sign-in password change. The service calls the authentication API directly, without a BFF, and turns its responses into session cookies usable by the other interfaces.

## Audience and value

All users accessing Mairie360 modules.

Business domain: Identity and administration.

## Available capabilities

- Sign-in form with server error feedback.
- Sign-in and mandatory-password-change inputs are frozen while a request is pending; duplicate submissions are ignored synchronously and failed replies clear stale success feedback.
- Standalone sign-in, first-password-change, unavailable-configuration screens: no application AppShell, header, sidebar or footer before returning to an authenticated module.
- First-sign-in flow with a temporary token and a new password. Since MAIR-875/MAIR-888 the front refuses, before any call, a new password under 12 characters (`checkNewPassword` of lib-components). Since MAIR-757 Core API applies the CNIL 2022 policy (12 characters, no commonly used password, nothing from the account's e-mail, first name or last name, no character-class rule): its refusal shows the whole policy, and the reset page states it.
- V2 screens (MAIR-826): every page is built from lib-components (`Logo`, `Card`, `Footer`, `EmailField`, `PasswordField`, `NewPasswordField`, `LinkButton`, `BackButton`, alerts), the forgot-password and reset-password pages follow the mock-up (F3, F4), and the unavailable screen is « Connexion indisponible » (F0). The product fronts are always light (MAIR-933). Passkey sign-in lives in this front (MAIR-811, see below). `Login` exposes a `passkeySlot` that replaces the passkey sign-in control in the sign-in form, before authentication; it is not a place for creating a passkey after sign-in (that is the proposal F8 below).
- Second step of a protected account (MAIR-806, mock-up F6): « Code de vérification » (6 digits of the authenticator application) or « Code de secours » (`XXXX-XXXX`), with the mock-up states: incomplete code (no request), wrong code, too many attempts (field and button disabled for the `Retry-After` delay), spent backup code, and a login session that is over (back to the sign-in form with « Votre session de connexion a expiré. »).
- Passkey sign-in (MAIR-811, mock-up F5): under « Se connecter », an « ou » separator then « Se connecter avec une passkey », and the passkey autofill of the e-mail field (`autocomplete="username webauthn"`, conditional mediation) when the browser has it. A passkey is a second factor on its own: no code step follows. Closing the browser window shows nothing; refused passkey (401), disabled account (403), too many attempts (429) have their own message; when the instance has no passkey service (503) the button is replaced by « Connexion par passkey indisponible pour le moment. Utilisez votre mot de passe. », and nothing is shown without WebAuthn or when the mairie does not accept passkeys (403).
- Passkey proposal after a password sign-in (MAIR-811, mock-up F8): when the mairie accepts passkeys, the account has none, the browser can create one and the agent did not decline it on this device, the password sign-in (with or without the code step) shows « Connectez-vous plus vite avec une passkey » (three benefits, « Créer une passkey », « Plus tard », « Ne plus me le proposer sur cet appareil »). « Plus tard » opens the module and proposes it again at the next sign-in; « Ne plus me le proposer » is remembered on this browser only. « Créer une passkey » opens the browser window, then « Passkey enregistrée » proposes the name of the passkey manager (editable, required) and saves it before opening the module. A browser that creates the passkey by itself for the saved password (conditional creation) opens the module directly, the passkey named after its manager. Closing the browser window shows nothing; refusals have their own French message.
- Unusual activity (MAIR-773, mock-up F9): right after a sign-in (password, code step or passkey), before the passkey proposal, the latest unread use of one of the agent's sessions from another device shows « Activité inhabituelle sur votre compte »: « Quelqu’un a essayé d’utiliser votre session depuis un autre appareil. » (certain, error alert) or « Votre session a été utilisée depuis une autre connexion, peut-être vous après un changement de réseau. » (possible, warning alert), then the date, the device and the beginning of the address (`92.184.xxx.xxx`). « J’ai compris, continuer » / « C’était moi, continuer » mark it read and go on; « Ce n’était pas moi : changer mon mot de passe » marks it read and opens the forgotten-password page with the e-mail prefilled. When the alert cannot be read, the sign-in goes on without the screen.
- Passkey creation during the mandatory enrolment (mock-up F7, passkey branch): « Créer une passkey » asks for the name of the passkey (1 to 100 characters), then the browser creates it (`navigator.credentials.create`) and the session opens, with no backup codes, on « Compte sécurisé ». Closing the browser window returns to the name with no error; a refused answer (400), too many attempts (429) and an unreachable service have their own message; an enrolment session that is over (expired, or the account got a factor meanwhile) goes back to the password. A browser without WebAuthn is not offered the passkey: the application stays, or, when the mairie only allows passkeys, « Votre navigateur ne permet pas de créer une passkey. » is shown.
- Access cookie creation followed by a return to the requested page when its URL belongs to a configured Mairie360 front; otherwise, redirection to the configured Dashboard module.
- Mock-up texts (MAIR-1261, on lib-components 2.9.0): the page checks the fields itself (`noValidate`) and shows the mock-up's messages under each field (« Renseignez votre email professionnel. », « Saisissez une adresse e-mail valide, par exemple prenom.nom@mairie.fr. », « Renseignez votre mot de passe. », « Confirmez le mot de passe. », « Les deux mots de passe ne correspondent pas. »), then moves the focus to the first refused field. Alerts carry a title and a description: « Identifiants incorrects. » / « Vérifiez votre email et votre mot de passe. », « Mot de passe refusé. » with the password policy, « Lien envoyé. », « Lien invalide ou expiré. » / « Demandez un nouveau lien pour continuer. », « Mot de passe modifié. » / « Vous pouvez vous connecter. », and the passkey refusals (unknown passkey, disabled account, « Trop de tentatives. » / « Patientez quelques minutes avant de réessayer. »). The mandatory enrolment choice lists the passkey first and selected (« Recommandé ») when the browser can create one, and shows « Encore une étape. ».
- A new password used recently (first-connection change or reset, MAIR-1417) shows « Ce mot de passe a déjà été utilisé, choisissez-en un nouveau. »; the agent stays on the screen with the input and the link or the first-connection session stays valid, so another password can be tried at once.
- E-mail address change (MAIR-1512): the link received at the new address opens « Confirmer l’adresse e-mail ». The change is made on « Confirmer l’adresse », never when the page opens. The page then says that the new address is the sign-in address and leads to the sign-in, whether or not the agent has a session. An incomplete, expired or used link, an address taken by another account, too many attempts and an unavailable service each have their own message; the button stays when the link may still work.

## Typical workflow

1. Enter credentials and submit the form.
2. If the server requires a password change, complete that flow and sign in again.
3. If the account is protected by a second factor, type the code of the authenticator application or a backup code.
4. Access the configured module after the session cookie is created.

## Role within Mairie360

Associated repositories: [Auth_API](https://github.com/mairie360/Auth_API).

This repository contains the browser interface and its Next.js adapters. The authentication API signs the agents in and signs the session tokens; the business data of the other modules is served by their own BFF and API.

## Data and current state

The authentication API owns the sign-in state (passwords, second factors, passkeys, sessions, one-time tokens) in PostgreSQL and Redis. This front stores nothing but cookies.

## Scope and limitations

Monitoring, backups, application logs and system policy described in administration requirements are not guaranteed by this contract. SQL access requires a compatible schema, including `group_members`; this name differs from `group_users` used in other contracts.

The portal does not manage users or permissions. Its proxy relays only the probes of the authentication API: the sign-in routes go through dedicated handlers that keep the tokens in HttpOnly cookies, and neither the current user nor any administration route is reachable through this portal.

## Developing or operating this module

The [technical guide](technical.md) covers architecture, configuration, routes, session handling, persistence, tests and CI/CD. It describes sources of truth and contract synchronization with associated repositories.


## Shared visual direction — MAIR-547

Approved light option 1: shared tokens and font, accessible navigation, and preserved business layouts. See the [visual QA](../qa/design-qa.md) for evidence, checks, and RGAA limitations.
