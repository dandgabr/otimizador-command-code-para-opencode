import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COPY_DIR_NAME, COPY_MARKER_FILE, installPlugin, MANAGED_MARKER, uninstallPlugin } from '../../src/adapters/install.ts';

const dirs: string[] = [];
const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ccr-install-'));
  dirs.push(d);
  return d;
};

const makeRepo = (): string => {
  const root = makeDir();
  mkdirSync(join(root, 'src', 'plugin'), { recursive: true });
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'src', 'plugin', 'index.ts'), 'export default {};\n');
  writeFileSync(join(root, 'src', 'plugin', 'tui.ts'), 'export default {};\n');
  writeFileSync(join(root, 'data', 'quality-manual.json'), '{}');
  writeFileSync(join(root, 'package.json'), '{}');
  return root;
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('installPlugin / uninstallPlugin', () => {
  it('simula (--dry-run) sem criar arquivos', () => {
    const repoRoot = makeRepo();
    const configDir = makeDir();
    const res = installPlugin({ repoRoot, configDir, copy: true, includeTui: true, dryRun: true });
    expect(res.actions.length).toBeGreaterThanOrEqual(3);
    expect(existsSync(join(configDir, 'plugins'))).toBe(false);
  });

  it('instala por referência com TUI, faz backup de arquivo não gerenciado e remove só o gerenciado', () => {
    const repoRoot = makeRepo();
    const configDir = makeDir();
    const pluginsDir = join(configDir, 'plugins');
    mkdirSync(pluginsDir, { recursive: true });
    writeFileSync(join(pluginsDir, 'ccr.ts'), 'custom-loader\n');

    installPlugin({ repoRoot, configDir, includeTui: true, dryRun: true });
    expect(existsSync(join(pluginsDir, 'ccr.ts.bak'))).toBe(false);

    installPlugin({ repoRoot, configDir, includeTui: true });
    expect(readFileSync(join(pluginsDir, 'ccr.ts.bak'), 'utf8')).toBe('custom-loader\n');
    expect(readFileSync(join(pluginsDir, 'ccr.ts'), 'utf8')).toContain(MANAGED_MARKER);
    expect(readFileSync(join(pluginsDir, 'ccr-tui.ts'), 'utf8')).toContain('tui.ts');

    // Reinstalação idempotente não gera erro.
    installPlugin({ repoRoot, configDir, includeTui: true });

    // Arquivo não gerenciado fica intacto na desinstalação.
    writeFileSync(join(pluginsDir, 'outro.ts'), 'keep\n');
    expect(uninstallPlugin({ configDir, dryRun: true }).paths).toHaveLength(2);
    expect(existsSync(join(pluginsDir, 'ccr.ts'))).toBe(true);
    uninstallPlugin({ configDir });
    expect(existsSync(join(pluginsDir, 'ccr.ts'))).toBe(false);
    expect(existsSync(join(pluginsDir, 'ccr-tui.ts'))).toBe(false);
    expect(existsSync(join(pluginsDir, 'outro.ts'))).toBe(true);
  });

  it('instala por cópia (--copy) com marcador e desinstala com segurança', () => {
    const repoRoot = makeRepo();
    const configDir = makeDir();
    installPlugin({ repoRoot, configDir, copy: true });
    const copyDir = join(configDir, 'plugins', COPY_DIR_NAME);
    expect(existsSync(join(copyDir, COPY_MARKER_FILE))).toBe(true);
    expect(readFileSync(join(configDir, 'plugins', 'ccr.ts'), 'utf8')).toContain(copyDir);
    expect(uninstallPlugin({ configDir, dryRun: true }).paths).toContain(copyDir);
    expect(existsSync(copyDir)).toBe(true);
    uninstallPlugin({ configDir });
    expect(existsSync(copyDir)).toBe(false);
  });

  it('usa dist/ quando instalado via pacote npm sem pasta src/', () => {
    const pkgRoot = makeDir();
    mkdirSync(join(pkgRoot, 'dist', 'plugin'), { recursive: true });
    mkdirSync(join(pkgRoot, 'data'), { recursive: true });
    writeFileSync(join(pkgRoot, 'dist', 'plugin', 'index.js'), 'export default {};\n');
    writeFileSync(join(pkgRoot, 'dist', 'plugin', 'tui.js'), 'export default {};\n');
    writeFileSync(join(pkgRoot, 'data', 'quality-manual.json'), '{}');
    writeFileSync(join(pkgRoot, 'package.json'), '{}');

    const configDir = makeDir();
    installPlugin({ repoRoot: pkgRoot, configDir, copy: true, includeTui: true });
    const copyDir = join(configDir, 'plugins', COPY_DIR_NAME);
    expect(existsSync(join(copyDir, 'dist', 'plugin', 'index.js'))).toBe(true);
    expect(readFileSync(join(configDir, 'plugins', 'ccr.ts'), 'utf8')).toContain(join('dist', 'plugin', 'index.js'));
    expect(readFileSync(join(configDir, 'plugins', 'ccr-tui.ts'), 'utf8')).toContain(join('dist', 'plugin', 'tui.js'));
  });

  it('recusa symlink no destino e ignora diretório ou arquivo não regular', () => {
    const repoRoot = makeRepo();
    const configDir = makeDir();
    const pluginsDir = join(configDir, 'plugins');
    mkdirSync(pluginsDir, { recursive: true });
    const target = join(makeDir(), 'alvo');
    writeFileSync(target, 'x');
    symlinkSync(target, join(pluginsDir, 'ccr.ts'));
    expect(() => installPlugin({ repoRoot, configDir })).toThrow(/symlink/);

    const configDir2 = makeDir();
    mkdirSync(join(configDir2, 'plugins'), { recursive: true });
    symlinkSync(makeDir(), join(configDir2, 'plugins', COPY_DIR_NAME));
    expect(() => installPlugin({ repoRoot, configDir: configDir2, copy: true })).toThrow(/symlink/);

    // Diretório com nome de loader é ignorado sem erro.
    const configDir3 = makeDir();
    mkdirSync(join(configDir3, 'plugins', 'ccr.ts'), { recursive: true });
    expect(uninstallPlugin({ configDir: configDir3 }).paths).toEqual([]);

    // plugins/ como symlink é recusado em install e uninstall.
    const configDir4 = makeDir();
    symlinkSync(makeDir(), join(configDir4, 'plugins'));
    expect(() => installPlugin({ repoRoot, configDir: configDir4 })).toThrow(/symlink/);
    expect(() => uninstallPlugin({ configDir: configDir4 })).toThrow(/symlink/);

    // Diretório existente sem marcador em --copy é recusado.
    const configDir5 = makeDir();
    mkdirSync(join(configDir5, 'plugins', COPY_DIR_NAME), { recursive: true });
    expect(() => installPlugin({ repoRoot, configDir: configDir5, copy: true })).toThrow(/não gerenciado/);

    // Backup .bak como symlink é recusado.
    const configDir6 = makeDir();
    const p6 = join(configDir6, 'plugins');
    mkdirSync(p6, { recursive: true });
    writeFileSync(join(p6, 'ccr.ts'), '// custom\n');
    symlinkSync(target, join(p6, 'ccr.ts.bak'));
    expect(() => installPlugin({ repoRoot, configDir: configDir6 })).toThrow(/backup/);
  });
});
