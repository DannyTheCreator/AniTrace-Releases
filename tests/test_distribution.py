"""Exercise the public source list, detached build inputs and distribution folders."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import build_windows
import prepare_release as release


class DistributionTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_complete_source_list_contains_public_files_only(self):
        names = release.SOURCES
        self.assertEqual(len(names), len(set(names)))
        for name in names:
            self.assertTrue(release.source_bytes(release.ROOT, name))
            self.assertFalse(Path(name).is_absolute())
            self.assertNotIn('..', Path(name).parts)
        for folder, assets in [('public', build_windows.PUBLIC), ('data', build_windows.DATA)]:
            self.assertEqual({p for p in names if p.startswith(folder + '/')},
                             {f'{folder}/{part}' for part in assets.split()})
        self.assertIn('tests/test_distribution.py', names)
        self.assertIn('.github/workflows/windows.yml', names)
        self.assertIn('windows/放課後.ico', names)
        self.assertIn('后台运行放課後.pyw', names)

    def test_export_does_not_scan_nearby_personal_files_and_detects_changes(self):
        sample = ['README.md', 'data/catalog.json', 'public/app.js']
        for name in sample + ['.env', 'backup.json', 'data/user.db', 'data/cache_settings.json',
                              'data/cache/thumbs/1.jpg', 'public/art/1.jpg', 'tests/test_local.py',
                              '.git/config', 'build/secret.log', 'dist/old.exe', 'references/notes.md']:
            path = self.folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(name.encode())
        output = self.folder / 'source.zip'
        with patch.object(release, 'SOURCES', sample):
            release.make_source_zip(output, self.folder)
            with zipfile.ZipFile(output) as archive:
                release.check_source_zip(archive, self.folder)
                self.assertEqual(archive.namelist(), [release.LABEL + '/' + n for n in sample])
                (self.folder / 'public/app.js').write_bytes(b'changed')
                with self.assertRaisesRegex(ValueError, 'app.js'):
                    release.check_source_zip(archive, self.folder)
            with zipfile.ZipFile(output, 'a') as archive:
                archive.writestr('extra', 'unlisted')
            with zipfile.ZipFile(output) as archive, self.assertRaisesRegex(ValueError, '清单'):
                release.check_source_zip(archive, self.folder)

    def test_same_executable_in_zip_release_and_single_file_delivery(self):
        dist = self.folder / 'dist'
        dist.mkdir()
        exe = dist / release.EXE
        exe.write_bytes(b'example application')
        (self.folder / 'build').mkdir()
        (self.folder / 'build/licenses.txt').write_bytes(b'notices')
        (self.folder / 'windows').mkdir()
        (self.folder / 'windows/使用说明.txt').write_text('说明', encoding='utf8')
        with zipfile.ZipFile(dist / release.ZIP, 'w') as archive:
            archive.write(exe, exe.name)
            archive.writestr('licenses.txt', b'notices')
            archive.writestr('使用说明.txt', '说明'.encode('utf-8-sig'))
        sums = dist / 'SHA256SUMS.txt'
        sums.write_bytes(''.join(f'{release.sha256(dist / name)}  {name}\n'
                                 for name in (release.EXE, release.ZIP)).encode('utf8'))
        release.check_windows(dist, self.folder)
        src = self.folder / release.SOURCE_ZIP
        src.write_bytes(b'source')
        workspace = self.folder / 'workspace'
        output = workspace / 'GitHub' / 'repo' / 'dist'
        release.publish_local(dist, src, output, workspace)
        github = workspace / 'GitHub' / release.LABEL
        self.assertEqual({p.name for p in (github / '发布附件').iterdir()}, set(release.ATTACHMENTS))
        self.assertEqual([p.name for p in (workspace / '给别人用').iterdir()], ['放課後.exe'])
        self.assertEqual((workspace / '给别人用/放課後.exe').read_bytes(), exe.read_bytes())
        self.assertEqual((github / release.SOURCE_ZIP).read_bytes(), src.read_bytes())
        for name in release.ATTACHMENTS:
            self.assertEqual((github / '发布附件' / name).read_bytes(), (dist / name).read_bytes())
            self.assertEqual((output / name).read_bytes(), (dist / name).read_bytes())
        exe.write_bytes(b'other build')
        with self.assertRaisesRegex(ValueError, 'SHA256SUMS'):
            release.check_windows(dist, self.folder)

    def test_bad_copy_never_replaces_a_working_file(self):
        src, dst = self.folder / 'new.exe', self.folder / 'previous.exe'
        src.write_bytes(b'new')
        dst.write_bytes(b'previous')
        with patch.object(release.shutil, 'copyfile', return_value=None), self.assertRaises(OSError):
            release.copy_verified(src, dst)
        self.assertEqual(dst.read_bytes(), b'previous')
        self.assertFalse(list(self.folder.glob('*.tmp')))
