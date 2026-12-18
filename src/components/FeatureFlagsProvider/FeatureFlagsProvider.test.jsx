import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parseFeatureFlags } from '../../lib/feature-flags';
import { FeatureFlagsProvider, useFeature, useFeatureFlags } from './FeatureFlagsProvider';

function Probe({ name }) {
  return <p>{name}: {useFeature(name) ? 'on' : 'off'} ({useFeatureFlags().all ? 'all' : 'listed'})</p>;
}

describe('FeatureFlagsProvider (MAIR-1463)', () => {
  it('disables every feature outside a provider, like an instance without FEATURE_FLAGS', () => {
    render(<Probe name="passkey-sign-in" />);
    expect(screen.getByText('passkey-sign-in: off (listed)')).toBeTruthy();
  });

  it('enables the listed features only', () => {
    render(
      <FeatureFlagsProvider flags={parseFeatureFlags('passkey-sign-in')}>
        <Probe name="passkey-sign-in" />
        <Probe name="magic-link" />
      </FeatureFlagsProvider>,
    );
    expect(screen.getByText('passkey-sign-in: on (listed)')).toBeTruthy();
    expect(screen.getByText('magic-link: off (listed)')).toBeTruthy();
  });

  it('enables every valid feature with `*`', () => {
    render(<FeatureFlagsProvider flags={parseFeatureFlags('*')}><Probe name="magic-link" /></FeatureFlagsProvider>);
    expect(screen.getByText('magic-link: on (all)')).toBeTruthy();
  });
});
