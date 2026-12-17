/**
 * Confere o `package-lock.json` contra três riscos de cadeia de suprimentos, sem rede:
 *
 * 1. pacote com script de instalação (`preinstall`/`install`/`postinstall`) que não está na lista autorizada;
 * 2. pacote que não vem do registro oficial do npm (dependência por git, URL ou caminho);
 * 3. pacote sem hash de integridade.
 *
 * A esteira instala sempre com `npm ci --ignore-scripts`, então um script de instalação novo nunca roda
 * na CI, mas ele roda na máquina de quem instala sem a flag. Por isso qualquer novo exige revisão.
 *
 * Uso: `node scripts/check-lockfile.ts [caminho/do/package-lock.json]`
 */
import { readFileSync } from 'node:fs';

/**
 * Pacotes autorizados a ter script de instalação. `fsevents` é opcional, só macOS, e entra por
 * `chokidar`/`vite` (cadeia de desenvolvimento); o script dele só compila um módulo nativo.
 */
export const COM_SCRIPT_AUTORIZADO: ReadonlySet<string> = new Set(['fsevents']);

const REGISTRO = 'https://registry.npmjs.org/';

/** Um problema encontrado no lockfile. */
export interface Problema {
  readonly pacote: string;
  readonly motivo: string;
}

interface Entrada {
  readonly hasInstallScript?: boolean;
  readonly resolved?: string;
  readonly integrity?: string;
  readonly link?: boolean;
}

/**
 * Analisa o conteúdo de um `package-lock.json`.
 *
 * @param lock objeto já lido do arquivo.
 * @returns lista de problemas; vazia quando está tudo dentro da política.
 */
export function verificarLockfile(lock: unknown): Problema[] {
  const pacotes = (lock as { packages?: Record<string, Entrada> }).packages ?? {};
  const problemas: Problema[] = [];
  for (const [caminho, info] of Object.entries(pacotes)) {
    if (caminho === '' || info.link === true) continue;
    const nome = caminho.replace(/^.*node_modules\//, '');
    if (info.hasInstallScript === true && !COM_SCRIPT_AUTORIZADO.has(nome)) {
      problemas.push({ pacote: nome, motivo: 'tem script de instalação e não está autorizado' });
    }
    if (info.resolved === undefined || !info.resolved.startsWith(REGISTRO)) {
      problemas.push({ pacote: nome, motivo: `não vem do registro oficial (${info.resolved ?? 'sem "resolved"'})` });
    }
    if (info.integrity === undefined || info.integrity === '') {
      problemas.push({ pacote: nome, motivo: 'sem hash de integridade' });
    }
  }
  return problemas;
}

if (import.meta.main) {
  const arquivo = process.argv[2] ?? 'package-lock.json';
  const problemas = verificarLockfile(JSON.parse(readFileSync(arquivo, 'utf8')) as unknown);
  if (problemas.length > 0) {
    for (const p of problemas) process.stderr.write(`${p.pacote}: ${p.motivo}\n`);
    process.exit(1);
  }
  process.stdout.write('Lockfile dentro da política: registro oficial, integridade presente, scripts de instalação autorizados.\n');
}
