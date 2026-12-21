import { closeSync, constants, cpSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './store.ts';

/** Marca gravada nos arquivos gerenciados para desinstalação segura. */
export const MANAGED_MARKER = '// managed-by: commandcode-router';
/** Arquivo-sentinela criado no modo cópia (`--copy`). */
export const COPY_MARKER_FILE = '.ccr-managed';
/** Nome do diretório quando o plugin é instalado por cópia. */
export const COPY_DIR_NAME = 'commandcode-router';

/** Opções de {@link installPlugin}. */
export interface InstallOptions {
  /** Raiz do repositório de origem. */
  readonly repoRoot: string;
  /** Diretório de configuração do OpenCode (ex.: `~/.config/opencode`). */
  readonly configDir: string;
  /** Se `true`, copia `src/`, `data/quality-manual.json` e `package.json` para `plugins/commandcode-router`. */
  readonly copy?: boolean;
  /** Se `true`, cria também o loader do plugin TUI (`plugins/ccr-tui.ts`). */
  readonly includeTui?: boolean;
  /** Se `true`, apenas relata o que faria sem escrever em disco. */
  readonly dryRun?: boolean;
}

/** Resultado de instalação ou desinstalação. */
export interface InstallResult {
  /** Passos executados ou planejados. */
  readonly actions: readonly string[];
  /** Caminhos criados/atualizados ou removidos. */
  readonly paths: readonly string[];
}

const loaderContent = (target: string): string =>
  `${MANAGED_MARKER}\nexport { default } from ${JSON.stringify(target)};\n`;

const readIfRegular = (path: string): string | undefined => {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) return undefined;
      return readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
};

const isManagedFile = (path: string): boolean => {
  const text = readIfRegular(path);
  return text !== undefined && text.startsWith(MANAGED_MARKER);
};

const isSymlink = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * Instala o plugin (e opcionalmente o plugin TUI) em `<configDir>/plugins/`.
 *
 * Arquivos existentes sem {@link MANAGED_MARKER} ganham backup `.bak` antes da sobrescrita.
 * Symlinks nos caminhos de destino são recusados.
 *
 * @param opts - Parâmetros de instalação.
 * @returns Ações executadas/planejadas e caminhos afetados.
 * @throws {Error} Se algum destino for um link simbólico.
 */
export function installPlugin(opts: InstallOptions): InstallResult {
  const pluginsDir = join(opts.configDir, 'plugins');
  if (isSymlink(pluginsDir)) throw new Error(`diretório recusado (symlink): ${pluginsDir}`);
  const dryRun = opts.dryRun === true;
  const copy = opts.copy === true;
  const actions: string[] = [];
  const paths: string[] = [];

  const useDist = !existsSync(join(opts.repoRoot, 'src')) && existsSync(join(opts.repoRoot, 'dist'));
  const codeDir = useDist ? 'dist' : 'src';
  const ext = useDist ? 'js' : 'ts';

  const targetRoot = copy ? join(pluginsDir, COPY_DIR_NAME) : opts.repoRoot;
  if (copy) {
    if (isSymlink(targetRoot)) throw new Error(`destino recusado (symlink): ${targetRoot}`);
    if (existsSync(targetRoot) && !isManagedFile(join(targetRoot, COPY_MARKER_FILE))) {
      throw new Error(`destino existente não gerenciado: ${targetRoot}`);
    }
    actions.push(`copiar plugin para ${targetRoot}`);
    paths.push(targetRoot);
    if (!dryRun) {
      mkdirSync(pluginsDir, { recursive: true });
      mkdirSync(targetRoot, { recursive: true });
      cpSync(join(opts.repoRoot, codeDir), join(targetRoot, codeDir), { recursive: true, verbatimSymlinks: true });
      mkdirSync(join(targetRoot, 'data'), { recursive: true });
      cpSync(join(opts.repoRoot, 'data', 'quality-manual.json'), join(targetRoot, 'data', 'quality-manual.json'));
      cpSync(join(opts.repoRoot, 'package.json'), join(targetRoot, 'package.json'));
      writeFileAtomic(join(targetRoot, COPY_MARKER_FILE), `${MANAGED_MARKER}\n`);
    }
  }

  const writeLoader = (fileName: string, entryRel: string): void => {
    const dest = join(pluginsDir, fileName);
    if (isSymlink(dest)) throw new Error(`destino recusado (symlink): ${dest}`);
    const existing = readIfRegular(dest);
    if (existing !== undefined && !existing.startsWith(MANAGED_MARKER)) {
      const backup = `${dest}.bak`;
      if (isSymlink(backup)) throw new Error(`destino de backup recusado (symlink): ${backup}`);
      actions.push(`backup de ${dest} em ${backup}`);
      if (!dryRun) writeFileAtomic(backup, existing);
    }
    actions.push(`escrever ${dest}`);
    paths.push(dest);
    if (!dryRun) {
      mkdirSync(pluginsDir, { recursive: true });
      writeFileAtomic(dest, loaderContent(join(targetRoot, entryRel)));
    }
  };

  writeLoader('ccr.ts', join(codeDir, 'plugin', `index.${ext}`));
  if (opts.includeTui === true) writeLoader('ccr-tui.ts', join(codeDir, 'plugin', `tui.${ext}`));

  return { actions, paths };
}

/**
 * Remove apenas loaders e diretório copiado gerenciados por este projeto.
 *
 * @param opts - Diretório de configuração e flag de simulação.
 * @returns Ações executadas/planejadas e caminhos removidos.
 */
export function uninstallPlugin(opts: { readonly configDir: string; readonly dryRun?: boolean }): InstallResult {
  const pluginsDir = join(opts.configDir, 'plugins');
  if (isSymlink(pluginsDir)) throw new Error(`diretório recusado (symlink): ${pluginsDir}`);
  const dryRun = opts.dryRun === true;
  const actions: string[] = [];
  const paths: string[] = [];

  for (const name of ['ccr.ts', 'ccr-tui.ts']) {
    const file = join(pluginsDir, name);
    if (isManagedFile(file)) {
      actions.push(`remover ${file}`);
      paths.push(file);
      if (!dryRun) rmSync(file, { force: true });
    }
  }

  const copyDir = join(pluginsDir, COPY_DIR_NAME);
  if (existsSync(copyDir) && !isSymlink(copyDir) && isManagedFile(join(copyDir, COPY_MARKER_FILE))) {
    actions.push(`remover ${copyDir}`);
    paths.push(copyDir);
    if (!dryRun) rmSync(copyDir, { recursive: true, force: true });
  }

  return { actions, paths };
}
