import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import handler from '../functions/ai-coach';

// Testa a ligacao da funcao (variaveis de ambiente e respostas de configuracao), sem rede.
const FAKE_KEY = 'FAKE-KEY-0000000000000000000000000000000000';
const ENV_NAMES = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'GEMINI_API_KEY', 'AI_ALLOWED_USER_IDS'] as const;

function post(headers: Record<string, string> = {}) {
  return new Request('https://app.test/.netlify/functions/ai-coach', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ prompt: 'oi' }),
  });
}

beforeEach(() => {
  for (const name of ENV_NAMES) delete process.env[name];
});

afterEach(() => {
  for (const name of ENV_NAMES) delete process.env[name];
});

describe('configuracao da funcao', () => {
  it('sem variaveis de servidor responde 503 sem vazar nomes ou valores', async () => {
    process.env.GEMINI_API_KEY = FAKE_KEY;
    const res = await handler(post());
    expect(res.status).toBe(503);
    const body = await res.text();
    expect(body).not.toContain(FAKE_KEY);
    expect(body).not.toContain('GEMINI_API_KEY');
  });

  it('com configuracao completa, requisicao sem token responde 401 sem chamar a rede', async () => {
    process.env.SUPABASE_URL = 'https://projeto-ficticio.invalid';
    process.env.SUPABASE_ANON_KEY = 'anon-ficticia';
    process.env.GEMINI_API_KEY = FAKE_KEY;
    const res = await handler(post());
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(FAKE_KEY);
  });
});
