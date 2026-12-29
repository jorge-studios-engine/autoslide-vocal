# DOSSIE.md — AutoSlide Vocal

> Histórico técnico evolutivo, bugs resolvidos, parâmetros calibrados, lições aprendidas e justificativas.

## 1. Histórico Evolutivo
- **2026-12-28 — Bootstrap do MVP (v0.1.0):**
  - Iniciado originalmente como scaffold Vite + React + TypeScript.
  - **Desvio técnico / Decisão de engenharia:** Ao executar `npm.cmd install` em `G:\Meu Drive\AntiGravity\Jorge\Slide Automatico`, o Google Drive retornou erros massivos `TAR_ENTRY_ERROR UNKNOWN` / `EBADF: bad file descriptor` ao extrair `node_modules`.
  - **Solução adotada:** Remoção completa dos artefatos TS/Vite/parcial `node_modules` e migração para **HTML + CSS + ES Modules nativos (zero dependências)** com `server.mjs` em Node.js e testes nativos `node --test`. O requisito do projeto já previa `(ou HTML/JS modular)`.
  - Resultado: zero corrupção de sincronização no Google Drive, startup instantâneo e 14/14 testes unitários passando em ~325ms.
- **2026-12-29 — Evolução Operação Ao Vivo, Setlist, Online Proxy e Mobile 16:9 (v0.2.0):**
  - `server.mjs` migrado para bind padrão `0.0.0.0:5173` com detecção automática de IP LAN (filtrando apenas RFC1918 para ignorar interfaces virtuais) e proxy zero-dependências para busca de letras online (`lrclib.net` + fallback `api.lyrics.ovh`).
  - Busca instantânea estilo Proclaim (`songSearch.js`) filtrando título, artista, tom e qualquer trecho dentro das letras sem acentos/caixa.
  - Repertório do Dia (Setlist) persistido em `localStorage`, com reordenação (↑/↓ + drag-and-drop), remoção, limpeza e botão **Próxima Música** com pré-carregamento instantâneo.
  - Projeção atualizada com botão **Tela Cheia / Girar** (`Fullscreen API` + `screen.orientation.lock('landscape')` com fallback gracioso), layout 16:9 automático em landscape e `fitText` dinâmico por busca binária.
  - Editor Rápido com construtor de **Ordem de Execução** (`V1 -> C1 -> V2 -> C1 -> P1 -> C1`) mantendo texto único por código para refrões repetidos.
  - Segurança ao vivo: **Desfazer Salto (`Z`)**, **Calibrar silêncio (2s)** via `AudioContext`, filtro **passa-banda vocal (250 Hz – 3.5 kHz)** opcional no medidor/VAD e **Atalhos / Pedal USB** customizáveis salvos no `localStorage`.
  - Bateria ampliada para **23/23 testes unitários** (todos os 14 originais preservados).
- **2026-12-29 — UX Mobile Real, Divisão Automática 2–4 linhas, Projeção Fullscreen e Redesign Clean (v0.3.0):**
  - Corrigido bug crítico de "1 slide gigante" vindo do `lrclib.net` (ex.: "Creio Que Tu És a Cura" sem linhas em branco): `splitLinesIntoSlideChunks`, `parseLyricsToBlocks` e `normalizeSongBlocks` dividem automaticamente qualquer bloco > 4 linhas em slides de **2–4 linhas** preservando a ordem desde a linha 1 e rebalanceando `[4, 1] -> [3, 2]`.
  - `loadSongs()`, `loadSyncSnapshot()`, seleção de música e salvamento no Editor normalizam automaticamente músicas já salvas.
  - Projeção atualizada com centralização segura (`justify-content: flex-start` + `margin: auto 0` para nunca cortar o topo), `fitText` com `autoFit: true` aproveitando ~85–90% da tela 16:9/landscape e HUD inicialmente oculto (aparece por 3s ao tocar na tela).
  - Busca online automática estilo Proclaim: ao digitar 3+ caracteres, dispara `/api/lyrics/search` com debounce de `400ms` e `AbortController`, exibindo badge `Online` e botões de 1 toque (`+ Setlist` / `Abrir`).
  - Tela inicial redesenhada para máxima clareza: cabeçalho com apenas nome, **Projetar** e **Configurações (⚙️)**; painel avançado (Áudio/STT, Matcher, Projeção, Atalhos/Pedal USB, Simulador, Log e Importador) consolidado no modal **Configurações (⚙️)**.
  - Bateria ampliada para **27/27 testes unitários**.
