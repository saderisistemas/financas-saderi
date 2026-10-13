# Coach Financeiro: IA no servidor

## Problema corrigido

Até esta mudança, `src/lib/ai.ts` chamava o Gemini direto do navegador usando `VITE_GEMINI_API_KEY`.
O Vite embute variáveis `VITE_*` no bundle público, então a chave ficava acessível a qualquer visitante.

## Arquitetura

```
navegador  --(token de sessão Supabase)-->  /.netlify/functions/ai-coach  --(x-goog-api-key, só no servidor)-->  Gemini
```

- `src/lib/ai.ts`: envia a pergunta e o token da sessão. Não contém chave nem URL do Gemini.
- `netlify/functions/ai-coach.ts`: ligação com Supabase e Gemini. Lê as variáveis de ambiente do servidor.
- `netlify/lib/ai-coach-core.ts`: regras (método, tipo de conteúdo, tamanho, autenticação, autorização, limites, erros). Recebe dependências por parâmetro, por isso é testável sem rede.

Ordem das verificações:
1. Método `POST` (405) e `Content-Type: application/json` (415).
2. Tamanho do corpo antes de ler o JSON (413) e da pergunta (`AI_MAX_PROMPT_CHARS`, 413).
3. Token `Bearer` válido no Supabase (401).
4. Usuário na allowlist `AI_ALLOWED_USER_IDS` (403). Lista vazia nega todos.
5. Limites: por minuto por usuário (429), por dia por usuário (429) e teto global diário (503).
6. Chamada ao modelo com timeout de 10 s. Falha vira 502 genérico.

O contexto financeiro é montado no servidor. O cliente não consegue enviar contexto próprio.
Hoje o contexto é o de exemplo que já existia no componente (`PLACEHOLDER_CONTEXT`). Antes de usar dados reais, cada leitura precisa ser feita com o token do próprio usuário, para que a RLS valide o acesso.

## Variáveis de ambiente

Documentadas em `.env.example`. Valores nunca vão para o repositório.

| Variável | Onde | Obrigatória | Função |
|---|---|---|---|
| `VITE_SUPABASE_URL` | front-end (build) | sim | URL do projeto (pública) |
| `VITE_SUPABASE_ANON_KEY` | front-end (build) | sim | chave anon (pública por desenho) |
| `SUPABASE_URL` | Netlify, escopo Functions | sim | valida tokens no servidor |
| `SUPABASE_ANON_KEY` | Netlify, escopo Functions | sim | idem |
| `GEMINI_API_KEY` | Netlify, escopo Functions, marcada como secreta | sim | chave nova do Gemini |
| `AI_ALLOWED_USER_IDS` | Netlify, escopo Functions | sim | UUIDs autorizados, separados por vírgula |
| `AI_MAX_PROMPT_CHARS` | Netlify | não (500) | tamanho máximo da pergunta |
| `AI_PER_MINUTE` | Netlify | não (5) | perguntas por minuto por usuário |
| `AI_PER_DAY` | Netlify | não (50) | perguntas por dia por usuário |
| `AI_GLOBAL_PER_DAY` | Netlify | não (500) | teto diário de chamadas ao modelo |

Regra: nenhuma variável de servidor pode começar com `VITE_`. O teste `security.test.ts` verifica isso no `.env.example`.

## Testes

Comandos:

```
npm test                    # 31 testes (núcleo, wiring, front-end, guarda de segurança)
npm run typecheck:functions # tipagem das funções
npm run build               # build de produção
npx eslint netlify src/lib  # lint dos arquivos alterados
```

O modelo é simulado em todos os testes. Nenhuma chamada à API real do Gemini é feita.

Guarda de regressão (`netlify/lib/security.test.ts`): falha se algum arquivo de `src/` mencionar `VITE_GEMINI`, `GEMINI_API_KEY`, `GoogleGenerativeAI`, `generativelanguage` ou `@google/generative-ai`, se o SDK voltar às dependências, ou se `.env` deixar de estar no `.gitignore`.
Teste de mutação executado: a reinserção de `VITE_GEMINI_API_KEY` em `src/` faz a guarda falhar.

## Procedimento de implantação (somente após autorização específica)

1. Confirmar a auditoria RLS de `transactions`, `goals`, `profiles` e do bucket `avatars`.
2. Criar a chave nova do Gemini no console do Google, restrita à API Generative Language e com cota definida. Não gravar em arquivo nem no chat.
3. No painel do Netlify, cadastrar as variáveis do servidor (escopo Functions, `GEMINI_API_KEY` como secreta). Não criar `VITE_GEMINI_API_KEY`.
4. Preencher `AI_ALLOWED_USER_IDS` com os UUIDs dos usuários da família.
5. Na máquina local: `npm ci`, `npm test`, `npm run typecheck:functions`, `npm run build`.
6. Deploy de preview (branch deploy). Smoke tests:
   - sem token: 401;
   - usuário fora da allowlist: 403;
   - usuário autorizado: 200 com texto;
   - sexta pergunta em um minuto: 429;
   - a resposta não contém a chave;
   - logs da função não contêm o texto das perguntas.
   - confirmar que `/.netlify/functions/ai-coach` não é capturado pelo redirecionamento `/* -> /index.html`.
7. Merge na branch principal e deploy de produção (autorização separada).
8. Observar 48 h: métricas da chave antiga zeradas e logs da função sem erros.
9. Revogar a chave antiga (autorização separada). Se houver indício de abuso, revogar já, antes do passo 6.
10. Limpeza do histórico Git (autorização separada, com force push): remover `.env` com `git filter-repo`, avisar colaboradores e confirmar que nenhuma cópia antiga volta ao remoto.

## Rollback

- Reverter o commit do front-end restaura o código antigo, que lê `VITE_GEMINI_API_KEY`. Como essa variável não existe no build novo nem no Netlify, o código antigo responde "chave não configurada" e não reativa a chamada insegura.
- Isso só vale se a chave antiga estiver revogada e a variável `VITE_GEMINI_API_KEY` não for recriada. Por isso a revogação é a garantia real. Um revert do Git sozinho não impede a reativação do código antigo.
- Se o rollback for necessário com a chave antiga ainda ativa, a ordem é revogar a chave primeiro e aceitar a indisponibilidade do Coach.

## Riscos restantes

| Risco | Gravidade | Situação |
|---|---|---|
| Chave antiga ainda ativa até a revogação; exposta desde março de 2026 | alta | aguarda autorização; uso indevido não verificado (sem acesso ao console) |
| RLS de `transactions`, `goals`, `profiles`, `avatars` não auditada | alta | conector do Supabase indisponível; consultas prontas na auditoria |
| `.env` continua no histórico Git público | alta | limpeza exige autorização e force push |
| Autorização por allowlist é provisória | média | regra real de assinatura/perfil precisa ser implementada no banco |
| Limites de taxa em memória por instância | média | o limite global é aproximado em serverless; durável exige Netlify Blobs ou tabela no Supabase |
| Dados financeiros reais enviados ao Gemini | média (quando houver contexto real) | verificar o plano pago da API e a política de retenção antes de enviar dados reais |
| Sem CI: a guarda só roda localmente | média | recomendado adicionar `npm test` em CI na branch principal |
| Chave anon do Supabase pública | baixa | esperado por desenho; depende da RLS |

## O que não foi feito nesta fase

- Nenhum deploy, nem de preview.
- Nenhuma alteração em produção, nenhuma criação ou revogação de chave.
- Nenhuma reescrita do histórico, nenhum push, nenhum merge.
- Nenhuma importação para a base de conhecimento Obsidian.
