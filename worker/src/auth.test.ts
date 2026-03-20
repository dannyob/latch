import { describe, it, expect } from 'vitest';
import { buildGoogleAuthUrl, buildGithubAuthUrl, extractIdentity } from './auth';

describe('buildGoogleAuthUrl', () => {
  it('builds a valid Google OAuth URL with PKCE', () => {
    const url = buildGoogleAuthUrl('test-client-id', 'https://latch.example/auth/callback', 'state123', 'challenge456');
    expect(url).toContain('accounts.google.com');
    expect(url).toContain('client_id=test-client-id');
    expect(url).toContain('code_challenge=challenge456');
    expect(url).toContain('state=state123');
  });
});

describe('buildGithubAuthUrl', () => {
  it('builds a valid GitHub OAuth URL', () => {
    const url = buildGithubAuthUrl('test-client-id', 'https://latch.example/auth/callback', 'state123');
    expect(url).toContain('github.com/login/oauth/authorize');
    expect(url).toContain('client_id=test-client-id');
    expect(url).toContain('state=state123');
  });
});

describe('extractIdentity', () => {
  it('extracts email from Google token', () => {
    const id = extractIdentity('google', { email: 'danny@spesh.com', email_verified: true });
    expect(id).toBe('danny@spesh.com');
  });

  it('extracts github:username from GitHub user', () => {
    const id = extractIdentity('github', { login: 'dannyob' });
    expect(id).toBe('github:dannyob');
  });
});
