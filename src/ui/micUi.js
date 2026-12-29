/**
 * Ícones SVG e utilitários de permissão de microfone compartilhados entre
 * Operador e Projeção.
 */

export function isInsecureLanContext() {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  return !window.isSecureContext && !isLocal;
}

export function getSuggestedHttpsUrl(httpsPort = 5443) {
  if (typeof window === 'undefined') return '';
  if (window.location.protocol === 'https:') return window.location.href;
  const host = window.location.hostname;
  return `https://${host}:${httpsPort}${window.location.pathname}${window.location.search}`;
}

/**
 * Renderiza ícone SVG claro para os 3 estados do microfone:
 * - 'off': mudo / desligado (cortado)
 * - 'listening': ouvindo / ativo
 * - 'denied': permissão negada / bloqueado
 */
export function renderMicIconSvg(state = 'off', size = 22) {
  if (state === 'listening') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" fill="currentColor" fill-opacity="0.25"></rect>
      <path d="M5 10v1a7 7 0 0 0 14 0v-1"></path>
      <line x1="12" y1="18" x2="12" y2="22"></line>
      <line x1="8" y1="22" x2="16" y2="22"></line>
    </svg>`;
  }

  if (state === 'denied') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="2" y1="2" x2="22" y2="22"></line>
      <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-1"></path>
      <path d="M5 10v1a7 7 0 0 0 12 5"></path>
      <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"></path>
      <path d="M9 9v3a3 3 0 0 0 5.12 2.12"></path>
      <line x1="12" y1="18" x2="12" y2="22"></line>
      <line x1="8" y1="22" x2="16" y2="22"></line>
    </svg>`;
  }

  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <line x1="3" y1="3" x2="21" y2="21"></line>
    <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6"></path>
    <path d="M17 16.95A7 7 0 0 1 5 12v-1m14 0v1a7 7 0 0 1-.11 1.23"></path>
    <line x1="12" y1="18" x2="12" y2="22"></line>
    <line x1="8" y1="22" x2="16" y2="22"></line>
  </svg>`;
}

export async function queryMicPermissionState() {
  if (isInsecureLanContext()) return 'insecure';
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
  try {
    if (!navigator.permissions?.query) return 'unknown';
    const status = await navigator.permissions.query({ name: 'microphone' });
    return status.state || 'unknown';
  } catch {
    return 'unknown';
  }
}

export function getLastWords(text, count = 4) {
  const words = String(text ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '';
  return words.slice(-Math.max(1, count)).join(' ');
}

export function classifyMicError(err) {
  const errName = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
  const errMsg = err instanceof Error ? err.message : String(err ?? '');
  const lower = errMsg.toLowerCase();

  if (isInsecureLanContext() || (!navigator.mediaDevices?.getUserMedia && window.location.protocol === 'http:')) {
    return {
      state: 'denied',
      title: 'Microfone bloqueado no HTTP',
      message:
        'No celular via Wi-Fi, o navegador exige HTTPS para liberar o microfone. Abra a versão segura abaixo e aceite o aviso do certificado local.',
      httpsUrl: getSuggestedHttpsUrl(5443),
    };
  }

  if (
    errName === 'NotAllowedError' ||
    errName === 'PermissionDeniedError' ||
    lower.includes('denied') ||
    lower.includes('negada') ||
    lower.includes('not-allowed')
  ) {
    return {
      state: 'denied',
      title: 'Permissão de microfone negada',
      message:
        'Toque no ícone de cadeado (ou ajustes) ao lado do endereço do site → Permissões → Microfone → Permitir. Depois toque em "Tentar novamente".',
      httpsUrl: '',
    };
  }

  if (errName === 'NotFoundError' || lower.includes('device not found')) {
    return {
      state: 'denied',
      title: 'Microfone não encontrado',
      message:
        'Nenhum microfone ativo foi detectado neste aparelho. Verifique se o fone/microfone está conectado e tente novamente.',
      httpsUrl: '',
    };
  }

  return {
    state: 'denied',
    title: 'Erro ao ativar microfone',
    message: errMsg || 'Não foi possível abrir o microfone agora. Tente novamente.',
    httpsUrl: '',
  };
}