- **2026-12-29 — Testes Reais no Celular: Busca Destacada, Trechos pt-BR, Projeção Ponta a Ponta, SSE Wi-Fi e HTTPS Local (v0.4.0):**
  - Barra de busca redesenhada para máximo contraste no celular (borda azul 2px `#38bdf8`, fundo `#1b2a42→#142033`, lupa SVG, botão **Buscar** destacado e clear nativo do `input[type="search"]` desabilitado para eliminar o `×` duplicado).
  - Proxy de letras reescrito em `server.mjs` consultando em paralelo `api.lyrics.ovh/suggest` + `lrclib.net/api/search` (com cache 10 min e merge inteligente). Isso resolveu tanto busca por título (`"Boa parte"`) quanto busca por **trecho da letra em português** (`"Como Maria"` → `A Boa Parte (Ao Vivo) — fhop music`, que o `lrclib.net` sozinho não encontrava!).
  - Projeção corrigida para ocupar ~92%–96% da largura e altura útil de ponta a ponta (vertical e horizontal), removendo teto artificial `w * 0.16`, letterboxing 16:9 fixo e migrando `fontSizePx` antigos via `PROJECTION_SETTINGS_VERSION = 2`.
  - Adicionado relay SSE zero-dependências (`GET /api/sync/stream`, `POST /api/sync`, `GET /api/sync/state`) integrado ao `syncChannel.js` para sincronização em tempo real via Wi-Fi (PC ↔ celular/tablet).
  - Adicionados botão/ícone fixo de Microfone (`src/ui/micUi.js`) em ambos os modos (Operador e discreto na Projeção) com 3 estados visuais claros + aviso amigável de permissão + HTTPS local automático na porta `5443` via OpenSSL (`.certs/` bloqueado em `403`).
- **2026-12-29 — Teleprompter por Voz, Repetição de Refrão, Comandos de Palco e Giro de Tela (v0.5.0):**
  - Clique único nos resultados de busca (local ou online): adiciona ao Setlist, baixa/salva se online e já abre a música pronta no palco; `+ Setlist` mantido como ação secundária.
  - Corrigido bug de encolhimento de fonte ao girar portrait ↔ landscape no modo Slides com `100dvw` × `100dvh`, `max-width: none` e reagendamento duplo (`requestAnimationFrame` + `180ms` + `350ms`).
  - Microfone e escuta `pt-BR` agora iniciam automaticamente na Projeção quando já ativos no Operador (`micActive` via `syncChannel`), exibindo em tempo real as últimas 3–4 palavras ouvidas no canto inferior e sincronizando saltos de volta ao Operador sem loop de eco.
  - Novo modo **Rolagem (Teleprompter)** (padrão via `PROJECTION_SETTINGS_VERSION = 3`) com alternância rápida para **Slides (Igreja)** na Projeção e em **Configurações > Projeção**. Usa novo matcher puro linha a linha (`matchLine` + `flattenSlidesToLines`) com pausa automática no silêncio, rolagem suave guiada apenas pela voz, repetição automática do refrão ao cantar sua primeira frase novamente e toque em qualquer linha para pular manualmente.
  - Novo módulo puro `src/engine/stageCommands.js` executado antes do matcher normal (com cooldown de `2200ms` e toggle em Configurações > Áudio & Voz) para comandos espontâneos de igreja: repetir bloco atual (`"cante isso mais uma vez"`, `"mais uma vez"`, `"canta de novo"`, `"repete"`), ir ao refrão (`"volta pro refrão"`, `"canta o refrão"`), pular por frase falada (`"diga isso [trecho]"`, `"declare [trecho]"`, `"cante [trecho]"`) e voltar ao início (`"do começo"`).
  - Bateria ampliada para **35/35 testes unitários** (todos os 27 anteriores preservados).
