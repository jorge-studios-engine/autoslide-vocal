# CONTEXT.md — AutoSlide Vocal

> Documento vivo obrigatório. Atualizar automaticamente ao final de cada prompt executado.

## 1. Visão Geral do Projeto
- **Produto:** AutoSlide Vocal — app web local para projeção de letras em tempo real com avanço automático por voz (`pt-BR`).
- **Modos de execução (servidor escuta em `0.0.0.0:5173` HTTP e `0.0.0.0:5443` HTTPS):**
  - **Operador (PC/Celular):** `http://localhost:5173/` (HTTPS: `https://localhost:5443/`). Tela inicial simplificada (badge **`AS`**, cabeçalho limpo com logo + botão grande **☀️ Claro / 🌙 Escuro** + engrenagem `⚙`, zero códigos técnicos `V1`/`C1`/`C2`, sem caixa preta de prévia e sem botão/modal `Editar / Ordem` na tela principal): Busca destacada (local + online automático + botão **Buscar**), Repertório do Dia/Setlist (numeração `1ª`, `2ª`, `3ª`...), botões essenciais (`← Anterior`, `Próximo →`, **`Abrir Projeção`**), letra completa diretamente em **cards limpos** (1 card por estrofe/refrão natural — até 7 linhas sem cortar no meio — com clique para enviar ao palco, edição inline ✏️, duplicar 📋, remover 🗑️, arrastar-e-soltar via toque/mouse + setas ↑/↓), botão fixo de Microfone com status/erro real e **Configurações ⚙️** ultra-simples em tela única (Modo de exibição, Efeito Karaokê, Comandos de palco por voz, Tamanho da letra `A-`/`A+` e Limpar tela/Blackout).
  - **Projeção (PC/Celular):** `http://localhost:5173/?mode=projection` (HTTPS: `https://localhost:5443/?mode=projection`). Suporta dois modos via seletor direto no HUD e em **Configurações ⚙️**: **Rolagem (Teleprompter)** (padrão — letra completa agrupada por estrofe/refrão, rolagem suave guiada pela voz, salto automático quando a banda volta para o início de uma estrofe/música, pausa automática no silêncio, repetição de refrão e toque em qualquer linha para pular) e **Slides (Igreja)** (ponta a ponta em `100dvw` × `100dvh` com reagendamento duplo no giro da tela). Inclui **Wake Lock API** para não apagar a tela durante o louvor, botão **☀️ Claro / 🌙 Escuro** no HUD, Blackout em preto absoluto `#000000`, sincronização via `BroadcastChannel` + `localStorage` + **relay SSE em tempo real via Wi-Fi**, auto-ativação do microfone quando o Operador já está com `Mic Auto` ativo e dock inferior responsivo sem sobreposição (`.proj-bottom-dock`).
  - **Rede Wi-Fi (Celular/Tablet):** `https://<IP_LAN>:5443/` (recomendado para liberar microfone no celular) e `http://<IP_LAN>:5173/`.

## 2. Stack e Decisões Travadas
- **Stack atual:** HTML5 + CSS3 + JavaScript ES Modules nativo (zero dependências externas) + servidor HTTP/HTTPS local mínimo (`server.mjs` em Node.js).
- **Motivo da escolha travada (em vez de Vite + `node_modules`):** O workspace reside no Google Drive (`G:\Meu Drive\...`), onde `npm install` falha com `TAR_ENTRY_ERROR` / `EBADF` durante a escrita massiva de arquivos em `node_modules`. Como o requisito permitia explicitamente `HTML/JS modular`, a arquitetura zero-dependências garante portabilidade instantânea, inicialização rápida e testes nativos (`node --test`).
- **Node.js alvo:** `>= 20.0.0` (testado em `v26.13.0`).
- **Comunicação entre janelas e aparelhos na rede Wi-Fi:**
  1. `BroadcastChannel('autoslide-vocal-sync-v1')` + fallback `storage` + snapshot persistido em `localStorage` (mesmo aparelho).
  2. **Relay SSE em tempo real** (`GET /api/sync/stream` + `POST /api/sync` + `GET /api/sync/state`) diretamente em `server.mjs` (zero dependências) para sincronização PC ↔ celular/tablet via Wi-Fi.
  3. Heartbeat a cada `2.5s` (timeout offline em `8.5s`).
