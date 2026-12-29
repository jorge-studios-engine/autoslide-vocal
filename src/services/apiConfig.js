export function normalizeApiBase(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export function getApiBaseUrl(globalObj = globalThis) {
  if (!globalObj || typeof globalObj !== 'object') return '';
  const fromWindow =
    typeof globalObj.__AUTOSLIDE_API_BASE__ === 'string'
      ? globalObj.__AUTOSLIDE_API_BASE__
      : typeof globalObj.API_BASE_URL === 'string'
        ? globalObj.API_BASE_URL
        : '';
  return normalizeApiBase(fromWindow);
}

export function buildApiUrl(path, baseUrl = getApiBaseUrl()) {
  const cleanPath = String(path || '');
  const normalizedPath = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
  const base = normalizeApiBase(baseUrl);
  return base ? `${base}${normalizedPath}` : normalizedPath;
}
