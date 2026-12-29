import {
  BLOCK_TYPE_META,
  blocksToEditableText,
  createSongBlock,
  expandBlocksByOrder,
  extractUniqueBlocks,
  formatExecutionOrder,
  getExecutionOrder,
  normalizeSongBlocks,
  parseExecutionOrder,
  parseLyricsToBlocks,
} from '../engine/lyricsParser.js';
import { normalizePtBr } from '../engine/textNormalize.js';
import { buildApiUrl } from '../services/apiConfig.js';
import { esc } from './dom.js';

const BLOCK_TYPES = ['verse', 'chorus', 'pre_chorus', 'bridge', 'intro', 'outro', 'tag'];

export function openImporterModal({
  container,
  autoDetectChorusDefault,
  allSongs,
  initialOnlineQuery = '',
  onImportSong,
  onReplaceLibrary,
}) {
  let title = '';
  let artist = '';
  let songKey = '';
  let rawText = '';
  let autoDetectChorus = autoDetectChorusDefault;
  let addToSetlist = true;
  let feedback = '';
  let feedbackKind = 'info';

  let onlineQuery = initialOnlineQuery;
  let onlineLoading = false;
  let onlineError = '';
  let onlineResults = [];

  const close = () => {
    container.innerHTML = '';
  };

  const setFeedback = (msg, kind = 'info') => {
    feedback = msg;
    feedbackKind = kind;
    const fbEl = container.querySelector('[data-feedback]');
    if (fbEl) {
      fbEl.textContent = feedback;
      fbEl.className = `inline-alert ${feedbackKind === 'error' ? 'error' : ''}`;
      fbEl.style.display = feedback ? 'block' : 'none';
    }
  };

  const updatePreview = () => {
    const blocks = parseLyricsToBlocks(rawText, { autoDetectChorus });
    const countEl = container.querySelector('[data-preview-count]');
    const listEl = container.querySelector('[data-preview-list]');
    const saveBtn = container.querySelector('[data-action="save"]');
    const orderEl = container.querySelector('[data-preview-order]');
    if (countEl) countEl.textContent = String(blocks.length);
    if (saveBtn) saveBtn.disabled = blocks.length === 0;
    if (orderEl) {
      const order = getExecutionOrder(blocks);
      orderEl.textContent = order.length ? `Ordem: ${formatExecutionOrder(order)}` : '';
    }
    if (listEl) {
      listEl.innerHTML =
        blocks.length === 0
          ? '<div class="empty-state">Cole a letra, carregue um arquivo ou busque online acima para conferir os blocos.</div>'
          : blocks
              .map(
                (b) => `
                  <div class="preview-block type-${esc(b.type)}">
                    <div class="preview-block-head">
                      <span class="block-code type-${esc(b.type)}">${esc(b.code)}</span>
                      <span>${esc(BLOCK_TYPE_META[b.type]?.label ?? b.type)}</span>
                    </div>
                    <p>${esc(b.text)}</p>
                  </div>
                `,
              )
              .join('');
    }
  };

  const renderOnlineResults = () => {
    const box = container.querySelector('[data-online-results]');
    if (!box) return;
    if (onlineLoading) {
      box.innerHTML = '<div class="online-status">Buscando letras online...</div>';
      return;
    }
    if (onlineError) {
      box.innerHTML = `<div class="online-status error">${esc(onlineError)}</div>`;
      return;
    }
    if (onlineResults.length === 0) {
      box.innerHTML = '';
      return;
    }

    box.innerHTML = `
      <div class="online-results-list">
        ${onlineResults
          .map(
            (item, idx) => `
              <button type="button" class="online-result-item" data-online-idx="${idx}">
                <div class="online-result-main">
                  <strong>${esc(item.title)}</strong>
                  <span>${esc(item.artist || 'Artista desconhecido')}${item.album ? ` · ${esc(item.album)}` : ''}</span>
                </div>
                <span class="online-result-snippet">${esc(item.snippet)}</span>
              </button>
            `,
          )
          .join('')}
      </div>
    `;

    box.querySelectorAll('[data-online-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.getAttribute('data-online-idx'));
        const item = onlineResults[idx];
        if (!item) return;

        let lyrics = item.rawLyrics;
        if (!lyrics) {
          try {
            const resp = await fetch(
              buildApiUrl(
                `/api/lyrics/get?title=${encodeURIComponent(item.title)}&artist=${encodeURIComponent(item.artist)}`,
              ),
            );
            const data = await resp.json();
            if (data?.ok && data.song?.rawLyrics) {
              lyrics = data.song.rawLyrics;
            }
          } catch {
            // degrada graciosamente
          }
        }

        if (!lyrics) {
          setFeedback('Não foi possível baixar o texto completo desta letra.', 'error');
          return;
        }

        title = item.title;
        artist = item.artist;
        rawText = lyrics;

        const titleEl = container.querySelector('[data-input="title"]');
        const artistEl = container.querySelector('[data-input="artist"]');
        const rawEl = container.querySelector('[data-input="raw"]');
        if (titleEl) titleEl.value = title;
        if (artistEl) artistEl.value = artist;
        if (rawEl) rawEl.value = rawText;

        setFeedback(
          `Prévia carregada de ${item.source || 'busca online'}: revise os blocos à direita antes de salvar no cache local.`,
        );
        updatePreview();
      });
    });
  };

  const runOnlineSearch = async () => {
    const q = onlineQuery.trim();
    if (q.length < 2) {
      onlineError = 'Digite pelo menos 2 caracteres para buscar letras online.';
      onlineResults = [];
      renderOnlineResults();
      return;
    }

    onlineLoading = true;
    onlineError = '';
    onlineResults = [];
    renderOnlineResults();

    try {
      const resp = await fetch(buildApiUrl(`/api/lyrics/search?q=${encodeURIComponent(q)}`));
      const data = await resp.json();
      if (!resp.ok || !data?.ok) {
        onlineError =
          data?.error || 'Busca online indisponível no momento. Você ainda pode colar ou importar manualmente.';
        onlineResults = [];
      } else if (!Array.isArray(data.results) || data.results.length === 0) {
        onlineError = `Nenhuma letra encontrada online para "${q}".`;
        onlineResults = [];
      } else {
        onlineResults = data.results;
      }
    } catch {
      onlineError =
        'Falha ao consultar o proxy local de letras online (offline). A busca local continua funcionando normalmente.';
      onlineResults = [];
    } finally {
      onlineLoading = false;
      renderOnlineResults();
    }
  };

  container.innerHTML = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal-card modal-wide" data-dialog>
        <div class="modal-header">
          <div>
            <h2>Importar ou Buscar Letra</h2>
            <p class="panel-subtitle">
              Busque online sob demanda, carregue .txt/.md/.json ou cole com marcadores [V1], [C1], [P1], [B1].
            </p>
          </div>
          <button type="button" class="btn btn-sm" data-action="close">Fechar</button>
        </div>

        <div class="modal-body importer-stack">
          <div class="online-search-box">
            <div class="online-search-row">
              <input
                type="search"
                data-input="online-query"
                value="${esc(onlineQuery)}"
                placeholder="Buscar letra online (ex.: Creio que Tu és a Cura, Gabriela Rocha)..."
              />
              <button type="button" class="btn btn-primary" data-action="online-search">
                Buscar online
              </button>
            </div>
            <div data-online-results></div>
          </div>

          <div class="importer-grid">
            <div class="importer-left">
              <div class="meta-row">
                <label class="field flex-2">
                  <span>Título</span>
                  <input type="text" data-input="title" placeholder="Ex.: Grande é o Teu Nome" />
                </label>
                <label class="field flex-1">
                  <span>Artista</span>
                  <input type="text" data-input="artist" placeholder="Opcional" />
                </label>
                <label class="field w-short">
                  <span>Tom</span>
                  <input type="text" data-input="key" placeholder="G" />
                </label>
              </div>

              <div class="importer-toolbar">
                <input type="file" accept=".txt,.md,.json" class="sr-only" data-file-input />
                <button type="button" class="btn btn-sm" data-action="pick-file">
                  Carregar .txt / .md / .json
                </button>
                <button type="button" class="btn btn-sm" data-action="export-json">
                  Exportar backup JSON
                </button>
                <label class="checkbox-inline">
                  <input type="checkbox" data-input="autochorus" ${autoDetectChorus ? 'checked' : ''} />
                  <span>Detectar refrão repetido</span>
                </label>
                <label class="checkbox-inline">
                  <input type="checkbox" data-input="add-setlist" ${addToSetlist ? 'checked' : ''} />
                  <span>Adicionar ao Repertório do Dia</span>
                </label>
              </div>

              <textarea
                class="lyrics-textarea"
                data-input="raw"
                rows="12"
                placeholder="[V1]&#10;Primeira linha da estrofe&#10;Segunda linha da estrofe&#10;&#10;[P1]&#10;Linha do pré-refrão&#10;&#10;[C1]&#10;Linha forte do refrão&#10;Segunda linha do refrão"
              ></textarea>

              <div class="inline-alert" data-feedback style="display:none"></div>
            </div>

            <div class="importer-preview">
              <div class="preview-header">
                <strong>Prévia dos Blocos (<span data-preview-count>0</span>)</strong>
                <span class="preview-order mono" data-preview-order></span>
              </div>
              <div class="preview-list" data-preview-list>
                <div class="empty-state">Cole a letra, carregue um arquivo ou busque online acima para conferir os blocos.</div>
              </div>
            </div>
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn" data-action="close">Cancelar</button>
          <button type="button" class="btn btn-primary" data-action="save" disabled>
            Salvar no Cache e Abrir
          </button>
        </div>
      </div>
    </div>
  `;

  container.querySelector('[data-backdrop]')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) close();
  });
  container.querySelectorAll('[data-action="close"]').forEach((btn) => btn.addEventListener('click', close));

  const onlineInput = container.querySelector('[data-input="online-query"]');
  onlineInput?.addEventListener('input', (e) => {
    onlineQuery = e.target.value;
  });
  onlineInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void runOnlineSearch();
    }
  });
  container.querySelector('[data-action="online-search"]')?.addEventListener('click', () => {
    void runOnlineSearch();
  });

  container.querySelector('[data-input="title"]')?.addEventListener('input', (e) => {
    title = e.target.value;
  });
  container.querySelector('[data-input="artist"]')?.addEventListener('input', (e) => {
    artist = e.target.value;
  });
  container.querySelector('[data-input="key"]')?.addEventListener('input', (e) => {
    songKey = e.target.value;
  });
  container.querySelector('[data-input="raw"]')?.addEventListener('input', (e) => {
    rawText = e.target.value;
    updatePreview();
  });
  container.querySelector('[data-input="autochorus"]')?.addEventListener('change', (e) => {
    autoDetectChorus = Boolean(e.target.checked);
    updatePreview();
  });
  container.querySelector('[data-input="add-setlist"]')?.addEventListener('change', (e) => {
    addToSetlist = Boolean(e.target.checked);
  });

  const fileInput = container.querySelector('[data-file-input]');
  container.querySelector('[data-action="pick-file"]')?.addEventListener('click', () => {
    fileInput?.click();
  });

  fileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(content);
        if (Array.isArray(parsed) && parsed.length > 0) {
          onReplaceLibrary(parsed);
          setFeedback(`Backup importado com ${parsed.length} música(s).`);
          updatePreview();
          return;
        }
        setFeedback('Arquivo JSON inválido: esperado um array de músicas.', 'error');
        updatePreview();
        return;
      }

      if (!title) {
        title = file.name.replace(/\.(txt|md|lyrics)$/i, '').trim();
        const titleEl = container.querySelector('[data-input="title"]');
        if (titleEl) titleEl.value = title;
      }
      rawText = content;
      const rawEl = container.querySelector('[data-input="raw"]');
      if (rawEl) rawEl.value = content;
      setFeedback(`Arquivo "${file.name}" carregado para revisão rápida.`);
    } catch {
      setFeedback('Não foi possível ler o arquivo selecionado.', 'error');
    } finally {
      e.target.value = '';
      updatePreview();
    }
  });

  container.querySelector('[data-action="export-json"]')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(allSongs, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `autoslide-repertorio-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  container.querySelector('[data-action="save"]')?.addEventListener('click', () => {
    const blocks = parseLyricsToBlocks(rawText, { autoDetectChorus });
    if (blocks.length === 0) return;
    const now = Date.now();
    onImportSong(
      {
        id: `song-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title: title.trim() || 'Nova Música',
        artist: artist.trim() || undefined,
        key: songKey.trim() || undefined,
        createdAt: now,
        updatedAt: now,
        blocks,
      },
      { addToSetlist },
    );
    close();
  });

  if (initialOnlineQuery.trim().length >= 2) {
    void runOnlineSearch();
  }
}

export function openQuickEditorModal({ container, song, onSave }) {
  let title = song.title;
  let artist = song.artist ?? '';
  let songKey = song.key ?? '';
  let templateBlocks = extractUniqueBlocks(song.blocks).map((b) => ({
    ...b,
    lines: [...b.lines],
  }));
  let executionOrder = getExecutionOrder(song.blocks);
  let mode = 'order'; // 'order' | 'blocks' | 'raw'
  let rawText = blocksToEditableText(song.blocks);
  let orderError = '';

  const buildExpandedBlocks = () => {
    const { blocks, missingCodes } = expandBlocksByOrder(templateBlocks, executionOrder);
    return {
      blocks: blocks.filter((b) => b.text.trim().length > 0),
      missingCodes,
    };
  };

  const close = () => {
    container.innerHTML = '';
  };

  const syncFromRaw = () => {
    const parsed = parseLyricsToBlocks(rawText, { autoDetectChorus: true });
    templateBlocks = extractUniqueBlocks(parsed);
    executionOrder = getExecutionOrder(parsed);
  };

  const getNextCodeForType = (type) => {
    const prefix = BLOCK_TYPE_META[type]?.prefix ?? 'V';
    const existingNums = templateBlocks
      .filter((b) => b.code.startsWith(prefix))
      .map((b) => Number(b.code.slice(prefix.length)) || 0);
    const nextNum = existingNums.length ? Math.max(...existingNums) + 1 : 1;
    return `${prefix}${nextNum}`;
  };

  const render = () => {
    const { blocks: previewExpanded } = buildExpandedBlocks();
    const orderTextValue = formatExecutionOrder(executionOrder);

    let contentHtml = '';

    if (mode === 'order') {
      contentHtml = `
        <div class="order-builder-panel">
          <div class="order-builder-head">
            <div>
              <strong>Ordem de Execução (${executionOrder.length} slides)</strong>
              <span class="panel-subtitle">Repita refrões (ex.: C1) sem reescrever o texto.</span>
            </div>
            <button type="button" class="btn btn-sm" data-action="reset-order">Usar 1× cada</button>
          </div>

          <div class="order-chips-row">
            ${
              executionOrder.length === 0
                ? '<span class="text-muted">Adicione blocos abaixo para montar a sequência.</span>'
                : executionOrder
                    .map((code, idx) => {
                      const tpl = templateBlocks.find((b) => b.code === code);
                      const type = tpl?.type ?? 'verse';
                      return `
                        <span class="order-chip type-${esc(type)}">
                          <strong>${esc(code)}</strong>
                          <button type="button" data-order-remove="${idx}" title="Remover desta posição">×</button>
                        </span>${idx < executionOrder.length - 1 ? '<span class="order-arrow">→</span>' : ''}
                      `;
                    })
                    .join('')
            }
          </div>

          <div class="order-quick-add">
            <span class="hint-text">Clique para adicionar à ordem:</span>
            ${templateBlocks
              .map(
                (b) =>
                  `<button type="button" class="btn btn-sm order-add-btn type-${esc(b.type)}" data-order-append="${esc(b.code)}">+ ${esc(b.code)}</button>`,
              )
              .join('')}
          </div>

          <div class="order-text-row">
            <input
              type="text"
              class="mono"
              data-input="order-text"
              value="${esc(orderTextValue)}"
              placeholder="Ex.: V1 -> C1 -> V2 -> C1 -> P1 -> C1"
            />
            <button type="button" class="btn btn-sm btn-primary" data-action="apply-order-text">Aplicar texto</button>
          </div>
          ${orderError ? `<div class="inline-alert error">${esc(orderError)}</div>` : ''}
        </div>

        <div class="editor-add-bar">
          <span>Criar novo bloco-base:</span>
          ${BLOCK_TYPES.map(
            (t) =>
              `<button type="button" class="btn btn-sm" data-add-type="${t}">+ ${esc(BLOCK_TYPE_META[t].shortLabel)}</button>`,
          ).join('')}
        </div>

        <div class="editor-blocks-list">
          ${templateBlocks
            .map((b, idx) => {
              const usesCount = executionOrder.filter((c) => c === b.code).length;
              return `
                <div class="editor-block-card type-${esc(b.type)}" data-tpl-idx="${idx}">
                  <div class="editor-block-head">
                    <input class="code-input mono" type="text" value="${esc(b.code)}" data-field="code" />
                    <select data-field="type">
                      ${BLOCK_TYPES.map(
                        (t) =>
                          `<option value="${t}" ${b.type === t ? 'selected' : ''}>${esc(BLOCK_TYPE_META[t].label)}</option>`,
                      ).join('')}
                    </select>
                    <span class="hint-text">${usesCount}× na ordem</span>
                    <div class="editor-block-actions">
                      <button type="button" class="btn btn-sm" data-order-append="${esc(b.code)}" title="Repetir este bloco na ordem">+ Repetir</button>
                      <button type="button" class="btn btn-sm btn-danger-ghost" data-del-tpl ${templateBlocks.length <= 1 ? 'disabled' : ''}>Excluir</button>
                    </div>
                  </div>
                  <textarea data-field="text" rows="3">${esc(b.text)}</textarea>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    } else {
      contentHtml = `<textarea class="lyrics-textarea" data-input="raw" rows="18">${esc(rawText)}</textarea>`;
    }

    container.innerHTML = `
      <div class="modal-backdrop" data-backdrop>
        <div class="modal-card modal-wide">
          <div class="modal-header">
            <div>
              <h2>Edição Rápida & Ordem de Execução</h2>
              <p class="panel-subtitle">
                Edite cada bloco uma única vez (ex.: C1) e monte a sequência livremente. Total: ${previewExpanded.length} slide(s).
              </p>
            </div>
            <div class="segmented-mini">
              <button type="button" data-mode="order" class="${mode === 'order' ? 'active' : ''}">Ordem & Blocos</button>
              <button type="button" data-mode="raw" class="${mode === 'raw' ? 'active' : ''}">Texto Livre</button>
            </div>
          </div>

          <div class="modal-body editor-body">
            <div class="meta-row">
              <label class="field flex-2">
                <span>Título</span>
                <input type="text" data-input="title" value="${esc(title)}" />
              </label>
              <label class="field flex-1">
                <span>Artista</span>
                <input type="text" data-input="artist" value="${esc(artist)}" />
              </label>
              <label class="field w-short">
                <span>Tom</span>
                <input type="text" data-input="key" value="${esc(songKey)}" />
              </label>
            </div>
            ${contentHtml}
          </div>

          <div class="modal-footer">
            <button type="button" class="btn" data-action="close">Cancelar</button>
            <button type="button" class="btn btn-primary" data-action="save">Aplicar Alterações</button>
          </div>
        </div>
      </div>
    `;

    container.querySelector('[data-backdrop]')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) close();
    });
    container.querySelector('[data-action="close"]')?.addEventListener('click', close);

    container.querySelector('[data-input="title"]')?.addEventListener('input', (e) => {
      title = e.target.value;
    });
    container.querySelector('[data-input="artist"]')?.addEventListener('input', (e) => {
      artist = e.target.value;
    });
    container.querySelector('[data-input="key"]')?.addEventListener('input', (e) => {
      songKey = e.target.value;
    });

    container.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.getAttribute('data-mode');
        if (nextMode === mode) return;
        if (nextMode === 'raw') {
          rawText = blocksToEditableText(buildExpandedBlocks().blocks);
        } else {
          syncFromRaw();
        }
        mode = nextMode;
        orderError = '';
        render();
      });
    });

    if (mode === 'raw') {
      container.querySelector('[data-input="raw"]')?.addEventListener('input', (e) => {
        rawText = e.target.value;
      });
    } else {
      container.querySelector('[data-action="reset-order"]')?.addEventListener('click', () => {
        executionOrder = templateBlocks.map((b) => b.code);
        orderError = '';
        render();
      });

      container.querySelectorAll('[data-order-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-order-remove'));
          executionOrder.splice(idx, 1);
          orderError = '';
          render();
        });
      });

      container.querySelectorAll('[data-order-append]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const code = btn.getAttribute('data-order-append');
          if (code) {
            executionOrder.push(code);
            orderError = '';
            render();
          }
        });
      });

      const applyOrderText = () => {
        const input = container.querySelector('[data-input="order-text"]');
        const parsed = parseExecutionOrder(input?.value ?? '');
        const validCodes = new Set(templateBlocks.map((b) => b.code));
        const unknown = parsed.filter((c) => !validCodes.has(c));
        const valid = parsed.filter((c) => validCodes.has(c));
        if (valid.length === 0) {
          orderError = `Nenhum código válido encontrado. Disponíveis: ${templateBlocks.map((b) => b.code).join(', ')}.`;
        } else if (unknown.length > 0) {
          executionOrder = valid;
          orderError = `Aplicado ignorando códigos inexistentes: ${[...new Set(unknown)].join(', ')}.`;
        } else {
          executionOrder = valid;
          orderError = '';
        }
        render();
      };
      container.querySelector('[data-action="apply-order-text"]')?.addEventListener('click', applyOrderText);
      container.querySelector('[data-input="order-text"]')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyOrderText();
        }
      });

      container.querySelectorAll('[data-add-type]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const type = btn.getAttribute('data-add-type');
          const code = getNextCodeForType(type);
          templateBlocks.push(createSongBlock(type, 'Nova linha da letra', { code }));
          executionOrder.push(code);
          render();
        });
      });

      container.querySelectorAll('[data-tpl-idx]').forEach((card) => {
        const idx = Number(card.getAttribute('data-tpl-idx'));
        card.querySelector('[data-field="code"]')?.addEventListener('change', (e) => {
          const oldCode = templateBlocks[idx].code;
          const nextCode = e.target.value.trim().toUpperCase().replace(/\s+/g, '') || oldCode;
          if (nextCode === oldCode) return;
          templateBlocks[idx].code = nextCode;
          executionOrder = executionOrder.map((c) => (c === oldCode ? nextCode : c));
          render();
        });
        card.querySelector('[data-field="type"]')?.addEventListener('change', (e) => {
          const nextType = e.target.value;
          templateBlocks[idx].type = nextType;
          templateBlocks[idx].label = BLOCK_TYPE_META[nextType]?.label ?? nextType;
          render();
        });
        card.querySelector('[data-field="text"]')?.addEventListener('input', (e) => {
          const lines = e.target.value
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          templateBlocks[idx].text = lines.join('\n');
          templateBlocks[idx].lines = lines;
          templateBlocks[idx].normalizedText = normalizePtBr(templateBlocks[idx].text);
        });
        card.querySelector('[data-del-tpl]')?.addEventListener('click', () => {
          if (templateBlocks.length <= 1) return;
          const removedCode = templateBlocks[idx].code;
          templateBlocks.splice(idx, 1);
          executionOrder = executionOrder.filter((c) => c !== removedCode);
          if (executionOrder.length === 0 && templateBlocks[0]) {
            executionOrder.push(templateBlocks[0].code);
          }
          render();
        });
      });
    }

    container.querySelector('[data-action="save"]')?.addEventListener('click', () => {
      if (mode === 'raw') {
        syncFromRaw();
      }
      const { blocks: finalBlocks } = buildExpandedBlocks();
      if (finalBlocks.length === 0) return;
      const normalizedSong = normalizeSongBlocks({
        ...song,
        title: title.trim() || song.title,
        artist: artist.trim() || undefined,
        key: songKey.trim() || undefined,
        updatedAt: Date.now(),
        blocks: finalBlocks,
      });
      onSave(normalizedSong);
      close();
    });
  };

  render();
}
