import { afterEach, describe, expect, it, vi } from 'vitest';

const getSession = vi.fn();
vi.mock('./supabase', () => ({ supabase: { auth: { getSession: () => getSession() } } }));

import { askFinancialCoach } from './ai';

function okSession(token = 'tok-sessao') {
  getSession.mockResolvedValue({ data: { session: { access_token: token } } });
}

function respond(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  getSession.mockReset();
});

describe('askFinancialCoach', () => {
  it('pede ao backend com o token da sessao e devolve o texto', async () => {
    okSession();
    const fetchMock = respond(200, { text: 'Corte o delivery.' });
    vi.stubGlobal('fetch', fetchMock);

    const out = await askFinancialCoach('posso gastar?');

    expect(out).toBe('Corte o delivery.');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/.netlify/functions/ai-coach');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok-sessao');
    expect(JSON.parse(init.body as string)).toEqual({ prompt: 'posso gastar?' });
  });

  it('nao chama o backend sem sessao', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const fetchMock = respond(200, { text: 'nao deveria' });
    vi.stubGlobal('fetch', fetchMock);

    const out = await askFinancialCoach('oi');

    expect(out).toContain('Entre na sua conta');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'Sua sessão expirou'],
    [403, 'não está liberado'],
    [429, 'Muitas perguntas'],
    [503, 'limite de hoje'],
  ])('mapeia o status %i para mensagem amigavel', async (status, trecho) => {
    okSession();
    vi.stubGlobal('fetch', respond(status, { error: 'detalhe interno' }));
    expect(await askFinancialCoach('x')).toContain(trecho);
  });

  it('erro de rede devolve o texto de contingencia, sem lancar excecao', async () => {
    okSession();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await askFinancialCoach('x');
    expect(out).toContain('falha de conexão');
    errSpy.mockRestore();
  });
});