- **HTTPS local automático (`5443`):**
  - `server.mjs` gera automaticamente certificado TLS autoassinado com SAN (`DNS:localhost`, `IP:127.0.0.1` e IPs LAN privados detectados) em `.certs/` via OpenSSL, permitindo uso real de `getUserMedia` / microfone no celular via Wi-Fi.
  - A pasta `.certs/` é bloqueada (`403 Forbidden`) contra acesso estático HTTP/HTTPS.
- **STT (transcrição em tempo real pt-BR):**
  1. Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`, `lang='pt-BR'`, `interimResults=true`, `continuous=true`, auto-restart com **instância limpa** a cada `onend` e reporte explícito de códigos de erro reais). **Nunca mantém `getUserMedia` aberto simultaneamente com `SpeechRecognition`** (usa `releaseMicPermissionProbe()` e fecha todos os tracks imediatamente antes de `recognition.start()` para evitar o bloqueio de áudio do Android Chrome).
  2. Cliente WebSocket opcional (`src/services/wsSttClient.js`) para servidor STT local (`ws://localhost:8765`), aceitando `{ transcript, isFinal, confidence? }`, `{ text, final }` ou texto puro.
  3. Simulador embutido no painel do operador para ensaio/calibração sem microfone.
- **Testes:** Runner nativo `node --test tests/*.test.js`.

