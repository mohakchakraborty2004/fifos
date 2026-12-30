"""Run from a clean integration export with python3 distribution/test_package.py."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import package


class PackageTests(unittest.TestCase):
    def test_release_paths(self):
        # Exercise path selection separately from real game acceptance.
        allowed = {
            'camera/film.mjs', 'camera/film-shaders.mjs', 'camera/film.md',
            'ball/visual.mjs', 'lighting/materials.mjs', 'stadium/cloth.mjs',
            'online-qa/evidence.md',
            'athlete/anatomy.mjs', 'athlete/surface.mjs', 'athlete/MAKEHUMAN.md',
            'athlete/PROVENANCE.md',
            'athlete/LICENSE.txt', 'athlete/NOTICE', 'athlete/ASSET_CREDITS.md',
        }
        excluded = {
            '.git/config', '.ao/session.json', '.env', '.npmrc', 'node_modules/ws/index.js',
            'athlete/tools/convert.mjs', 'athlete/MakeHuman.exe', 'athlete/MakeHuman.blend',
            'athlete/assets/raw.png', 'athlete/cache-body.mjs', 'athlete/makehuman.zip',
            'athlete/.cache/generated.mjs', 'athlete/credentials.mjs', 'athlete/private.pem',
            'athlete/makehuman-private.png', 'athlete/source.png', 'camera/film.trace.mjs',
            'camera/private-trace.mjs', 'perf/secret.mjs', 'online-qa/trace.jsonl',
            'test-results/trace.zip', 'visual-qa/raw.webm', 'reference/footage.mp4',
            'docs/private.md', 'docs/results.json', 'contracts/notes.md',
            'online-qa/private.md', 'online-qa/evidence.json',
        }
        with TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            for path in package.FILES | allowed | excluded:
                file = root / path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(path.encode())
            with patch.object(package, 'ROOT', root):
                package.pack(root / 'one.zip')
                package.pack(root / 'two.zip')
                (root / 'athlete/MAKEHUMAN.md').unlink()
                with self.assertRaisesRegex(ValueError, 'MAKEHUMAN'):
                    package.pack(root / 'incomplete.zip')
                self.assertFalse((root / 'incomplete.zip').exists())
            self.assertEqual((root / 'one.zip').read_bytes(), (root / 'two.zip').read_bytes())
            with ZipFile(root / 'one.zip') as archive:
                self.assertEqual(archive.namelist(),
                                 sorted('FIFOS/' + p for p in package.FILES | allowed))
                for path in allowed:
                    self.assertEqual(archive.read('FIFOS/' + path), path.encode())

    def test_real_export(self):
        with TemporaryDirectory() as temp:
            output = Path(temp) / 'game.zip'
            package.pack(output)
            with ZipFile(output) as archive:
                self.assertIsNone(archive.testzip())
                for name in ['online-qa/trace.mjs', 'distribution/CREDITS.md', 'README.md',
                             'contracts/interfaces.md', 'docs/board.md']:
                    self.assertEqual(archive.read('FIFOS/' + name), (package.ROOT / name).read_bytes())
                for folder in ['athlete', 'ball', 'camera', 'identity', 'lighting', 'motion', 'pitch', 'stadium']:
                    for file in (package.ROOT / folder).glob('*.mjs'):
                        self.assertEqual(archive.read(f'FIFOS/{folder}/{file.name}'), file.read_bytes())
                film = package.ROOT / 'camera/film.md'
                if film.is_file():
                    self.assertEqual(archive.read('FIFOS/camera/film.md'), film.read_bytes())
                for file in (package.ROOT / 'athlete').iterdir():
                    if file.name.upper() in package.ATHLETE_NOTICES:
                        self.assertEqual(archive.read('FIFOS/athlete/' + file.name), file.read_bytes())
                if (package.ROOT / 'athlete/anatomy.mjs').is_file():
                    digest = sha256(archive.read('FIFOS/athlete/anatomy.mjs')).hexdigest()
                    self.assertIn(digest, archive.read('FIFOS/athlete/MAKEHUMAN.md').decode())
                    self.assertIn(b'](../athlete/MAKEHUMAN.md)', archive.read('FIFOS/distribution/CREDITS.md'))


if __name__ == '__main__':
    unittest.main()
