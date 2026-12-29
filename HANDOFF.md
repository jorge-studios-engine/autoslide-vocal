# HANDOFF.md — AutoSlide Vocal

> Estado exato da última execução para continuidade entre conversas ou máquinas sem perda de contexto.

## Última Execução
- **Data:** 2026-12-29
- **Status:** Lote **v0.9.1** (**Splash Screen Inicial Estilo Card Central, Suporte a `API_BASE_URL` + CORS para Front-End Estático + Render e Preparação Git**) implementado e validado (**60/60 testes unitários passando em 17 suites**, **28/28 arquivos `.js`/`.mjs` verificados com `node --check`**).

## Links Prontos de Acesso (IP Wi-Fi detectado: `192.168.237.69`)
- **PC (Operador):** `http://localhost:5173/` (ou `https://localhost:5443/`)
- **PC (Projeção):** `http://localhost:5173/?mode=projection` (ou `https://localhost:5443/?mode=projection`)
- **Celular/Tablet — COM MICROFONE LIBERADO (HTTPS, recomendado):**
  - Operador: `https://192.168.237.69:5443/`
  - Projeção: `https://192.168.237.69:5443/?mode=projection`
  - *Primeira vez no celular:* toque em **Avançado** → **Continuar para o site (não seguro)** para aceitar o certificado local autoassinado.
- **Celular/Tablet — HTTP simples (sem microfone móvel):**
  - Operador: `http://192.168.237.69:5173/`
  - Projeção: `http://192.168.237.69:5173/?mode=projection`
- **Healthcheck / Proxy:** `http://localhost:5173/api/health`

## O Que Mudou Nesta Execução (v0.9.1 → v0.9.3)
0. **Tema Claro Branco & Preto (v0.9.2) + Karaokê Amarelo Acessível (v0.9.3):**
   - Tema claro atualizado para branco puro (`#FFFFFF`) com texto/botões/ícones pretos (`#000000`).
   - Karaokê trocado de azul para **amarelo de alto contraste** em ambos os temas (`#FDE047` marca-texto com texto preto no claro; `#FACC15` no escuro).
1. **Tela de Carregamento Inicial / Splash Screen (`index.html`, `styles.css`, `src/ui/splashScreen.js`, `src/main.js`):**
   - HTML estático renderizado imediatamente antes dos módulos JS, evitando tela vazia/preta no carregamento.
   - Fundo `#FFFFFF` (claro) / `#000000` (escuro), card central branco/elevado com bordas arredondadas (`28px`) e sombra suave.
   - Logo quadrada arredondada **`AS`**, título **"AutoSlide Vocal"**, subtítulo **"Preparando o louvor..."**, barra de progresso animada e texto **"Iniciando servidor • leva só alguns segundos"**.
   - `createBootController` consulta `GET /api/health` (via `buildApiUrl`), faz retry a cada `1.5s` (timeout `5s` por tentativa), executa fade-out suave em `200 OK` e entra no modo local automaticamente se offline (`navigator.onLine === false`) ou após `25s` (além de botão **"Entrar no modo local"** após `4s`).
2. **Suporte a Front-End Estático + Backend no Render (`config.js`, `src/services/apiConfig.js`, `server.mjs`, `sw.js`, `syncChannel.js`, `modals.js`, `operatorView.js`):**
   - Criado `config.js` com `window.__AUTOSLIDE_API_BASE__` (padrão `""` para mesma origem) e helper `src/services/apiConfig.js` (`normalizeApiBase`, `getApiBaseUrl`, `buildApiUrl`).
   - Todas as chamadas `/api/health`, `/api/lyrics/search`, `/api/lyrics/get`, `/api/sync/stream` e `/api/sync` agora usam `buildApiUrl()`.
   - Adicionado CORS (`Access-Control-Allow-Origin: *`, `GET, POST, OPTIONS`, `204` em `OPTIONS /api/*`) em `sendJson()` e `handleSyncStream()` no `server.mjs`.
   - `sw.js` atualizado para não interceptar `/api/*` nem chamadas cross-origin (evita interferência em CORS e SSE).
3. **Preparação do Repositório Git (`.gitignore`):**
   - Criado `.gitignore` ignorando `.certs/`, `node_modules/`, logs (`*.log`), temporários, `.env*` e arquivos de sistema/editor.
   - Confirmado: a pasta **ainda não possui `.git` inicializado** e `git config --global user.name` / `user.email` não estão definidos nesta máquina.
   - *Observação da conferência com a v0.9.0:* `package.json` ainda declara `"version": "0.1.0"` (demais itens da v0.9.0 — `PROJECTION_SETTINGS_VERSION = 3`, `LINE_MATCHER_VERSION = 4`, PWA, `render.yaml`, Wake Lock, tema 2 cores — conferidos e consistentes).

## Arquivos Alterados / Criados (v0.9.1)
- **Criados:** `config.js`, `src/services/apiConfig.js`, `src/ui/splashScreen.js`, `.gitignore`, `tests/bootSplashAndCors.test.js`.
- **Alterados:** `index.html`, `styles.css`, `src/main.js`, `src/services/syncChannel.js`, `src/ui/modals.js`, `src/ui/operatorView.js`, `server.mjs`, `sw.js`, `CONTEXT.md`, `HANDOFF.md`, `DOSSIE.md`.

## Verificações Realizadas
- **Sintaxe (`node --check`):** ✅ 28/28 arquivos `.js`/`.mjs` OK (`fail=0`).
- **Testes unitários (`node --test tests/*.test.js`):** ✅ 60/60 passaram (17 suites, `1414ms`), incluindo novos testes de `apiConfig`, `createBootController` (200 OK imediato, retry 1.5s, offline, timeout 25s, modo local manual) e CORS real (`OPTIONS` 204, `/api/health`, `/api/sync/state`, `/api/sync/stream`).
- **Git:** `git version 2.56.0.windows.4` disponível; pasta ainda sem `.git` e sem `user.name`/`user.email` globais.

## Próximo Passo Recomendado
1. Inicializar o Git na pasta, fazer o primeiro commit e subir para o repositório `autoslide-vocal` no GitHub (comandos entregues no resumo).
2. No Render, subir o Web Service gratuito usando o `render.yaml`.
3. Opcional (para zero tela preta do Render): publicar os arquivos estáticos no Netlify ou Render Static Site configurando `window.__AUTOSLIDE_API_BASE__ = 'https://SEU-APP.onrender.com'` em `config.js`.