- **2026-12-29 — Correção de Voz no Android Chrome, Rodapé sem Sobreposição e Operador em Cards Limpos (v0.6.0):**
  - Corrigido conflito crítico do Android Chrome entre `getUserMedia` e `webkitSpeechRecognition`: adicionado `releaseMicPermissionProbe()` (encerra imediatamente todos os tracks antes de `recognition.start()`), `isMobileDevice()` e garantia de `finally` em `calibrateSilence()`. Nem `projectionView.js` nem `operatorView.js` mantêm `AudioMeterService` aberto simultaneamente com `SpeechRecognition`.
  - `speechService.js` atualizado para criar **nova instância limpa** do `SpeechRecognition` em cada reinício (`onend`), manter `lang='pt-BR'`, `interimResults=true`, `continuous=true`, e reportar códigos reais de erro (`no-speech`, `network`, `audio-capture`, `not-allowed`, `aborted`) via `formatSpeechErrorMessage` e `meta = { errorCode, fatal }`.
  - Rodapé da Projeção migrado para `.proj-bottom-dock` (flex): no celular (`<= 780px`), `[mic + .proj-transcript-peek]` fica empilhado **acima** de `.projection-hud`, eliminando totalmente a sobreposição com `Rolagem / Slides / Tela Cheia`.
  - Tela do Operador radicalmente simplificada: removida caixa preta de prévia (`NO AR / Slide 1/10`), removidos códigos técnicos (`V1`, `C1`, `C2`, `V1 -> V2 -> ...`, e prefixos `C1:` nos snippets da busca) e removido botão `Editar / Ordem` da tela principal. Letra completa exibida diretamente em cards limpos com clique para projetar, edição inline (✏️), duplicar abaixo (📋), remover (🗑️), arraste unificado por Pointer Events (toque + mouse via `⋮⋮`) e setas ↑/↓ discretas.
  - Bateria ampliada para **39/39 testes unitários** (12 suites).
- **2026-12-29 — Cabeçalho Limpo, Destaque no Setlist, Teleprompter Ágil e Separação Inteligente de Estrofes (v0.7.0):**
  - Cabeçalho simplificado: logo alterada de `"AV"` para **`"AS"`**, botão `"↗ Projetar"` removido do topo e botão **`"Abrir Projeção"`** abaixo do título destacado em azul (`btn-primary`).
  - Repertório do Dia (Setlist) com borda azul **`2px solid #38bdf8`** + halo suave no card selecionado (mesma linguagem visual da barra de busca) e números de ordem (`"1ª"`, `"2ª"`, `"3ª"`...) ampliados em azul negrito (`13.5px`, `900`).
  - `matchLine` (`src/engine/matcher.js`) calibrado para **v2** (`LINE_MATCHER_VERSION = 2` com migração automática em `storage.js`): `immediateNextConfirmHits: 1` com cobertura clara de palavras-chave (`>= 0.72`) para `currentLine + 1` / `+ 2`, e `consecutiveCooldownMs: 400` mantendo `cooldownMs: 750` e `confirmHits: 2` para saltos distantes/falsos.
  - `segmentSyncedLyrics()` em `server.mjs` aproveita `syncedLyrics` do `lrclib.net` em `/api/lyrics/get` e `/api/lyrics/search` para inserir quebras de estrofe em pausas musicais adaptativas (`>= 3.0s`) ou aberturas repetidas de 2 linhas (evitando falso corte por tags curtas no fim da frase via `startsWith` + razão mínima `0.72`).
  - `lyricsParser.js` preserva estrofes/refrões naturais de até `7` linhas (`MAX_NATURAL_BLOCK_LINES = 7`) sem cortar no meio e detecta refrão por abertura de 2 linhas repetida `>= 3×`.
  - Bateria ampliada para **42/42 testes unitários** (12 suites).
