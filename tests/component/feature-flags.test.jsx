import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

// MAIR-1463: the root layout reads FEATURE_FLAGS on the server and hands the flags to the client components; a page
// of a disabled feature answers Next's 404.
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/app/globals.css', () => ({}));
vi.mock('@/app/municipal-theme.css', () => ({}));
vi.mock('next/font/google', () => ({ Geist: options => ({ variable: options.variable }) }));
// Next's 404, thrown with the digest Next reads: the App Router itself does not run under jsdom.
const navigation = vi.hoisted(() => ({ notFound: () => { throw Object.assign(new Error('NEXT_HTTP_ERROR_FALLBACK;404'), { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' }); } }));
vi.mock('next/navigation', () => navigation);

import RootLayout from '@/app/layout';
import { Feature } from '@/components/Feature';
import { parseFeatureFlags } from '@/lib/feature-flags';
import { requireFeature } from '@/lib/require-feature';

afterEach(() => vi.unstubAllEnvs());

const page = <Feature name="magic-link"><button type="button">Recevoir un lien de connexion</button></Feature>;

describe('MAIR-1463 root layout', () => {
  it('without FEATURE_FLAGS, hides every feature', async () => {
    vi.stubEnv('FEATURE_FLAGS', '');
    expect(renderToStaticMarkup(await RootLayout({ children: page }))).not.toContain('Recevoir un lien de connexion');
  });

  it('with FEATURE_FLAGS listing it, or `*`, shows the feature', async () => {
    vi.stubEnv('FEATURE_FLAGS', 'magic-link');
    expect(renderToStaticMarkup(await RootLayout({ children: page }))).toContain('Recevoir un lien de connexion');
    vi.stubEnv('FEATURE_FLAGS', 'passkey-sign-in');
    expect(renderToStaticMarkup(await RootLayout({ children: page }))).not.toContain('Recevoir un lien de connexion');
    vi.stubEnv('FEATURE_FLAGS', '*');
    expect(renderToStaticMarkup(await RootLayout({ children: page }))).toContain('Recevoir un lien de connexion');
  });
});

describe('MAIR-1463 requireFeature', () => {
  it('answers the 404 of a page whose feature is disabled, and lets an enabled one render', () => {
    expect(() => requireFeature('magic-link', parseFeatureFlags(''))).toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(() => requireFeature('magic-link', parseFeatureFlags('passkey-sign-in'))).toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(() => requireFeature('magic-link', parseFeatureFlags('magic-link'))).not.toThrow();
  });

  it('reads FEATURE_FLAGS of the server when no flags are given', () => {
    vi.stubEnv('FEATURE_FLAGS', '');
    expect(() => requireFeature('magic-link')).toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    vi.stubEnv('FEATURE_FLAGS', '*');
    expect(() => requireFeature('magic-link')).not.toThrow();
  });
});
