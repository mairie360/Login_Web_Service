/* Mairie360 mockup frames of the artifact « Login Mairie360 » (MAIR-1389), written in the Login_Web_Service
 * repository: the artifact has no frame mode yet. The comparison engine (mairie360/CICD actions/design-match,
 * plan `inject: true`) loads this file and the reference driver into the artifact's page; the artifact adopts both
 * (with maquette.html) at its next validation, then this file moves there.
 * id = <screen>/<view>/<state>/<theme>. The page routes its screens by the hash (`#connexion-erreur`…): each frame
 * opens its screen with a `js` step. Steps: click {click, text?, nth?} · fill {fill, value} · key · js · wait · until · loaded. */
window.M360_MAQUETTE = {
  schema: 1,
  version: '1796671712-04f8',
  width: 1440,
  height: 900,
  clock: '2026-12-07T10:00:00',
  settle: 300,
  busy: '[aria-busy="true"]',
  hide: ['#proto-panel', '#proto-toggle', '.proto-toggle', '#changes'],
  screens: [
    { key: 'connexion', title: 'Connexion', file: 'index.html', aliases: [''], route: '/', content: 'main' }
  ],
  frames: [
    /* ---- F1 · Connexion ---- */
    { id: 'connexion/formulaire/vide/clair', title: 'Connexion', shell: true, viewport: true, steps: [] },
    { id: 'connexion/formulaire/erreur/clair', title: 'Identifiants refusés', shell: true, viewport: true, steps: [{ js: "location.hash = 'connexion-erreur'" }, { wait: 300 }] },
    { id: 'connexion/formulaire/service-indisponible/clair', title: 'Service de connexion indisponible', shell: true, viewport: true, steps: [{ js: "location.hash = 'connexion-service'" }, { wait: 300 }] },
    /* ---- F2 · Première connexion ---- */
    { id: 'connexion/première-connexion/formulaire/clair', title: 'Nouveau mot de passe', shell: true, viewport: true, steps: [{ js: "location.hash = 'premiere-connexion'" }, { wait: 300 }] },
    /* ---- F3–F4 · Mot de passe oublié ---- */
    { id: 'connexion/mot-de-passe-oublié/formulaire/clair', title: 'Mot de passe oublié', shell: true, viewport: true, steps: [{ js: "location.hash = 'mot-de-passe-oublie'" }, { wait: 300 }] },
    { id: 'connexion/mot-de-passe-oublié/lien-envoyé/clair', title: 'Lien envoyé', shell: true, viewport: true, steps: [{ js: "location.hash = 'lien-envoye'" }, { wait: 300 }] },
    { id: 'connexion/réinitialisation/formulaire/clair', title: 'Réinitialiser le mot de passe', shell: true, viewport: true, steps: [{ js: "location.hash = 'reinitialiser'" }, { wait: 300 }] },
    { id: 'connexion/réinitialisation/lien-expiré/clair', title: 'Lien expiré', shell: true, viewport: true, steps: [{ js: "location.hash = 'lien-expire'" }, { wait: 300 }] },
    /* ---- F5 · Passkey ---- */
    { id: 'connexion/passkey/refusée/clair', title: 'Passkey refusée', shell: true, viewport: true, steps: [{ js: "location.hash = 'passkey-erreur'" }, { wait: 300 }] },
    /* ---- F6 · Double authentification ---- */
    { id: 'connexion/double-authentification/code/clair', title: 'Code de vérification', shell: true, viewport: true, steps: [{ js: "location.hash = 'code-verification'" }, { wait: 300 }] },
    { id: 'connexion/double-authentification/code-de-secours/clair', title: 'Code de secours', shell: true, viewport: true, steps: [{ js: "location.hash = 'code-secours'" }, { wait: 300 }] },
    /* ---- F7 · Sécurisez votre compte ---- */
    { id: 'connexion/sécuriser/choix/clair', title: 'Choix de la méthode', shell: true, viewport: true, steps: [{ js: "location.hash = 'securiser-compte'" }, { wait: 300 }] },
    /* ---- F8 · Alerte de session ---- */
    { id: 'connexion/alerte/activité-inhabituelle/clair', title: 'Activité inhabituelle', shell: true, viewport: true, steps: [{ js: "location.hash = 'alerte-session'" }, { wait: 300 }] },
    /* ---- F10 · Accessibilité ---- */
    { id: 'connexion/accessibilité/déclaration/clair', title: 'Déclaration d’accessibilité', shell: true, viewport: true, steps: [{ js: "location.hash = 'accessibilite'" }, { wait: 300 }] }
  ]
};
