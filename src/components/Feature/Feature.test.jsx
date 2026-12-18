import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parseFeatureFlags } from '../../lib/feature-flags';
import { FeatureFlagsProvider } from '../FeatureFlagsProvider';
import { Feature } from './Feature';

function Options({ flags }) {
  return (
    <FeatureFlagsProvider flags={flags}>
      <ul aria-label="Autres moyens de connexion">
        <li><button type="button">Mot de passe oublié</button></li>
        <Feature name="magic-link"><li><button type="button">Recevoir un lien de connexion</button></li></Feature>
      </ul>
      <Feature name="magic-link" fallback={<p>Connectez-vous avec votre mot de passe.</p>}><p>Lien envoyé par e-mail</p></Feature>
    </FeatureFlagsProvider>
  );
}

describe('Feature (MAIR-1463)', () => {
  it('renders the button and the block of an enabled feature', () => {
    render(<Options flags={parseFeatureFlags('magic-link')} />);
    expect(screen.getByRole('button', { name: 'Recevoir un lien de connexion' })).toBeTruthy();
    expect(screen.getByText('Lien envoyé par e-mail')).toBeTruthy();
    expect(screen.queryByText('Connectez-vous avec votre mot de passe.')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('leaves nothing of a disabled feature in the page: no hidden element, no empty list item', () => {
    const { container } = render(<Options flags={parseFeatureFlags('passkey-sign-in')} />);
    expect(screen.queryByRole('button', { name: 'Recevoir un lien de connexion' })).toBeNull();
    expect(container.textContent).not.toContain('lien');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Connectez-vous avec votre mot de passe.')).toBeTruthy();
  });

  it('hides everything without configuration, and shows everything with `*`', () => {
    const { rerender } = render(<Options flags={parseFeatureFlags(undefined)} />);
    expect(screen.queryByRole('button', { name: 'Recevoir un lien de connexion' })).toBeNull();
    rerender(<Options flags={parseFeatureFlags('*')} />);
    expect(screen.getByRole('button', { name: 'Recevoir un lien de connexion' })).toBeTruthy();
  });
});
