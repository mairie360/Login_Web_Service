import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushAnnouncements } from '@tests/component/announcements';
import ConfirmEmail from './ConfirmEmail';

const token = '00000000-0000-4000-8000-000000000003';
const confirmButton = () => screen.queryByRole('button', { name: 'Confirmer l’adresse' });
const signInLink = () => screen.queryByRole('link', { name: 'Se connecter' });
let fetchMock;
beforeEach(() => {
  fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  window.history.replaceState(null, '', '/confirm-email?token=' + token);
});

describe('MAIR-1512 ConfirmEmail', () => {
  it('spends nothing on load: the token leaves the address bar and waits for a click', async () => {
    render(<StrictMode><ConfirmEmail token={token} /></StrictMode>);
    await flushAnnouncements();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe('/confirm-email');
    expect(document.body.innerHTML).not.toContain(token);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Confirmer l’adresse e-mail');
    expect(confirmButton()).not.toBeNull();
  });

  it('confirms once from the keyboard, announces the new sign-in address and leads to the sign-in', async () => {
    let resolve; fetchMock.mockReturnValue(new Promise(done => { resolve = done; }));
    const user = userEvent.setup();
    render(<ConfirmEmail token={token} />);
    await user.tab();
    expect(document.activeElement).toBe(confirmButton());
    await user.keyboard('{Enter}');
    const pending = screen.getByRole('button', { name: 'Confirmation…' });
    expect(pending.disabled).toBe(true);
    fireEvent.click(pending);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/auth/confirm-email');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', referrerPolicy: 'no-referrer' });
    expect(JSON.parse(init.body)).toEqual({ token });
    await act(async () => resolve(Response.json({ success: true })));
    await flushAnnouncements();
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Adresse e-mail confirmée.Votre nouvelle adresse est désormais votre adresse de connexion. Si vous êtes déjà connecté, votre session reste ouverte.');
    expect(document.activeElement).toBe(status);
    expect(signInLink().getAttribute('href')).toBe('/');
    expect(confirmButton()).toBeNull();
  });

  it('sends one request for two clicks in the same frame', () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<ConfirmEmail token={token} />);
    const button = confirmButton();
    act(() => { button.click(); button.click(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([[undefined], ['not-a-token']])('asks to open the link again when the token is %s, without a request', (value) => {
    render(<ConfirmEmail token={value} />);
    expect(screen.getByRole('alert').textContent).toBe('Lien incomplet.Ouvrez à nouveau le lien reçu par e-mail. S’il ne fonctionne pas, refaites la demande depuis Paramètres.');
    expect(confirmButton()).toBeNull();
    expect(signInLink()).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'Lien expiré ou déjà utilisé.'],
    [409, 'Adresse e-mail déjà utilisée.'],
  ])('a %s is final: the message has the focus and the button is gone', async (status, title) => {
    fetchMock.mockResolvedValue(Response.json({ message: 'ignored' }, { status }));
    render(<ConfirmEmail token={token} />);
    fireEvent.click(confirmButton());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(title);
    expect(alert.textContent).toContain('depuis Paramètres');
    expect(document.activeElement).toBe(alert);
    expect(confirmButton()).toBeNull();
    expect(signInLink()).not.toBeNull();
  });

  it('gives the delay of a 429 and lets the agent confirm again with the same link', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'Trop de tentatives.', retryAfter: 840 }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    render(<ConfirmEmail token={token} />);
    fireEvent.click(confirmButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Trop de tentatives.Votre lien n’a pas été utilisé. Réessayez dans 14 minutes.');
    fireEvent.click(confirmButton());
    await screen.findByRole('status');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).token)).toEqual([token, token]);
  });

  it.each([
    ['a network failure', () => Promise.reject(new Error('sensitive network detail'))],
    ['a 500', () => Promise.resolve(Response.json({ message: 'ignored' }, { status: 500 }))],
    ['an HTML error page', () => Promise.resolve(new Response('<html>', { status: 502 }))],
    ['a success without its body', () => Promise.resolve(Response.json({}))],
  ])('keeps the button after %s', async (_, reply) => {
    fetchMock.mockImplementation(reply);
    render(<ConfirmEmail token={token} />);
    fireEvent.click(confirmButton());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('La confirmation n’a pas abouti.Le service ne répond pas correctement. Réessayez dans un instant.');
    expect(document.activeElement).toBe(alert);
    expect(confirmButton().disabled).toBe(false);
  });

  it('starts again with a new link, and has no serious accessibility violation', async () => {
    fetchMock.mockResolvedValue(Response.json({}, { status: 401 }));
    const view = render(<ConfirmEmail token={token} />);
    fireEvent.click(confirmButton());
    await screen.findByRole('alert');
    const violations = async () => (await axe(document.body)).violations.filter(({ impact }) => ['serious', 'critical'].includes(impact));
    expect(await violations()).toEqual([]);
    view.rerender(<ConfirmEmail token="00000000-0000-4000-8000-000000000004" />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(confirmButton()).not.toBeNull();
    expect(await violations()).toEqual([]);
  });
});
