import { test, expect, modes, destination, credentials, updatedPassword, deferred, responses, enterCredentials, inspect } from './fixtures.mjs';

const confirmTitle = 'Confirmer l’adresse e-mail | Mairie360';

for (const mode of modes) {
  test.describe(mode.name, () => {
    test.use({ mode });

    test('sign-in labels, keyboard, required validation, pending and refused response', async ({ page, frontend }, info) => {
      const gate = deferred();
      const calls = await responses(page, frontend.origin, '/api/auth/login', [{ gate, status: 401, json: { message: 'Identifiants refusés.' } }]);
      try {
        await page.goto(frontend.origin);
        await expect(page).toHaveURL(`${frontend.origin}/`);
        await inspect(page, mode, info, 'sign-in');
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: 'Aller au contenu' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByLabel('Email professionnel')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByLabel('Mot de passe', { exact: true })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Afficher le mot de passe' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: 'Mot de passe oublié ?' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Se connecter', exact: true })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByLabel('Email professionnel')).toBeFocused();
        await expect(page.getByLabel('Email professionnel')).toHaveAttribute('aria-invalid', 'true');
        await expect(page.getByRole('main').getByRole('alert').first()).toHaveText('Renseignez votre email professionnel.');
        expect(calls).toEqual([]);
        await enterCredentials(page);
        await page.getByRole('button', { name: 'Se connecter', exact: true }).press('Enter');
        await expect(page.getByRole('button', { name: 'Connexion…' })).toBeDisabled();
        await inspect(page, mode, info, 'sign-in-pending');
        gate.release();
        await expect(page.getByRole('main').getByRole('alert')).toHaveText('Identifiants refusés.');
        await inspect(page, mode, info, 'sign-in-refused');
        expect(calls).toEqual([credentials]);
        await expect(page.getByRole('button', { name: 'Se connecter', exact: true })).toBeEnabled();
      } finally { gate.release(); }
    });

    test('mandatory password change, mismatch, pending, refused and expired restart', async ({ page, frontend }, info) => {
      await responses(page, frontend.origin, '/api/auth/login', [{ json: { requiresPasswordChange: true } }]);
      const gate = deferred();
      const changes = await responses(page, frontend.origin, '/api/auth/force_change_password', [
        { gate, status: 400, json: { message: 'Le nouveau mot de passe est refusé.' } },
        { status: 401, json: { message: 'Veuillez recommencer la connexion.', restartLogin: true } },
      ]);
      try {
        await page.goto(frontend.origin);
        await enterCredentials(page);
        await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Nouveau mot de passe' })).toBeVisible();
        await inspect(page, mode, info, 'mandatory-password');
        await expect(page.getByLabel('Nouveau mot de passe', { exact: true })).toHaveAttribute('autocomplete', 'new-password');
        await expect(page.getByLabel('Confirmer le mot de passe')).toHaveAttribute('autocomplete', 'new-password');
        await page.getByLabel('Nouveau mot de passe', { exact: true }).focus();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Afficher le mot de passe' }).first()).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByLabel('Confirmer le mot de passe')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Afficher le mot de passe' }).last()).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Modifier le mot de passe' })).toBeFocused();
        await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(updatedPassword);
        await page.getByLabel('Confirmer le mot de passe').fill('mismatching-test-password');
        await page.getByRole('button', { name: 'Modifier le mot de passe' }).press('Enter');
        await expect(page.getByRole('main').getByRole('alert')).toHaveText('Les deux mots de passe ne correspondent pas.');
        expect(changes).toEqual([]);
        await inspect(page, mode, info, 'password-mismatch');
        await page.getByLabel('Confirmer le mot de passe').fill(updatedPassword);
        await page.getByRole('button', { name: 'Modifier le mot de passe' }).click();
        await expect(page.getByRole('button', { name: 'Modification…' })).toBeDisabled();
        await inspect(page, mode, info, 'password-pending');
        gate.release();
        await expect(page.getByRole('main').getByRole('alert')).toHaveText('Le nouveau mot de passe est refusé.');
        await inspect(page, mode, info, 'password-refused');
        await page.getByRole('button', { name: 'Modifier le mot de passe' }).press('Enter');
        await expect(page.getByRole('heading', { name: 'Connexion', exact: true })).toBeVisible();
        await expect(page.getByRole('main').getByRole('alert')).toHaveText('Veuillez recommencer la connexion.');
        await inspect(page, mode, info, 'expired-password-restart');
        expect(changes).toEqual([{ newPassword: updatedPassword }, { newPassword: updatedPassword }]);
      } finally { gate.release(); }
    });

    test('first connection success feedback then Dashboard navigation', async ({ page, frontend }, info) => {
      const signInGate = deferred();
      const loginCalls = await responses(page, frontend.origin, '/api/auth/login', [
        { json: { requiresPasswordChange: true } }, { gate: signInGate, json: { success: true } },
      ]);
      const changes = await responses(page, frontend.origin, '/api/auth/force_change_password', [{ json: { success: true } }]);
      // MAIR-773: the session opened, the Login asks for a pending security alert (none here).
      await page.route(`${frontend.origin}/api/security-alert`, (route) => route.fulfill({ json: { alert: null } }));
      await page.route(destination, async (route) => {
        await route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="fr"><title>Destination isolée</title><main><h1>Destination de test</h1></main></html>' });
      });
      // The session is handed to the front through Login's own /api/auth/handoff (a one-time code from the
      // authentication API, absent here): answer it like the route does, with a redirect to the destination it carries.
      const handoffs = [];
      await page.route(`${frontend.origin}/api/auth/handoff?*`, async (route) => {
        const redirect = new URL(route.request().url()).searchParams.get('redirect');
        handoffs.push(redirect);
        await route.fulfill({ status: 302, headers: { Location: redirect, 'Cache-Control': 'no-store' } });
      });
      try {
        await page.goto(frontend.origin);
        await enterCredentials(page);
        await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Nouveau mot de passe' })).toBeVisible();
        await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(updatedPassword);
        await page.getByLabel('Confirmer le mot de passe').fill(updatedPassword);
        await page.getByRole('button', { name: 'Modifier le mot de passe' }).click();
        await expect(page.getByRole('status')).toHaveText('Mot de passe modifié. Connexion en cours…');
        await inspect(page, mode, info, 'password-success-reconnecting');
        signInGate.release();
        await expect(page).toHaveURL(destination);
        await expect(page.getByRole('heading', { name: 'Destination de test' })).toBeVisible();
        info.annotations.push({ type: 'remaining', description: 'Immediate location.assign navigation prevents a stable full-page axe scan of the transient Connexion réussie status; announcement is not certified.' });
        expect(loginCalls).toEqual([credentials, { email: credentials.email, password: updatedPassword }]);
        expect(changes).toEqual([{ newPassword: updatedPassword }]);
        expect(handoffs).toEqual([destination]);
      } finally { signInGate.release(); }
    });

    test('connection unavailable transport feedback', async ({ page, frontend }, info) => {
      await responses(page, frontend.origin, '/api/auth/login', [{ abort: true }]);
      await page.goto(frontend.origin);
      await enterCredentials(page);
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(page.getByRole('main').getByRole('alert')).toHaveText('Impossible de joindre le service de connexion.');
      await inspect(page, mode, info, 'transport-unavailable');
    });

    test('MAIR-1512 e-mail confirmation: nothing sent on load, keyboard confirmation, failure with a retry, then success', async ({ page, frontend }, info) => {
      const token = '00000000-0000-4000-8000-000000000003';
      const gate = deferred();
      const calls = await responses(page, frontend.origin, '/api/auth/confirm-email', [{ gate, status: 503 }, {}]);
      try {
        await page.goto(`${frontend.origin}/confirm-email?token=${token}`);
        await expect(page).toHaveURL(`${frontend.origin}/confirm-email`);
        await inspect(page, mode, info, 'confirm-email', confirmTitle);
        expect(calls).toEqual([]);
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: 'Aller au contenu' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Confirmer l’adresse' })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('button', { name: 'Confirmation…' })).toBeDisabled();
        await inspect(page, mode, info, 'confirm-email-pending', confirmTitle);
        gate.release();
        const alert = page.getByRole('main').getByRole('alert');
        await expect(alert).toContainText('La confirmation n’a pas abouti.');
        await expect(alert).toBeFocused();
        await inspect(page, mode, info, 'confirm-email-failed', confirmTitle);
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Confirmer l’adresse' })).toBeFocused();
        await page.keyboard.press('Enter');
        const status = page.getByRole('main').getByRole('status');
        await expect(status).toContainText('Adresse e-mail confirmée.');
        await expect(status).toBeFocused();
        await inspect(page, mode, info, 'confirm-email-confirmed', confirmTitle);
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: 'Se connecter' })).toBeFocused();
        expect(calls).toEqual([{ token }, { token }]);
      } finally { gate.release(); }
    });

    test('MAIR-1512 e-mail confirmation: a used link leaves the sign-in link only', async ({ page, frontend }, info) => {
      await responses(page, frontend.origin, '/api/auth/confirm-email', [{ status: 401 }]);
      await page.goto(`${frontend.origin}/confirm-email?token=00000000-0000-4000-8000-000000000003`);
      // The token leaves the URL once the page is hydrated: a click before that is lost.
      await expect(page).toHaveURL(`${frontend.origin}/confirm-email`);
      await page.getByRole('button', { name: 'Confirmer l’adresse' }).click();
      const alert = page.getByRole('main').getByRole('alert');
      await expect(alert).toContainText('Lien expiré ou déjà utilisé.');
      await expect(alert).toBeFocused();
      await expect(page.getByRole('button', { name: 'Confirmer l’adresse' })).toHaveCount(0);
      await inspect(page, mode, info, 'confirm-email-used-link', confirmTitle);
    });

    for (const [path, title, heading, state] of [
      ['/forgot-password', 'Mot de passe oublié | Mairie360', 'Mot de passe oublié', 'forgot-password'],
      ['/reset-password?token=isolated-test-token', 'Réinitialiser le mot de passe | Mairie360', 'Réinitialiser le mot de passe', 'reset-password'],
      ['/confirm-email', confirmTitle, 'Confirmer l’adresse e-mail', 'confirm-email-incomplete-link'],
      ['/mentions-legales', 'Mentions légales | Mairie360', 'Mentions légales', 'legal-notice'],
      ['/confidentialite', 'Politique de confidentialité | Mairie360', 'Politique de confidentialité', 'privacy-policy'],
      ['/accessibilite', 'Déclaration d’accessibilité | Mairie360', 'Déclaration d’accessibilité', 'accessibility-statement'],
    ]) {
      test(`${state} page initial state`, async ({ page, frontend }, info) => {
        await page.goto(`${frontend.origin}${path}`);
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
        await inspect(page, mode, info, state, title);
      });
    }

    test.describe('missing frontend destination', () => {
      test.use({ configured: false });
      test('unavailable configuration has meaningful standalone content', async ({ page, frontend }, info) => {
        await page.goto(frontend.origin);
        await expect(page.getByRole('heading', { name: 'Connexion indisponible' })).toBeVisible();
        await expect(page.locator('form')).toHaveCount(0);
        await inspect(page, mode, info, 'configuration-unavailable');
      });
    });
  });
}
