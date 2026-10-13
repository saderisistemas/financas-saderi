import { supabase } from './supabase';

// O navegador nunca tem a chave do Gemini. A pergunta vai para a Netlify Function,
// que valida a sessao do usuario, aplica limites e chama o modelo no servidor.
const COACH_ENDPOINT = '/.netlify/functions/ai-coach';
const FALLBACK = 'Tive uma falha de conexão agora, mas respire fundo e não gaste esse dinheiro por enquanto.';

export async function askFinancialCoach(prompt: string): Promise<string> {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
        return 'Entre na sua conta para usar o Coach Financeiro.';
    }

    try {
        const res = await fetch(COACH_ENDPOINT, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ prompt }),
            signal: AbortSignal.timeout(15_000),
        });
        const body = (await res.json().catch(() => null)) as { text?: unknown; error?: unknown } | null;

        if (res.ok && typeof body?.text === 'string') {
            return body.text;
        }
        if (res.status === 401) return 'Sua sessão expirou. Entre novamente.';
        if (res.status === 403) return 'Seu acesso ao Coach Financeiro não está liberado.';
        if (res.status === 429) return 'Muitas perguntas em pouco tempo. Aguarde um pouco.';
        if (res.status === 503) return 'O Coach atingiu o limite de hoje. Tente amanhã.';
        if (typeof body?.error === 'string') return body.error;
        return FALLBACK;
    } catch (error) {
        console.error('Coach Financeiro indisponível:', error instanceof Error ? error.name : 'erro');
        return FALLBACK;
    }
}