## 3. Estrutura de Pastas
```text
Slide Automatico/
├── CONTEXT.md                 # Arquitetura, stack, decisões travadas e regras de negócio
├── HANDOFF.md                 # Estado exato da última execução e próximo passo
├── DOSSIE.md                  # Histórico evolutivo, bugs resolvidos e parâmetros calibrados
├── package.json               # Scripts zero-dep (start, dev, test, check; version ainda "0.1.0")
├── render.yaml                # Configuração mínima de deploy em 1 clique no Render
├── .gitignore                 # Ignora .certs/, node_modules/, logs, temporários e .env
├── config.js                  # Configuração opcional de API_BASE_URL (window.__AUTOSLIDE_API_BASE__)
├── manifest.webmanifest       # Manifesto PWA instalável ("AutoSlide Vocal")
├── sw.js                      # Service worker pass-through (ignora /api/* e cross-origin)
├── icon.svg / icon-192.png / icon-512.png # Ícones PWA "AS"
├── server.mjs                 # HTTP (PORT dinâmica / 5173) + HTTPS local condicional (5443) + CORS /api/* + proxy letras + relay SSE
├── .certs/                    # Certificado TLS autoassinado local (ignorado no Git, bloqueado em 403)
├── index.html                 # Entrypoint único (viewport-fit=cover + manifest + anti-flash de tema + Splash Card)
├── styles.css                 # Tema 2 cores (Claro branco/preto padrão + Escuro preto/branco) + Splash + projeção + modal simples
├── src/
│   ├── main.js                # Bootstrap, initBootSplash() e roteamento por `?mode=projection`
│   ├── data/
│   │   └── demoSongs.js       # 2 músicas demo originais para ensaio imediato
│   ├── engine/
│   │   ├── textNormalize.js   # Normalização pt-BR, tokenização, Bigram Dice e Levenshtein
│   │   ├── matcher.js         # Matchers puros matchSlide (Slides) e matchLine (Teleprompter v4 + janela de cauda + recuperação +4 + salto de bloco) + computeKaraokeWordIndex
│   │   ├── stageCommands.js   # Detector puro de comandos de palco/ministração (mais uma vez, refrão, diga isso..., do começo)
│   │   ├── lyricsParser.js    # Parser de blocos + divisão automática 2–4 linhas + normalizador + Ordem de Execução
│   │   └── songSearch.js      # Busca instantânea (título/artista/trecho) e helpers de setlist
│   ├── services/
│   │   ├── apiConfig.js       # Resolução/normalização de API_BASE_URL (window.__AUTOSLIDE_API_BASE__ / mesma origem)
│   │   ├── storage.js         # Persistência localStorage (normalização de blocos + migração projection v3 + karaokeHighlight + lineMatcher v4)
│   │   ├── syncChannel.js     # BroadcastChannel + storage fallback + relay SSE Wi-Fi (usa buildApiUrl)
│   │   ├── audioMeter.js      # Web Audio API + passa-banda vocal + calibração (2s) + isMobileDevice + releaseMicPermissionProbe
│   │   ├── speechService.js   # Wrapper Web Speech API pt-BR (interim/continuous, restart limpo, watchdog anti-travamento, formatSpeechErrorMessage)
│   │   └── wsSttClient.js     # Cliente WebSocket STT local com reconexão automática
│   └── ui/
│       ├── dom.js             # Helpers seguros de escape HTML (esc) e formatação de hora
│       ├── micUi.js           # Ícones SVG do microfone (off/listening/denied), permissão, ajuda e getLastWords
│       ├── splashScreen.js    # Tela de carregamento inicial (card central AS) + createBootController (/api/health retry 1.5s, offline/25s local)
│       ├── operatorView.js    # Tela simplificada (busca, Setlist, cards editáveis/duplicáveis/arrastáveis) + modal Configurações (⚙️)
│       ├── projectionView.js  # Modos Teleprompter (padrão) e Slides + mic sem conflito getUserMedia + dock inferior responsivo
│       └── modals.js          # Importador (+ busca online com prévia) e Editor com Ordem de Execução (auto-normalizado)
└── tests/
    ├── matcher.test.js        # Testes unitários do motor de decisão fuzzy + debounce/histerese
    ├── lyricsParser.test.js   # Testes unitários do parser, divisão 2–4 linhas e round-trip
    ├── newFeatures.test.js    # Testes de busca, setlist, ordem de execução, calibração e detecção de IP LAN
    ├── teleprompterAndCommands.test.js # Testes de matchLine, repetição de refrão, stageCommands e getLastWords
    ├── androidVoiceAndCards.test.js    # Testes de isMobileDevice, releaseMicPermissionProbe e WebSpeechService
    └── bootSplashAndCors.test.js       # Testes de apiConfig, createBootController e CORS nas rotas /api/*
```

## 4. Regras de Negócio Travadas
1. **Janela local estrita no `matchSlide`:** Avalia exclusivamente `current` (atual), `next` (`currentIndex + 1`) e `chorus` (refrão principal distinto de atual/próximo, priorizando o próximo refrão à frente). Nunca salta para pontes ou versos distantes fora da janela.
2. **Prevenção de saltos falsos:**
   - Modo `MANUAL` sempre retorna `action: 'ignore'` (`MANUAL_MODE`).
   - Trechos curtos (`< minWords` ou `< minChars`) são ignorados (`TRANSCRIPT_TOO_SHORT`).
   - Cooldown pós-troca (`cooldownMs`) bloqueia novo avanço logo após transição (`COOLDOWN_ACTIVE`).
   - Avaliação de `currentScore >= bestChallenger.score` ocorre **antes** de `BELOW_THRESHOLD` para explicabilidade clara no Log de Decisão (`CURRENT_BEST`).
   - Transcrições parciais exigem `confirmHits` consecutivos dentro de `debounceWindowMs` (`PENDING_CONFIRMATION`) e margem mínima `hysteresisMargin` sobre o slide atual.
   - Transcrição `isFinal` com pontuação `>= highConfidenceFinal` pode avançar direto (`HIGH_CONFIDENCE_FINAL`).