- **2026-12-29 — Efeito Karaokê por Voz + Blindagem contra Ruído no Android (v0.8.0):**
  - Funções puras em `src/engine/matcher.js`: `computeKaraokeWordIndex`, `splitLineWords`, `isKaraokeLineComplete` e `extractTranscriptTail`.
  - Projeção (`projectionView.js` + `styles.css`): linha ativa no Teleprompter renderiza cada palavra em `<span class="tp-word">` (preservando espaços/pontuação), pintando progressivamente em `#38bdf8` com brilho suave (`transition: color 180ms ease`), avanço monotônico e reset ao trocar de linha. Toggle **"Efeito Karaokê (pintar palavras)"** ligado por padrão (`karaokeHighlight: true`) em `Configurações > Projeção`.
  - `matchLine` promovido para **`LINE_MATCHER_VERSION = 3`** com janela de cauda das últimas `10` palavras, scoring recall-first (`computeKeywordRecall` + `findBestSpanMatch`), proteção contra stopwords curtas (`a`, `o`, `de`, `e`, ... — teto `<= 0.25`) e auto-recuperação ampliada para `+3` e `+4` (`MATCH_RECOVERY_LINE`, exigindo `>= 0.66`, recall `>= 0.70` e `>= 2` palavras-chave).
  - Transição acelerada (`karaokeLineComplete: true`) quando `>= 85%` das palavras da linha ativa são pintadas e a última palavra é atingida.
  - `WebSpeechService` ganhou watchdog silencioso anti-travamento no Android: reinício limpo (`abort()` -> nova instância, sem erro na UI) se `interim` > `22` palavras ou `> 6000ms` sem `onresult`.
  - Bateria ampliada para **52/52 testes unitários** (14 suites).
- **2026-12-29 — Tema 2 Cores, Configurações Ultra-Simples, Salto de Bloco (Vídeo 1), PWA, Wake Lock e Render (v0.9.0):**
  - Novo sistema de tema 2 cores com persistência em `localStorage` (`autoslide-vocal:v1:theme`), script anti-flash em `index.html`, sync via `syncChannel` e botão grande **☀️ Claro / 🌙 Escuro** no topo do Operador e no HUD da Projeção: Claro padrão (palha `#F5EFE6` / `#EDE5D8` + cinza escuro `#27272A` / `#3F3F46`, karaokê `#0369A1`) e Escuro P&B (`#000000` / `#0D0D0D` + `#FFFFFF`, karaokê `#38BDF8`). Blackout força `#000000` absoluto em ambos os modos.
  - Limpeza radical do modal **Configurações ⚙️**: removidas abas Atalhos, Matcher, Ferramentas (Simulador, Log, Backup), Passa-banda vocal, Testar microfone e controles técnicos de backend; tela única com apenas Modo de exibição, Efeito Karaokê, Comandos de palco por voz, Tamanho da letra (`A-`/`A+`, `60%–150%`) e Limpar tela/Blackout.
  - `matchLine` promovido para **`LINE_MATCHER_VERSION = 4`**: `selectLineCandidates` agora monitora a primeira linha de cada bloco/estrofe lógico da música e a linha 0; novo `blockJumpFastTrack` (confiança `>= 0.74`, recall `>= 0.65`, `>= 2` palavras-chave) resolve o cenário do **Vídeo 1** (retorno espontâneo para o início da estrofe 1 mesmo em `interim`).
  - Prontidão para culto real: **Wake Lock API** automática na Projeção (re-adquirida em `visibilitychange`), **PWA instalável** (`manifest.webmanifest`, ícones `AS` SVG/PNG 192/512, `sw.js` pass-through, MIME `.webmanifest` no `server.mjs`), suporte a `process.env.PORT` sem `.certs/` local em nuvem e `render.yaml` na raiz.
  - Bateria ampliada para **53/53 testes unitários** (14 suites).
