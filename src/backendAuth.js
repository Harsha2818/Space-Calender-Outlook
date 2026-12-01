
import api from '@forge/api';
import { createHmac, randomUUID } from 'crypto';

const BACKEND_URL = process.env.BACKEND_URL;

function base64UrlEncode(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function createForgeJwt(accountId, cloudId) {
  const secret = process.env.FORGE_JWT_SECRET;

  if (!secret) {
    throw new Error('FORGE_JWT_SECRET is not configured');
  }

  const now = Math.floor(Date.now() / 1000);

  const header = {
    alg: 'HS256',
    typ: 'JWT'
  };

  const payload = {
    iss: 'space-calendar-forge',
    aud: 'space-calendar-backend',
    sub: accountId,
    accountId,
    cloudId,
    jti: randomUUID(),
    iat: now,
    exp: now + 60
  };

  const encodedHeader = base64UrlEncode(
    JSON.stringify(header)
  );

  const encodedPayload = base64UrlEncode(
    JSON.stringify(payload)
  );

  const unsignedToken = `${encodedHeader}.${encodedPayload}`;

  const signature = createHmac('sha256', secret)
    .update(unsignedToken)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${unsignedToken}.${signature}`;
}

export async function testBackendAuthentication(context) {
  if (!BACKEND_URL) {
    throw new Error('BACKEND_URL is not configured');
  }

  const accountId = context?.accountId;
  const cloudId = context?.cloudId;

  if (!accountId || !cloudId) {
    throw new Error('Jira accountId or cloudId missing from Forge context');
  }

  const token = createForgeJwt(accountId, cloudId);

  const response = await api.fetch(
    `${BACKEND_URL}/api/forge/identity`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`
      }
    }
  );

  const result = await response.json();

  if (!response.ok) {
    throw new Error(
      `Backend authentication failed: ${JSON.stringify(result)}`
    );
  }

  return result;
}