3. **Atalhos globais do operador** (desativados dentro de campos de texto e modais; **customizáveis para pedal USB / passador Bluetooth** e salvos em `localStorage`):
   - `←` / `↑` / `PageUp`: slide anterior (`prev`)
   - `→` / `↓` / `Espaço` / `PageDown`: próximo slide (`next`)
   - `Home` / `End`: primeiro / último slide
   - `A`: alternar `AUTO / MANUAL` (`mode`)
   - `C`: salto direto ao refrão (`chorus`)
   - `B`: toggle Blackout / Limpar tela (`blackout`)
   - `M`: ativar / parar microfone (`mic`)
   - `Z`: desfazer último avanço automático (`undo`)
   - `N`: próxima música no Repertório do Dia (`nextSong`)
4. **Endpoints HTTP/HTTPS (zero dependências em `server.mjs`):**
   - `GET /api/health` → `{ ok, host, port, httpsPort, httpsEnabled, sseClients, lanIps }`
   - `GET /api/lyrics/search?q=...` → consulta em paralelo `api.lyrics.ovh/suggest` (ótimo para trechos em pt-BR/gospel como `"Como Maria"`) + `lrclib.net/api/search`, mescla/deduplica, usa cache em memória (10 min) e diferencia `200` (vazio) de `502` (offline/timeout/rede).
   - `GET /api/lyrics/get?title=...&titleShort=...&artist=...` → multi-estratégia: `lrclib.net/api/get` → `lrclib.net/api/search` (pontuando título base + artista) → fallback `api.lyrics.ovh/v1`. Diferencia `404` (não encontrada) de `502` (sem conexão).
   - `GET /api/sync/stream` → stream SSE (`text/event-stream`) com estado inicial imediato e ping a cada `15s`.
   - `POST /api/sync` → broadcast em tempo real para todos os clientes SSE conectados (`STATE_UPDATE`, `REQUEST_STATE`, `HEARTBEAT`).
   - `GET /api/sync/state` → consulta o último estado retido em memória.
5. **Microfone móvel via Wi-Fi:** Em HTTP fora de `localhost`, navegadores móveis bloqueiam `getUserMedia`. Use a URL HTTPS local automática (`https://<IP_LAN>:5443/`) e aceite o aviso do certificado autoassinado na primeira visita (`Avançado` → `Continuar`).
6. **Separação inteligente de estrofes/refrão e divisão de blocos gigantes:**
   - Em `server.mjs` (`segmentSyncedLyrics`), quando o `lrclib.net` retorna `plainLyrics` sem linhas em branco e há `syncedLyrics`, o proxy insere quebras de estrofe (`\n\n`) automaticamente em pausas musicais naturais (limiar adaptativo a partir da mediana de intervalo entre linhas, `>= 3.0s`) ou quando uma sequência de abertura de estrofe/refrão se repete (sem quebrar no meio de blocos).
   - Em `lyricsParser.js`, estrofes e refrões naturais de **até 7 linhas** (`MAX_NATURAL_BLOCK_LINES = 7`) permanecem inteiros no mesmo bloco/card (evitando fatiar refrões de 5–6 linhas no meio). O corte automático em slides de **2–4 linhas** (`splitLinesIntoSlideChunks`) é aplicado apenas quando um bloco ultrapassa 7 linhas sem pausa, rebalanceando `[4, 1] -> [3, 2]`.
   - `parseLyricsToBlocks` também detecta refrão automaticamente por abertura de 2 linhas repetida `>= 3×` (quando não há `[Refrão]` explícito nem duplicata exata).
   - `normalizeSongBlocks` é aplicado automaticamente em `loadSongs()`, `loadSyncSnapshot()`, seleção de música, importação e salvamento no Editor.