- **2026-12-29 — Splash Screen Card Central, `API_BASE_URL` + CORS e Preparação Git (v0.9.1):**
  - Criada tela de boot inicial (`index.html` + `styles.css` + `src/ui/splashScreen.js`) com card central arredondado (`28px`), logo **`AS`**, título **"AutoSlide Vocal"**, subtítulo **"Preparando o louvor..."**, barra animada suave e texto **"Iniciando servidor • leva só alguns segundos"**.
  - `createBootController` realiza retry automático em `/api/health` a cada `1.5s`, faz fade-out suave em `200 OK` e entra em modo local automaticamente se offline (`navigator.onLine === false`) ou após `25s` (com botão manual **"Entrar no modo local"** após `4s`).
  - Adicionado suporte a front-end estático + backend separado no Render via `config.js` (`window.__AUTOSLIDE_API_BASE__`, padrão `""`) e `src/services/apiConfig.js` (`buildApiUrl`), aplicado em `/api/health`, `/api/lyrics/*` e `/api/sync*`.
  - Habilitado CORS (`Access-Control-Allow-Origin: *`, `OPTIONS` → `204`) nas rotas `/api/*` e no stream SSE `/api/sync/stream` em `server.mjs`; `sw.js` ajustado para ignorar `/api/*` e requisições cross-origin.
  - Criado `.gitignore` ignorando `.certs/`, `node_modules/`, logs, temporários e `.env*`.
  - Bateria ampliada para **60/60 testes unitários** (17 suites) e **28/28 arquivos** verificados com `node --check`.
  - *Nota de auditoria (confronto com v0.9.0):* `package.json` ainda mantém `"version": "0.1.0"`, sem impacto funcional no deploy ou testes.
- **2026-12-29 — Tema Claro Básico Branco & Preto (v0.9.2):**
  - Removido o fundo palha/bege (`#F5EFE6`/`#EDE5D8`) e o cinza escuro (`#27272A`) do modo claro a pedido do usuário.
  - Novo padrão direto e limpo: **Claro** em branco (`#FFFFFF`) com texto/botões/ícones em preto (`#000000`) e **Escuro** em preto (`#000000`) com texto em branco (`#FFFFFF`), atualizado em `styles.css`, `index.html`, `manifest.webmanifest`, `icon.svg`, `src/services/storage.js` e docs.
- **2026-12-29 — Karaokê Amarelo de Alto Contraste (v0.9.3):**
  - Substituído o azul do karaokê (`#0369A1` no claro / `#38BDF8` no escuro) por **amarelo de fácil leitura** em ambos os temas para maior acessibilidade visual (inclusive para pessoas mais velhas):
    - **Modo Claro:** destaque estilo marca-texto (`#FDE047` de fundo com texto `#000000`, `padding`/`margin` compensados para não deslocar palavras).
    - **Modo Escuro:** texto amarelo vibrante (`#FACC15`) com brilho suave quente sobre `#000000`.
- **2026-12-29 — Deploy em Produção no Render e Sync GitHub (v0.9.1 → v0.9.3):**
  - Repositório inicializado e publicado em `https://github.com/jorge-studios-engine/autoslide-vocal.git` (commits `d872c4e`, `e7cc130`, `6bbfb65`).
  - Serviço no ar no Render em `https://autoslide-te8e.onrender.com/` (`PORT=10000`, `httpsEnabled: false` pois TLS é gerenciado pelo proxy do Render, CORS ativo em `/api/*`).
  - Lição operacional Windows + Google Drive: quando `edit_file` retornar erro de seção mapeada (`open styles.css`), gravar em arquivo temporário irmão e aplicar `renameSync` atômico resolve sem corrupção.
  - Lição multi-conta GitHub CLI: esta máquina tem `jorgecesar` como ativa, `jorge-studios-engine` e `raethidesigner` autenticadas; o push no repositório oficial exige alternar temporariamente para `jorge-studios-engine` e restaurar `jorgecesar` no `finally`.

## 2. Bugs Encontrados e Resolvidos
1. **Ordem de verificação em `matchSlide` (`BELOW_THRESHOLD` vs `CURRENT_BEST`):**
   - *Sintoma:* Ao cantar exatamente a primeira frase do slide atual (`V1`), o teste unitário falhou porque `matchSlide` retornou `BELOW_THRESHOLD` (avaliando apenas o desafiante `P1` com score baixo) em vez de informar que o slide atual era o vencedor.
   - *Correção:* Movida a checagem `if (currentScore >= bestChallenger.score)` para **antes** de `if (bestChallenger.score < cfg.minConfidence)` em `src/engine/matcher.js`.
   - *Impacto:* O Log de Decisão passou a explicar de forma intuitiva para o operador que segurou porque o slide atual segue à frente.
