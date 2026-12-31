"""Exercise the public source list, detached build inputs and distribution folders."""
from contextlib import redirect_stderr, redirect_stdout
import io
import os
import re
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

    def test_build_environment_does_not_change_system_temp(self):
        original = os.environ.copy()
        build = self.folder / 'build'
        env = build_windows.build_environment(build)
        self.assertTrue((build / 'tmp').is_dir())
        self.assertEqual({env[key] for key in ('TEMP', 'TMP', 'TMPDIR')}, {str(build / 'tmp')})
        self.assertEqual(env['PYINSTALLER_CONFIG_DIR'], str(build))
        self.assertEqual(os.environ.copy(), original)

    def test_only_the_trial_embeds_the_persistent_workspace_temp_path(self):
        repo = self.folder / '本地版/项目开发/源码'
        repo.mkdir(parents=True)
        (self.folder / release.WORKSPACE_FILE).touch()
        for mode in ([], ['--prepare-github'], ['--workspace']):
            with self.subTest(mode=mode), redirect_stdout(io.StringIO()), \
                    patch.multiple(release, ROOT=repo, BUILD=repo / 'build', SOURCES=[]), \
                    patch.object(release.subprocess, 'run', side_effect=[None, RuntimeError('build')]) as run:
                with self.assertRaisesRegex(RuntimeError, 'build'):
                    release.main(mode)
                command = run.call_args.args[0]
                argv = command[command.index('build_windows.py') + 1:]
                with patch.object(build_windows, 'BUILD', self.folder / 'stage/build'):
                    _, runtime_args = build_windows.build_options(argv)
                if mode == ['--workspace']:
                    self.assertEqual(runtime_args, ['--runtime-tmpdir', str(repo / 'build/tmp')])
                else:
                    self.assertEqual(runtime_args, [])

    def test_complete_source_list_contains_public_files_only(self):
        names = release.SOURCES
        self.assertEqual(len(names), len(set(names)))
        for name in names:
            self.assertTrue(release.source_bytes(release.ROOT, name))
            self.assertFalse(Path(name).is_absolute())
            self.assertNotIn('..', Path(name).parts)
        for folder, assets in [('public', build_windows.PUBLIC), ('data', build_windows.DATA)]:
            self.assertEqual({p for p in names if p.startswith(f'src/{folder}/')},
                             {f'src/{folder}/{part}' for part in assets.split()})
        self.assertIn('src/tests/test_distribution.py', names)
        self.assertIn('README.md', names)
        self.assertIn('docs/README.md', names)
        self.assertIn('docs/assets/tags.jpg', names)
        self.assertIn('src/data/detail_tags.json', names)
        self.assertIn('src/server.py', names)
        self.assertIn('.github/workflows/windows.yml', names)
        self.assertIn('src/windows/放課後.ico', names)
        self.assertIn('src/后台运行放課後.pyw', names)

    def test_document_links_are_part_of_the_source_package(self):
        names = set(release.SOURCES)
        for doc in (p for p in names if p.endswith('.md')):
            text = (release.ROOT / doc).read_text('utf8')
            for target in re.findall(r'(?:\]\(|(?:href|src)=")([^")#\s]+)', text):
                if '://' in target:
                    continue
                with self.subTest(doc=doc, target=target):
                    relative = (release.ROOT / doc).parent / target
                    path = relative.resolve().relative_to(release.ROOT).as_posix()
                    self.assertTrue(path in names or any(p.startswith(path + '/') for p in names),
                                    f'Link missing from the source ZIP: {target}')

    def test_export_does_not_scan_nearby_personal_files_and_detects_changes(self):
        sample = ['README.md', 'src/data/catalog.json', 'src/public/app.js']
        for name in sample + ['.env', 'backup.json', 'data/user.db', 'data/cache_settings.json',
                              'src/data/user.db', 'src/data/cache/thumbs/1.jpg', 'src/public/art/1.jpg',
                              'src/tests/test_local.py',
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
                (self.folder / 'src/public/app.js').write_bytes(b'changed')
                with self.assertRaisesRegex(ValueError, 'app.js'):
                    release.check_source_zip(archive, self.folder)
            with zipfile.ZipFile(output, 'a') as archive:
                archive.writestr('extra', 'unlisted')
            with zipfile.ZipFile(output) as archive, self.assertRaisesRegex(ValueError, '清单'):
                release.check_source_zip(archive, self.folder)

    def test_zip_and_new_snapshot_use_the_verified_build(self):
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
        output = workspace / '本地版/项目开发/源码/dist'
        release.save_outputs(dist, src, output)
        self.assertEqual((output / release.SOURCE_ZIP).read_bytes(), src.read_bytes())
        self.assertFalse((workspace / 'GitHub').exists())
        github = workspace / 'GitHub' / release.LABEL
        saved = release.save_outputs(dist, src, output, workspace, prepare_github=True)
        self.assertEqual(saved, github)
        self.assertEqual({p.name for p in (github / '发布附件').iterdir()}, set(release.ATTACHMENTS))
        self.assertEqual(list((workspace / 'GitHub').iterdir()), [github])
        self.assertFalse((workspace / release.TRIAL).exists())
        self.assertEqual((github / release.SOURCE_ZIP).read_bytes(), src.read_bytes())
        for name in release.ATTACHMENTS:
            self.assertEqual((github / '发布附件' / name).read_bytes(), (dist / name).read_bytes())
            self.assertEqual((output / name).read_bytes(), (dist / name).read_bytes())
        exe.write_bytes(b'other build')
        with self.assertRaisesRegex(ValueError, 'SHA256SUMS'):
            release.check_windows(dist, self.folder)
        with self.assertRaises(FileExistsError):
            release.save_outputs(dist, src, output, workspace, prepare_github=True)
        self.assertEqual((github / '发布附件' / release.EXE).read_bytes(), b'example application')

    def test_daily_build_only_refreshes_the_local_executable(self):
        dist = self.folder / 'input'
        dist.mkdir()
        workspace = self.folder / 'workspace'
        output = workspace / '本地版/项目开发/源码/dist'
        snapshot = workspace / 'GitHub' / release.LABEL
        protected = [snapshot / '发布附件' / release.EXE, snapshot / release.SOURCE_ZIP, output / release.EXE]
        for path in protected:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'published')
        trial = workspace / '本地版/项目开发/试用包/放課後-本地试用.exe'
        for build in (b'first', b'second'):
            (dist / release.EXE).write_bytes(build)
            saved = release.save_outputs(dist, dist / release.SOURCE_ZIP, output, workspace)
            self.assertEqual(saved, trial)
            self.assertEqual(trial.read_bytes(), build)
            self.assertEqual({p for p in workspace.rglob('*') if p.is_file()}, {*protected, trial})
            for path in protected:
                self.assertEqual(path.read_bytes(), b'published')

    def test_missing_attachment_leaves_no_partial_snapshot(self):
        workspace = self.folder / 'workspace'
        github = workspace / 'GitHub'
        github.mkdir(parents=True)
        source = self.folder / release.SOURCE_ZIP
        source.write_bytes(b'source')
        (self.folder / release.EXE).write_bytes(b'exe')
        with self.assertRaises(FileNotFoundError):
            release.save_outputs(self.folder, source, self.folder / 'dist', workspace, prepare_github=True)
        self.assertEqual(list(github.iterdir()), [])

    def test_workspace_uses_local_development_folder(self):
        repo = self.folder / '本地版/项目开发/源码'
        repo.mkdir(parents=True)
        marker = repo.parent / '放課後开发.code-workspace'
        with patch.object(release, 'ROOT', repo), patch.object(release, 'check_git_files') as start:
            with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                release.main(['--workspace'])
            start.assert_not_called()
            marker.touch()
            start.side_effect = RuntimeError('manifest check')
            with self.assertRaisesRegex(RuntimeError, 'manifest check'):
                release.main(['--workspace'])
            start.assert_called_once_with()

    def test_reject_existing_version_or_ambiguous_mode_before_build(self):
        repo = self.folder / '本地版/项目开发/源码'
        repo.mkdir(parents=True)
        marker = self.folder / release.WORKSPACE_FILE
        marker.touch()
        (self.folder / 'GitHub' / release.LABEL).mkdir(parents=True)
        with patch.object(release, 'ROOT', repo), patch.object(release, 'check_git_files') as start:
            for args in (['--prepare-github'], ['--workspace', '--prepare-github'], ['--prepare']):
                with self.subTest(args=args), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as stop:
                    release.main(args)
                self.assertEqual(stop.exception.code, 2)
            start.assert_not_called()

    def test_bad_copy_never_replaces_a_working_file(self):
        src, dst = self.folder / 'new.exe', self.folder / 'previous.exe'
        src.write_bytes(b'new')
        dst.write_bytes(b'previous')
        with patch.object(release.shutil, 'copyfile', return_value=None), self.assertRaises(OSError):
            release.copy_verified(src, dst)
        self.assertEqual(dst.read_bytes(), b'previous')
        self.assertFalse(list(self.folder.glob('*.tmp')))