7. **Projeção Teleprompter + Slides (v3) + Karaokê por Voz (v0.8.0) + Salto de Bloco/Estrofe (v0.9.0):**
   - `PROJECTION_SETTINGS_VERSION = 3` migra configurações v1/v2 e mantém `karaokeHighlight: true` (ligado por padrão em **Configurações ⚙️**, persistido no `localStorage`).
   - **Tema 2 cores (v0.9.2):** Claro padrão (branco `#FFFFFF` / cards `#FFFFFF` / texto e ícones preto `#000000`) e Escuro P&B (`#000000` fundo / `#0D0D0D` cards / `#FFFFFF` texto), persistido em `localStorage` (`autoslide-vocal:v1:theme`) e sincronizado via `syncChannel`. Blackout força `#000000` absoluto.
   - No modo **Slides (Igreja)**: container `100dvw` × `100dvh` sem `max-width` residual; `fitTextToContainer` é reagendado com burst duplo (`requestAnimationFrame` + `180ms` + `350ms`) em `resize`, `orientationchange`, `fullscreenchange`, `visualViewport` e troca de slide para evitar encolhimento durante a rotação do celular.
   - No modo **Rolagem (Teleprompter)**: letra completa agrupada por bloco lógico (`V1`, `C1`, ...), linha ativa no terço superior/central (~34%) com **Efeito Karaokê palavra a palavra** (`<span class="tp-word">` preservando espaços/pontuação, **amarelo de alto contraste** em ambos os temas — marca-texto `#FDE047` com texto preto `#000000` no claro e amarelo `#FACC15` com brilho suave no escuro — avanço monotônico via `computeKaraokeWordIndex`, reset ao mudar de linha e aceleração da transição ao atingir `>= 85%` + última palavra). Escala ajustada por `--tp-font-scale` (`60%–150%` via `A-`/`A+`).
   - **Blindagem contra ruído e salto espontâneo de bloco (`matchLine` v4 / `LINE_MATCHER_VERSION = 4`):** janela deslizante das últimas `10` palavras (`extractTranscriptTail`), pontuação priorizando **recall de palavras-chave** com proteção contra stopwords curtas, janela `+1` até `+4` (`+1/+2` resposta rápida `confirmHits=1`, `cooldown=400ms`; `+3/+4` auto-recuperação exigindo cobertura/confiança e `>= 2` palavras-chave) **e** monitoramento da primeira linha de cada bloco/estrofe lógico da música (incluindo linha 0 e início do bloco atual). Com confiança `>= 0.74`, cobertura `>= 0.65` e `>= 2` palavras-chave, o Teleprompter pula/volta automaticamente em 1 hit (mesmo em `interim`), emitindo `MATCH_BLOCK_REPEAT` ou `MATCH_BLOCK_JUMP`.
   - **Watchdog silencioso (`speechService.js`):** reinicia instância limpa (`abort()` → nova instância) sem erro visível se `interim` ultrapassar `22` palavras sem finalizar ou se ficar `> 6000ms` sem nenhum `onresult`. Pílula `.proj-transcript-peek` exibe apenas as últimas 4 palavras limpas.
   - **Wake Lock API + PWA + Cloud Deploy (v0.9.0) + Splash Screen / Front-End Estático & CORS (v0.9.1):**
     - `navigator.wakeLock.request('screen')` ativo automaticamente na Projeção (com re-aquisição em `visibilitychange`); `manifest.webmanifest`, ícones `AS` (`icon.svg`, `icon-192.png`, `icon-512.png`) e `sw.js` pass-through (ignorando `/api/*` e chamadas cross-origin) para instalação no Android Chrome; `server.mjs` respeita `process.env.PORT` sem gerar `.certs/` em nuvem (`RENDER`/cloud) + `render.yaml` na raiz.
     - **Splash screen de carregamento inicial (`index.html`, `styles.css`, `src/ui/splashScreen.js`):** card central branco/elevado sobre fundo `#FFFFFF` (claro) ou `#000000` (escuro), logo quadrada arredondada **`AS`**, título **"AutoSlide Vocal"**, subtítulo **"Preparando o louvor..."**, barra animada suave e texto **"Iniciando servidor • leva só alguns segundos"**. Verifica `GET /api/health` com retry automático a cada `1.5s`, faz fade-out suave em `200 OK` e permite entrar no modo local (botão opcional após `4s` ou automático se offline / timeout > `25s`).
     - **Front-end estático + backend no Render (`config.js`, `src/services/apiConfig.js`, `server.mjs`):** `window.__AUTOSLIDE_API_BASE__` (padrão `""` para mesma origem) é aplicado em `/api/health`, `/api/lyrics/*` e `/api/sync*` via `buildApiUrl()`. Todas as rotas `/api/*` do `server.mjs` respondem com `Access-Control-Allow-Origin: *` e `OPTIONS` → `204`.