2. **Política de execução PowerShell (`npm.ps1`):**
   - *Sintoma:* `npm -v` falhou com `UnauthorizedAccess` (`PSSecurityException`).
   - *Contorno:* Uso de `npm.cmd` e `node` diretamente nos scripts/verificações no Windows.
3. **Detecção de IP LAN contaminada por adaptador virtual (`Topaz Loopback`):**
   - *Sintoma:* `os.networkInterfaces()` nesta máquina expõe `Topaz Loopback` com IPv4 público falso (`54.232.189.113`, `internal: false`) antes da interface `Wi-Fi` (`192.168.237.69`).
   - *Correção:* Filtro `isPrivateLanIpv4()` restrito a faixas privadas RFC1918 (`10.x`, `172.16-31.x`, `192.168.x`) com priorização de `Wi-Fi`/`Ethernet` e exclusão de adaptadores virtuais/loopback.
4. **"1 Slide Gigante" em letras do `lrclib.net` sem linhas em branco + topo cortado na projeção:**
   - *Sintoma:* Letras sem quebras duplas (ex.: "Creio Que Tu És a Cura", 37 linhas) geravam 1 único bloco; combinando `justify-content: center` com `overflow: hidden`, o topo (início da música) era cortado.
   - *Correção:* Divisão automática em slides de 2–4 linhas em `lyricsParser.js` + normalização retroativa em `storage.js` (`loadSongs`/`loadSyncSnapshot`) + centralização segura via `justify-content: flex-start` e `margin: auto 0` em `.projection-lyrics`.
5. **Busca por trecho em português (`"Como Maria"`) e erro enganoso `"Sem conexão"`:**
   - *Sintoma:* `lrclib.net/api/search?q=Como+Maria` retorna apenas músicas cujo título/artista contém "Como"/"Maria" (ex.: Perry Como, Maria Becerra) — não acha `"A Boa Parte (Ao Vivo) — fhop music"`. Além disso, qualquer falha no `fetch`/`resp.json()` ou HTTP 502 era exibida como `"Sem conexão"`, sem botão de nova tentativa.
   - *Correção:* Busca paralela `api.lyrics.ovh/suggest` + `lrclib.net/api/search` com merge/dedupe em `server.mjs`, cache em memória (10 min), separação estrita entre erro de rede (`502`, `offline: true`) e vazio (`200`, `results: []`), e busca multi-estratégia em `/api/lyrics/get` (`lrclib/get` → `lrclib/search` → `lyrics.ovh/v1`).
6. **Texto pequeno no centro da projeção em celulares:**
   - *Sintoma:* `fitTextToContainer` aplicava teto artificial `w * 0.16` (limitando a ~62px em portrait 390px), `.projection-frame` mantinha barras laterais 16:9 em landscape ultrawide, e `fontSizePx` antigos salvos no `localStorage` podiam sobrepor o auto-fit.
   - *Correção:* Remoção do teto `w * 0.16` e do letterboxing 16:9, migração `PROJECTION_SETTINGS_VERSION = 2` em `storage.js`, `font-weight: 900` e re-fit em `load`, troca de slide, `resize`, `orientationchange`, `visualViewport`, `ResizeObserver` e `fullscreenchange`.
7. **Clear nativo `×` duplicado no campo de busca móvel:**
   - *Sintoma:* Navegadores móveis renderizam um `×` nativo dentro de `<input type="search">` além do botão limpar customizado.
   - *Correção:* Desabilitados `::-webkit-search-cancel-button` e `::-ms-clear` em `styles.css`, mantendo apenas 1 botão limpar.
8. **Fonte encolhendo ao girar o celular (portrait ↔ landscape) no modo Slides:**
   - *Sintoma:* Ao rotacionar o aparelho, o `fitTextToContainer` rodava durante a animação de transição de viewport, medindo dimensões intermediárias e deixando a fonte menor do que a área final.
   - *Correção:* Container explícito `100dvw` × `100dvh` sem `max-width` residual + `scheduleFitTextBurst()` (`requestAnimationFrame` + `180ms` + `350ms`) em `resize`, `orientationchange`, `fullscreenchange`, `visualViewport` e troca de slide + guarda para dimensões `< 80px`.
