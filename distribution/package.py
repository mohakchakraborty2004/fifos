"""Pack a freshly exported FIFOS tree. Run only on a reviewed git archive."""
from pathlib import Path
import sys
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
# Use exact paths for all data, notices and documentation. No recursive copies.
FILES = {
    'README.md', 'package.json', 'package-lock.json', 'server.mjs', 'index.html',
    'distribution/package.py', 'distribution/server.env.example',
    'distribution/CREDITS.md', 'distribution/TESTS.md', 'tests/D05.test.mjs',
    'host/index.mjs', 'contracts/index.mjs', 'integration/simulation.mjs',
    'integration/main.mjs', 'integration/scene.mjs', 'integration/overview.mjs',
    'stadium/index.mjs',
    'roster/index.mjs', 'roster/kits.mjs', 'roster/league.mjs',
    'roster/rivals.mjs', 'roster/squad.mjs', 'lobby/index.mjs', 'lobby/lobby.css',
    'sim-qa/README.md', 'online-qa/README.md', 'perf/README.md', 'visual-qa/README.md',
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


def sources():
    paths = set(FILES)
    for name in MODULES:
        folder = ROOT / name
        if folder.is_symlink():
            raise ValueError(f'Unexpected symlink: {folder}')
        for file in folder.glob('*'):
            if file.suffix in {'.mjs', '.css'} and not file.name.startswith('.'):
                paths.add(file.relative_to(ROOT).as_posix())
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