8. **Comandos de palco / ministração (`stageCommands.js`):**
   - Executados **antes** do matcher normal quando `stageCommandsEnabled !== false` (ligado por padrão em Configurações > Áudio & Voz), com cooldown anti-disparo duplo (`2200ms`).
   - Suporta: **repetir bloco atual** (`"cante isso mais uma vez"`, `"mais uma vez"`, `"canta de novo"`, `"repete"` → início do bloco lógico atual, mesmo se splitado em `V2`/`V2.2`), **ir para refrão** (`"volta pro refrão"`, `"canta o refrão"`, `"refrão de novo"`), **pular por frase falada** (`"diga isso [trecho]"`, `"declare [trecho]"`, `"cante [trecho]"` com busca fuzzy global) e **voltar ao início** (`"do começo"`, `"volta do início"`).
9. **Clique único na busca (Operador):**
   - Tocar em qualquer ponto do card nos resultados (local ou online) executa automaticamente: baixar/salvar (se online), adicionar ao **Repertório do Dia** (se ainda não estiver) e abrir a música no palco. O botão `+ Setlist` permanece como ação secundária sem trocar a música atual.
10. **Microfone auto-ativado na Projeção + sync bidirecional:**
    - Se `micActive` já estiver ligado no Operador (ou ativado pelo botão na Projeção), a Projeção inicia a escuta real (`Web Speech API pt-BR` + `stageCommands` + `matchLine`/`matchSlide`), exibe as últimas 3–4 palavras ouvidas no canto inferior e sincroniza saltos de volta ao Operador via `syncChannel` (`source: 'projection'`, sem eco).
11. **Regra crítica Android / Microfone (`SpeechRecognition` × `getUserMedia`):**
   - Sempre que `SpeechRecognition` (`web_speech`) estiver ativo (no Operador ou na Projeção), **NÃO manter `getUserMedia` (`AudioMeterService`) aberto simultaneamente**. Valida-se permissão via `releaseMicPermissionProbe()` (encerrando os tracks imediatamente) antes de `recognition.start()`. A calibração de silêncio (2s) pausa temporariamente o `SpeechRecognition`, abre `getUserMedia` apenas durante a medição e fecha os tracks no `finally`.
   - Erros reais do `SpeechRecognition` (`no-speech`, `network`, `audio-capture`, `not-allowed`, etc.) nunca são engolidos silenciosamente — são exibidos imediatamente na pílula `.proj-transcript-peek` e no indicador `.operator-mic-live`.
12. **Protocolo obrigatório de governança:**
   - Sempre ler `CONTEXT.md`, `HANDOFF.md` e `DOSSIE.md` antes de implementar qualquer novo prompt.
   - Atualizar os três documentos ao final de cada prompt executado.
   - Sempre incluir a seção `Sugestões extras / Oportunidades de melhoria`.
13. **Fluxo contínuo Git / Render (autorizado pelo usuário):**
   - Repositório oficial: `https://github.com/jorge-studios-engine/autoslide-vocal.git` (branch `main`, deploy automático no Render em `https://autoslide-te8e.onrender.com/`).
   - Após cada mudança verificada, realizar automaticamente `git commit` e `git push origin main` (usando a conta `jorge-studios-engine` via `gh auth switch` e restaurando `jorgecesar` em seguida) para manter a produção sempre atualizada.
