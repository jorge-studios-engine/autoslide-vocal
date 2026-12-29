# HANDOFF.md — AutoSlide Vocal

> Estado exato da última execução para continuidade entre conversas ou máquinas sem perda de contexto.

## Última Execução
- **Data:** 2026-12-29
- **Status:** Lote **v0.9.3** no ar no **Render** (**Splash Screen, `API_BASE_URL` + CORS, Tema Claro Branco & Preto e Karaokê Amarelo de Alto Contraste**), validado (**60/60 testes unitários em 17 suites**, **28/28 arquivos `.js`/`.mjs` com `node --check`**) e sincronizado com o GitHub.

## Produção (Render — HTTPS Oficial, Sem Aviso de Certificado)
- **Operador:** `https://autoslide-te8e.onrender.com/`
- **Projeção:** `https://autoslide-te8e.onrender.com/?mode=projection`
- **Healthcheck:** `https://autoslide-te8e.onrender.com/api/health`
- **Verificação ao vivo realizada:**
  - `GET /api/health` → `200 OK`, `Access-Control-Allow-Origin: *`, `port: 10000`, `httpsEnabled: false`
  - `OPTIONS /api/sync` → `204 No Content`, `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, OPTIONS`
  - `/`, `/config.js`, `/manifest.webmanifest`, `/sw.js`, `/icon-192.png` → `200 OK`

## Repositório Git / Deploy Automático
- **GitHub:** `https://github.com/jorge-studios-engine/autoslide-vocal.git` (branch `main`, rastreando `origin/main`)
- **Últimos commits:**
  - `d872c4e` — `feat: AutoSlide Vocal v0.9.1 com splash screen, CORS e preparo Render`
  - `e7cc130` — `style: tema claro basico branco com preto (#FFFFFF / #000000)`
  - `6bbfb65` — `style: destaque karaoke amarelo de alto contraste no claro e escuro`
- **Autenticação local (`gh`):** a conta ativa global do GitHub CLI é `jorgecesar`, enquanto o push usa `jorge-studios-engine` (`gh auth switch --hostname github.com --user jorge-studios-engine`, retornando para `jorgecesar` em seguida).
- **Regra de fluxo autorizada pelo usuário:** commitar e dar `git push origin main` automaticamente após cada mudança verificada, para manter o Render sempre atualizado.

## Links Locais (IP Wi-Fi detectado: `192.168.237.69`)
- **PC (Operador):** `http://localhost:5173/` (ou `https://localhost:5443/`)
- **PC (Projeção):** `http://localhost:5173/?mode=projection` (ou `https://localhost:5443/?mode=projection`)
- **Celular/Tablet — HTTPS local (com microfone):** `https://192.168.237.69:5443/` e `https://192.168.237.69:5443/?mode=projection`
- **Celular/Tablet — HTTP local (sem microfone móvel):** `http://192.168.237.69:5173/` e `http://192.168.237.69:5173/?mode=projection`

## Resumo Consolidado (v0.9.1 → v0.9.3)
1. **Splash Screen Card Central (`index.html`, `styles.css`, `src/ui/splashScreen.js`, `src/main.js`):**
   - Renderização imediata antes dos módulos JS; logo **`AS`**, título **"AutoSlide Vocal"**, subtítulo **"Preparando o louvor..."**, barra animada e texto **"Iniciando servidor • leva só alguns segundos"**.
   - Polling em `GET /api/health` a cada `1.5s` (timeout `5s`), fade-out suave em `200 OK`, botão **"Entrar no modo local"** após `4s` e liberação automática se offline ou após `25s`.
2. **Suporte a Front-End Estático + Backend no Render (`config.js`, `src/services/apiConfig.js`, `server.mjs`, `sw.js`):**
   - `window.__AUTOSLIDE_API_BASE__` (padrão `""` para mesma origem) aplicado via `buildApiUrl()` em `/api/health`, `/api/lyrics/*` e `/api/sync*`.
   - CORS (`Access-Control-Allow-Origin: *`, `OPTIONS` → `204`) em todas as rotas `/api/*` e no SSE `/api/sync/stream`.
   - `sw.js` ignora `/api/*` e chamadas cross-origin para não interferir em CORS ou SSE.
3. **Tema Claro Branco & Preto (`styles.css`, `index.html`, `manifest.webmanifest`, `icon.svg`, `src/services/storage.js`):**
   - Claro padrão: fundo `#FFFFFF`, cards `#FFFFFF`, texto/ícones/botões `#000000`.
   - Escuro: fundo `#000000`, cards `#0D0D0D`, texto/ícones `#FFFFFF`.
4. **Karaokê Amarelo de Alto Contraste (`styles.css`):**
   - Substituído o azul (`#0369A1` / `#38BDF8`) por amarelo acessível em ambos os temas:
     - **Claro:** marca-texto `#FDE047` com texto `#000000` (sem deslocamento de palavras).
     - **Escuro:** texto amarelo vibrante `#FACC15` com brilho suave quente sobre `#000000`.
5. **Repositório e Governança (`.gitignore`):**
   - `.certs/`, `node_modules/`, logs, temporários e `.env*` ignorados no Git.
   - *Observação técnica:* `package.json` ainda declara `"version": "0.1.0"` (sem impacto funcional).

## Verificações Realizadas
- **Sintaxe (`node --check`):** ✅ 28/28 arquivos `.js`/`.mjs` OK (`fail=0`).
- **Testes unitários (`node --test tests/*.test.js`):** ✅ 60/60 passaram (17 suites).
- **Cores antigas removidas:** ✅ zero ocorrências remanescentes de `#F5EFE6`, `#EDE5D8`, `#FAF6F0`, `#B8AB96`, `#D6CCC0` ou `#27272A`.

## Próximos Passos Opcionais
1. Testar no celular em culto/ensaio a versão no ar (`https://autoslide-te8e.onrender.com/`) com o karaokê amarelo nos dois temas, instalação PWA e Wake Lock.
2. Opcional: publicar front-end estático no Netlify ou Render Static Site com `window.__AUTOSLIDE_API_BASE__ = 'https://autoslide-te8e.onrender.com'` em `config.js` para eliminar completamente a tela de espera do Render hibernando.
3. Opcional: atualizar `"version"` no `package.json` para `"0.9.3"`.
