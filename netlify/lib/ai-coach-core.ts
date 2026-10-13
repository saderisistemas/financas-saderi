// Logica pura do Coach Financeiro: autenticacao, autorizacao, limites e chamada ao modelo.
// Nao le variaveis de ambiente e nao conhece a API do Gemini: tudo entra por dependencias,
// o que permite testar com um modelo simulado. Nunca registre o prompt, o token ou a chave nos logs.

export interface AiCoachConfig {
  maxPromptChars: number;
  perMinute: number;
  perDay: number;
  globalPerDay: number;
}

export interface AiCoachDeps {
  verifyToken(token: string): Promise<{ id: string } | null>;
  isAuthorized(userId: string): boolean;
  limiter: MemoryLimiter;
  generate(prompt: string, system: string): Promise<string>;
  log(event: string, data?: Record<string, string | number>): void;
  config: AiCoachConfig;
  now(): number;
}

export const SYSTEM_PROMPT_TEMPLATE = `
    Você é o Coach Financeiro de Resgate da Família Saderi.
    ATENÇÃO: A família está MUITO no vermelho, super endividada e NÃO possui cartão de crédito (usam só Pix/Débito).
    A missão principal de vocês é CORTAR GASTOS DESNECESSÁRIOS para sair das dívidas (Efeito Bola de Neve).
    A regra sagrada deles agora é a Sobrevivência: Se não tem o dinheiro no saldo hoje, não se compra.

    Contexto Financeiro Atual: __CONTEXT__

    Responda SEMPRE de forma extremamente curta (máx 3 frases), pragmática, um firme mas comemorando como louco qualquer pequeno corte de gastos ou economia.
    Seja o "Comandante de Resgate" deles.
  `;

// Contexto de exemplo mantido do comportamento anterior. Substituir por leituras
// do banco feitas com o token do proprio usuario (RLS aplicada) antes de usar dados reais.
export const PLACEHOLDER_CONTEXT = { budget_left: 'R$ 1.240', goal: 'Viagem Chile (30% concluída)' };

export function buildSystemPrompt(context: unknown): string {
  return SYSTEM_PROMPT_TEMPLATE.replace('__CONTEXT__', JSON.stringify(context ?? {}));
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

export type Verdict = { ok: true } | { ok: false; status: 429 | 503; retryAfter: number; reason: string };

// Limites por instancia (memoria). Em funcoes serverless cada instancia tem o seu contador:
// o limite global e aproximado. Ver docs/SEGURANCA-IA.md (riscos restantes).
export class MemoryLimiter {
  private minute = new Map<string, number[]>();
  private daily = new Map<string, number>();

  constructor(private readonly cfg: AiCoachConfig) {}

  consume(userId: string, now: number): Verdict {
    const times = (this.minute.get(userId) ?? []).filter((t) => now - t < MINUTE_MS);
    if (times.length >= this.cfg.perMinute) {
      return { ok: false, status: 429, retryAfter: 60, reason: 'minute' };
    }
    const day = new Date(now).toISOString().slice(0, 10);
    const untilMidnight = Math.ceil((Date.parse(day) + DAY_MS - now) / 1000);
    const userKey = `${userId}|${day}`;
    const globalKey = `global|${day}`;
    const userCount = this.daily.get(userKey) ?? 0;
    if (userCount >= this.cfg.perDay) {
      return { ok: false, status: 429, retryAfter: untilMidnight, reason: 'day' };
    }
    const globalCount = this.daily.get(globalKey) ?? 0;
    if (globalCount >= this.cfg.globalPerDay) {
      return { ok: false, status: 503, retryAfter: untilMidnight, reason: 'global' };
    }
    times.push(now);
    this.minute.set(userId, times);
    this.daily.set(userKey, userCount + 1);
    this.daily.set(globalKey, globalCount + 1);
    this.prune(now);
    return { ok: true };
  }

  private prune(now: number): void {
    for (const [id, times] of this.minute) {
      const kept = times.filter((t) => now - t < MINUTE_MS);
      if (kept.length) this.minute.set(id, kept);
      else this.minute.delete(id);
    }
    const today = new Date(now).toISOString().slice(0, 10);
    for (const key of this.daily.keys()) {
      if (!key.endsWith(today)) this.daily.delete(key);
    }
  }
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/.exec(header.trim());
  if (!match || match[1].length > 4096) return null;
  return match[1];
}

export async function handleAiCoach(req: Request, deps: AiCoachDeps): Promise<Response> {
  if (req.method !== 'POST') {
    return json(405, { error: 'Método não permitido.' }, { allow: 'POST' });
  }

  const contentType = req.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    return json(415, { error: 'Use Content-Type application/json.' });
  }

  const max = deps.config.maxPromptChars;
  const raw = await req.text();
  if (raw.length > max * 4 + 512) {
    return json(413, { error: `A pergunta excede ${max} caracteres.` });
  }

  let prompt = '';
  try {
    const body = JSON.parse(raw) as { prompt?: unknown };
    prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
  } catch {
    return json(400, { error: 'Corpo da requisição inválido.' });
  }
  if (!prompt) {
    return json(400, { error: 'Informe uma pergunta.' });
  }
  if (prompt.length > max) {
    return json(413, { error: `A pergunta excede ${max} caracteres.` });
  }

  const token = bearerToken(req.headers.get('authorization'));
  if (!token) {
    deps.log('auth_missing');
    return json(401, { error: 'Sessão inválida. Entre novamente.' });
  }

  let user: { id: string } | null = null;
  try {
    user = await deps.verifyToken(token);
  } catch {
    user = null;
  }
  if (!user) {
    deps.log('auth_rejected');
    return json(401, { error: 'Sessão inválida. Entre novamente.' });
  }

  if (!deps.isAuthorized(user.id)) {
    deps.log('forbidden');
    return json(403, { error: 'Seu acesso ao Coach Financeiro não está liberado.' });
  }

  const verdict = deps.limiter.consume(user.id, deps.now());
  if (!verdict.ok) {
    deps.log('rate_limited', { reason: verdict.reason });
    const message =
      verdict.status === 503
        ? 'O Coach atingiu o limite diário de hoje. Tente amanhã.'
        : 'Muitas perguntas em pouco tempo. Aguarde um pouco.';
    return json(verdict.status, { error: message }, { 'retry-after': String(verdict.retryAfter) });
  }

  try {
    const text = await deps.generate(prompt, buildSystemPrompt(PLACEHOLDER_CONTEXT));
    deps.log('ok');
    return json(200, { text });
  } catch {
    deps.log('upstream_error');
    return json(502, { error: 'Serviço de IA indisponível no momento.' });
  }
}

export function parseAllowlist(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}
