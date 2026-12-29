"""Pack a freshly exported FIFOS tree. Run only on a reviewed git archive."""
from pathlib import Path
import re
import sys
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
# Required project files. All other paths pass through the non-recursive rules below.
FILES = {
    'README.md', 'package.json', 'package-lock.json', 'server.mjs', 'index.html',
    'distribution/package.py', 'distribution/test_package.py', 'distribution/server.env.example',
    'distribution/CREDITS.md', 'distribution/TESTS.md', 'tests/D05.test.mjs',
    'host/index.mjs', 'contracts/index.mjs', 'contracts/interfaces.md',
    'docs/board.md', 'integration/simulation.mjs',
    'integration/main.mjs', 'integration/scene.mjs', 'integration/overview.mjs',
    'stadium/index.mjs',
    'roster/index.mjs', 'roster/kits.mjs', 'roster/league.mjs',
    'roster/rivals.mjs', 'roster/squad.mjs', 'lobby/index.mjs', 'lobby/lobby.css',
    'sim-qa/README.md', 'online-qa/README.md', 'perf/README.md', 'visual-qa/README.md',
    # This is the QA observer source, never its recorded output.
    'online-qa/trace.mjs',
    'match/laws.md', 'discipline/README.md', 'offside/README.md',
    'restarts/README.md', 'runtime/README.md', 'runtime/demo.html',
    # The A01 test reads the design notes. Keep the linked drawing with them.
    'reference/README.md', 'reference/midfield.svg',
}
MODULES = """
athlete ball camera contracts discipline dribble duels host hud identity input
integration keeper lighting lineup lobby match motion movement offside online-qa
perf pitch recovery referee replay restarts rooms roster runtime selection sim-qa sound
stadium strike sync tactics tests visual-qa
""".split()


# Keep browser source names aligned with server.mjs. Never copy a tool tree,
# texture directory or capture folder wholesale, even inside a runtime module.
SOURCE = re.compile(r'[A-Za-z0-9_-]+\.(?:mjs|css)')
TEST = re.compile(r'[A-Za-z0-9_-]+\.test\.mjs')
EXCLUDED = re.compile(r'private|credential|secret|password|token|trace|api[-_]?key|^cache[-_]', re.I)
ATHLETE_NOTICES = {
    'MAKEHUMAN.MD', 'PROVENANCE.MD', 'CREDITS.MD', 'ASSET_CREDITS.MD',
    'LICENSE', 'LICENSE.MD', 'LICENSE.TXT', 'NOTICE', 'NOTICE.MD', 'NOTICE.TXT',
}


def sources():
    paths = set(FILES)
    for name in MODULES:
        folder = ROOT / name
        if folder.is_symlink():
            raise ValueError(f'Unexpected symlink: {folder}')
        source = TEST if name == 'tests' else SOURCE
        for file in folder.glob('*'):
            if EXCLUDED.search(file.name):
                continue
            notice = name == 'athlete' and file.name.upper() in ATHLETE_NOTICES
            if source.fullmatch(file.name) or notice:
                paths.add(file.relative_to(ROOT).as_posix())
    # Earlier v1 exports contain neither generated module. When present the
    # pair and the asset author's original provenance travel together.
    geometry = {'athlete/anatomy.mjs', 'athlete/surface.mjs'}
    if geometry & paths:
        paths.update(geometry)
        paths.add('athlete/MAKEHUMAN.md')
    if 'camera/film.mjs' in paths:
        paths.update({'camera/film-shaders.mjs', 'camera/film.md'})
    # D01 publishes an aggregate report separately from the runtime.
    if (ROOT / 'online-qa/evidence.md').is_file():
        paths.add('online-qa/evidence.md')
    return sorted(paths)


def pack(output):
    paths = sources()
    for path in paths:
        file = ROOT / path
        if not file.is_file() or file.is_symlink() or file.resolve() != file:
            raise ValueError(f'Missing or unsafe release file: {path}')
    # Stored entries, a fixed timestamp, platform and mode make bytes independent
    # of the local compressor, timezone, filesystem enumeration and umask.
    with ZipFile(output, 'x') as archive:
        for path in paths:
            entry = ZipInfo('FIFOS/' + path, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, (ROOT / path).read_bytes())


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: python3 distribution/package.py OUTPUT.zip')
    pack(sys.argv[1])