9. **Android Chrome travado em `"Ouvindo voz..."` sem transcrever (v0.6.0):**
   - *Sintoma:* No Android Chrome, o botão de microfone ficava verde e a pílula exibia `"Ouvindo voz..."`, mas nenhuma palavra era transcrita e o Teleprompter nunca rolava.
   - *Causa raiz:* `AudioMeterService.start()` mantinha `getUserMedia({ audio: true })` aberto simultaneamente com `webkitSpeechRecognition`; no Android Chrome, o `getUserMedia` prende exclusivamente o microfone, deixando o `SpeechRecognition` sem áudio. Além disso, `no-speech` era silenciado em `onerror` e a mesma instância de `recognition` era reaproveitada no `onend`.
   - *Correção:* `releaseMicPermissionProbe()` abre apenas para permissão e **encerra todos os tracks imediatamente** antes de `recognition.start()`; `WebSpeechService` cria nova instância limpa no `onend` e expõe imediatamente `interim` e códigos reais de erro (`no-speech`, `network`, `audio-capture`, `not-allowed`) em `.proj-transcript-peek` e `.operator-mic-live`.
10. **Pílula `.proj-transcript-peek` sobreposta ao HUD da Projeção no celular (v0.6.0):**
   - *Sintoma:* Em telas estreitas, os 3 elementos `position: fixed` no rodapé (`.proj-mic-fab`, `.proj-transcript-peek` e `.projection-hud`) colidiam sobre os botões `Rolagem / Slides / Tela Cheia`.
   - *Correção:* Unificação em `.proj-bottom-dock` (flex container). Em `<= 780px`, `.proj-dock-voice` é empilhado acima de `.projection-hud`, garantindo zero sobreposição.
11. **Refrão cortado ao meio e retorno da 2ª estrofe colado no bloco anterior (v0.7.0):**
   - *Sintoma:* Em *Creio Que Tu És a Cura* (Gabriela Rocha), `lrclib.net` entregou `plainLyrics` sem linhas em branco e o corte fixo de 4 linhas fatiava o refrão e juntava `"Me escutas quando clamo"` ao fim do bloco anterior. Além disso, durante o desenvolvimento de `segmentSyncedLyrics`, usar `endsWith` gerava falso positivo entre a tag `"Não há outro igual a Ti"` e `"Creio que não há outro igual a Ti"`.
   - *Correção:* `segmentSyncedLyrics()` usa limiar de pausa adaptativo (`medianGap * 2.1` para músicas lentas de adoração, `Math.max(3.0, medianGap * 1.85)` para rápidas) + comparação de abertura repetida de 2 linhas com `startsWith` e razão mínima `0.72` (sem `endsWith`). Em `lyricsParser.js`, `MAX_NATURAL_BLOCK_LINES = 7` mantém refrões de 5–7 linhas inteiros em 1 card.
12. **Atraso na rolagem por voz do Teleprompter em resultados parciais (`interim`) (v0.7.0):**
   - *Sintoma:* Mesmo com transcrição correta na pílula (`"Creio que és tudo para mim"`, `"há outro igual a"`), o destaque demorava ou pulava a linha porque `highConfidenceInterim` (`0.86`), `confirmHits` (`2`) e `cooldownMs` (`700ms`) eram conservadores demais para o meio da frase.
   - *Correção:* `LINE_MATCHER_VERSION = 2` com `immediateNextConfirmHits: 1`, `immediateNextMinCoverage: 0.72`, `highConfidenceInterim: 0.70`, `consecutiveCooldownMs: 400` e migração automática em `loadSettings()`.
