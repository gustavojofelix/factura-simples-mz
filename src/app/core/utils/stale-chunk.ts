import { NavigationError } from '@angular/router';

/**
 * Depois de uma nova publicação, os ficheiros (chunks) da versão anterior deixam
 * de existir no servidor. Um separador que ficou aberto com a versão antiga
 * falha ao abrir a página seguinte ("Failed to fetch dynamically imported
 * module"). Nesse caso recarrega-se a aplicação já na página pedida, para
 * buscar a versão nova. No máximo uma vez por minuto, para nunca entrar em ciclo.
 */
const CHUNK_RELOAD_KEY = 'ispc-chunk-reload-at';

export function reloadOnStaleChunk(error: NavigationError): void {
  const message = String((error.error as { message?: string } | undefined)?.message ?? error.error ?? '');
  if (!/dynamically imported module|importing a module script failed|module script|ChunkLoadError/i.test(message)) return;
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    return;
  }
  window.location.hash = `#${error.url}`;
  window.location.reload();
}
