// Cria um usuário no Supabase Auth (substitui create_admins.mjs e setup_users.mjs).
// E-mail, senha e nome vêm só do ambiente: nunca escreva credenciais neste arquivo.
//
// Uso (PowerShell), um usuário por execução:
//   $env:SETUP_USER_EMAIL = "pessoa@exemplo.com"
//   $env:SETUP_USER_NAME = "Nome da Pessoa"
//   $env:SETUP_USER_PASSWORD = Read-Host "Senha"
//   node scripts/criar-usuario.mjs
//   Remove-Item Env:SETUP_USER_PASSWORD
//
// VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY são lidas do ambiente ou do .env local.
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const url = process.env.VITE_SUPABASE_URL;
const anonKey = process.env.VITE_SUPABASE_ANON_KEY;
const email = process.env.SETUP_USER_EMAIL;
const password = process.env.SETUP_USER_PASSWORD;
const fullName = process.env.SETUP_USER_NAME ?? '';

const missing = Object.entries({
  VITE_SUPABASE_URL: url,
  VITE_SUPABASE_ANON_KEY: anonKey,
  SETUP_USER_EMAIL: email,
  SETUP_USER_PASSWORD: password,
})
  .filter(([, value]) => !value)
  .map(([name]) => name);

if (missing.length > 0) {
  console.error(`Faltam variáveis de ambiente: ${missing.join(', ')}`);
  process.exit(1);
}

if (password.length < 12) {
  console.error('Use uma senha com pelo menos 12 caracteres.');
  process.exit(1);
}

const supabase = createClient(url, anonKey);
const { error } = await supabase.auth.signUp({
  email,
  password,
  options: { data: { full_name: fullName } },
});

if (error) {
  console.error(`Erro ao criar o usuário: ${error.message}`);
  process.exit(1);
}

console.log(`Usuário criado: ${email}. Se a confirmação de e-mail estiver ativa, confirme pela caixa de entrada.`);
