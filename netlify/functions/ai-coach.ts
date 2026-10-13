import { createClient } from '@supabase/supabase-js';
import {
  handleAiCoach,
  MemoryLimiter,
  parseAllowlist,
  type AiCoachConfig,
  type AiCoachDeps,
} from '../lib/ai-coach-core';

// Funcao servidor do Coach Financeiro. A chave do Gemini existe somente aqui (variavel de ambiente
// do Netlify, sem prefixo VITE_). Ver .env.example e docs/SEGURANCA-IA.md.

const MODEL = 'gemini-2.5-flash';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

function intEnv(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function readConfig(): AiCoachConfig {
  return {
    maxPromptChars: intEnv('AI_MAX_PROMPT_CHARS', 500),
    perMinute: intEnv('AI_PER_MINUTE', 5),
    perDay: intEnv('AI_PER_DAY', 50),
    globalPerDay: intEnv('AI_GLOBAL_PER_DAY', 500),
  };
}

async function geminiGenerate(apiKey: string, prompt: string, system: string): Promise<string> {
  const res = await fetch(GEMINI_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 200, temperature: 0.7 },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    // Somente o codigo de status: o corpo da resposta pode ecoar detalhes da requisicao.
    throw new Error(`gemini_status_${res.status}`);
  }
  const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
  if (!text) throw new Error('gemini_empty');
  return text;
}

function log(event: string, data?: Record<string, string | number>): void {
  // Apenas eventos e metadados. Nunca prompt, token, identificador de usuario ou chave.
  console.log(JSON.stringify({ fn: 'ai-coach', event, ...data }));
}

// O limitador e o cliente ficam no escopo do modulo: sao reaproveitados enquanto a instancia estiver quente.
// Criar um novo limitador por requisicao zeraria os contadores.
let shared: { config: AiCoachConfig; limiter: MemoryLimiter } | null = null;

export default async (req: Request): Promise<Response> => {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!supabaseUrl || !supabaseAnonKey || !apiKey) {
    log('config_missing');
    return new Response(JSON.stringify({ error: 'Serviço de IA não configurado.' }), {
      status: 503,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }

  if (!shared) {
    const config = readConfig();
    shared = { config, limiter: new MemoryLimiter(config) };
  }
  const { config, limiter } = shared;
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const allowlist = parseAllowlist(process.env.AI_ALLOWED_USER_IDS);

  const deps: AiCoachDeps = {
    config,
    now: () => Date.now(),
    log,
    limiter,
    // Lista vazia = ninguem autorizado (falha fechada).
    isAuthorized: (userId) => allowlist.has(userId),
    verifyToken: async (token) => {
      const { data, error } = await supabase.auth.getUser(token);
      if (error || !data.user) return null;
      return { id: data.user.id };
    },
    generate: (prompt, system) => geminiGenerate(apiKey, prompt, system),
  };

  return handleAiCoach(req, deps);
};
