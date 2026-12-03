import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Guarda contra regressao: se o acesso direto ao Gemini (ou a chave no bundle) voltar,
// esta verificacao falha. Um git revert para a versao insegura tambem falha aqui.
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FORBIDDEN = [
  /VITE_GEMINI/,
  /GEMINI_API_KEY/,
  /GoogleGenerativeAI/,
  /generativelanguage\.googleapis\.com/,
  /@google\/generative-ai/,
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|jsx|html)$/.test(name)) out.push(full);
  }
  return out;
}

describe('seguranca do bundle do front-end', () => {
  it('nenhum arquivo de src/ referencia a chave ou o SDK do Gemini', () => {
    const offenders = walk(join(ROOT, 'src'))
      .filter((f) => !f.endsWith('security.test.ts'))
      .filter((f) => FORBIDDEN.some((rx) => rx.test(readFileSync(f, 'utf8'))))
      .map((f) => f.slice(ROOT.length + 1));
    expect(offenders).toEqual([]);
  });

  it('o SDK do Gemini nao esta mais nas dependencias', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.['@google/generative-ai']).toBeUndefined();
  });

  it('.env esta ignorado pelo Git', () => {
    const ignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    expect(ignore).toMatch(/^\.env$/m);
    expect(ignore).toMatch(/^!\.env\.example$/m);
  });

  it('o estado local do TestSprite esta ignorado pelo Git', () => {
    const ignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    expect(ignore).toMatch(/^testsprite_tests\/tmp\/$/m);
  });

  it('scripts e testes de ponta a ponta nao trazem credenciais fixas', () => {
    // Regressao: create_admins.mjs, setup_users.mjs e os testes do TestSprite tinham e-mail e senha no codigo.
    const CREDENTIALS = [
      /password\s*:\s*['"`][^'"`\s]+['"`]/i,
      /email\s*:\s*['"`][^'"`\s]+@[^'"`\s]+['"`]/i,
      /\.fill\(\s*['"][^'"\s]+@[^'"\s]+\.[a-z]{2,}['"]\s*\)/i,
    ];
    const files = (dir: string, rx: RegExp, recursive: boolean): string[] => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return [];
      }
      return names.flatMap((name) => {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) return recursive ? files(full, rx, true) : [];
        return rx.test(name) ? [full] : [];
      });
    };
    const offenders = [
      ...files(ROOT, /\.(mjs|cjs|js)$/, false),
      ...files(join(ROOT, 'scripts'), /\.(mjs|cjs|js|ts)$/, true),
      ...files(join(ROOT, 'testsprite_tests'), /\.py$/, false),
    ]
      .filter((f) => CREDENTIALS.some((rx) => rx.test(readFileSync(f, 'utf8'))))
      .map((f) => f.slice(ROOT.length + 1));
    expect(offenders).toEqual([]);
  });

  it('nenhuma variavel de servidor usa prefixo VITE_ no .env.example', () => {
    const example = readFileSync(join(ROOT, '.env.example'), 'utf8');
    const serverVars = example
      .split('\n')
      .filter((l) => /^[A-Z_]+=/.test(l) && !l.startsWith('VITE_'))
      .map((l) => l.split('=')[0]);
    expect(serverVars).toContain('GEMINI_API_KEY');
    expect(serverVars.some((v) => v.startsWith('VITE_'))).toBe(false);
  });
});