13. **Ruído acumulado no Android + travamento de `interim` longo + mock síncrono de `setTimeout` (v0.8.0):**
   - *Sintoma:* Em ambientes barulhentos, palavras de conversa antes da letra derrubavam a pontuação do matcher e o `webkitSpeechRecognition` no Android podia acumular `interim` gigante (> 22 palavras) ou silenciar sem `onend`. Além disso, ao adicionar o watchdog de `6000ms`, o teste legado em `androidVoiceAndCards.test.js` falhou por recursão síncrona porque seu stub `setTimeout: (fn) => { fn(); return 1; }` executava timers futuros imediatamente.
   - *Correção:* Janela de cauda (`10` palavras), recall ponderado sem penalizar lixo externo, teto `<= 0.25` para stopwords puras, busca ampliada até `+4` com trava de cobertura, watchdog silencioso (`22` palavras / `6000ms`) e ajuste do stub de `setTimeout` no teste legado.
14. **Teleprompter não voltava quando a banda repetia a estrofe 1 (Vídeo 1, v0.9.0):**
   - *Sintoma:* Ao terminar a estrofe 1 (`"Confio em Ti"`) e voltar espontaneamente para `"Me escutas quando clamo e acalma o meu pensar"`, o Teleprompter permanecia parado na última linha da estrofe.
   - *Causa raiz:* `selectLineCandidates` não incluía a abertura de outros blocos/estrofes quando fora da estrofe atual, e `matchLine` não possuía fast-track em `interim` para `block_start` (exigia `confirmHits = 2`, travando em `PENDING_CONFIRMATION`).
   - *Correção:* `LINE_MATCHER_VERSION = 4` monitora a primeira linha de cada bloco/estrofe lógico da música (incluindo linha 0 e bloco atual) e aplica `blockJumpFastTrack` (1 hit com confiança `>= 0.74`, recall `>= 0.65` e `>= 2` palavras-chave).

## 3. Parâmetros Calibrados (`DEFAULT_MATCHER_CONFIG`)
Localização: `src/engine/matcher.js`

| Parâmetro | Padrão | Propósito |
| --- | ---: | --- |
| `minWords` | `2` | Ignora interjeições/ruídos de 1 palavra (ex.: "é", "o", "vai"). |
| `minChars` | `6` | Evita disparos com ruídos curtos normalizados. |
| `minConfidence` | `0.56` | Score composto mínimo (56%) para considerar um desafiante válido. |
| `hysteresisMargin` | `0.14` | Exige +14 pontos percentuais acima do slide atual para evitar oscilação. |
| `cooldownMs` | `1800` | Trava trocas duplas por 1,8s após cada transição (manual ou automática). |
| `confirmHits` | `2` | Exige 2 transcrições parciais consistentes apontando para o mesmo alvo. |
| `debounceWindowMs` | `2600` | Expira hits pendentes antigos após 2,6s sem confirmação. |
| `highConfidenceFinal` | `0.86` | Permite salto em 1 único hit quando `isFinal === true` e confiança >= 86%. |
| `voiceGateLevel` | `0.08` | Linha visual de gate no medidor RMS para distinguir silêncio de voz ativa. |

### Pesos da Pontuação Composta (`scoreSlideCandidate`)
- Para **atual (`current`)**: `0.50 * tokenCoverage + 0.40 * windowSimilarity + 0.10 * openingMatch`.
- Para **desafiantes (`next` / `chorus`)**: `0.40 * tokenCoverage + 0.35 * windowSimilarity + 0.25 * openingMatch` (peso maior na abertura da frase, pois transições costumam começar pela primeira linha do próximo bloco ou do refrão).
- Dentro de `windowSimilarity`: `0.55 * bigramDiceSimilarity + 0.45 * levenshteinSimilarity`.
- Dentro de `tokenCoverage`: tokens com similaridade `>= 0.72` contam integralmente; abaixo disso sofrem atenuação `× 0.25` para não inflar ruído.

## 4. Lições Aprendidas
- **Nunca depender de `node_modules` dentro de pastas sincronizadas pelo Google Drive no Windows** quando o objetivo for um app local simples e confiável entre máquinas.
- **Usar `esc()` em todo template HTML dinâmico** no frontend modular evita XSS ao importar letras de terceiros (`.txt`/`.md`/`.json`).
- **Atualizar diretamente os nós do medidor de áudio (`updateMeterDom`) e da transcrição (`updateTranscriptDom`)** evita re-renderizar o formulário inteiro e preserva o foco do cursor enquanto o operador digita no simulador ou na URL do WebSocket.
