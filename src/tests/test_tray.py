"""Check the optional source tray's server lifetime without a GUI or real downloads."""
from http.client import HTTPConnection
import json
from pathlib import Path, PureWindowsPath
import runpy
import sys
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

import server


class TrayTests(unittest.TestCase):
    def setUp(self):
        entry = runpy.run_path(str(server.ROOT/'后台运行放課後.pyw'))
        self.serve = entry['serve']
        self.open_existing = entry['open_existing']
        self.stop_tray = entry['stop_tray']
        self.covers = self.enterContext(patch.object(server, 'auto_covers'))
        self.browser = self.enterContext(patch('webbrowser.open'))
        self.enterContext(patch.object(server, 'PORT', 0))

    def test_reopen_without_loading_catalog_and_reject_other_listeners(self):
        client = Mock()
        reply = client.getresponse.return_value
        reply.status = 200
        with patch('http.client.HTTPConnection', return_value=client), patch.dict(sys.modules, server=None):
            for content in (b'{"app":"other"}', b'invalid', b'{}'):
                reply.read.return_value = content
                self.assertFalse(self.open_existing(41234))
            client.request.side_effect = TimeoutError()
            self.assertFalse(self.open_existing(41234))
            self.browser.assert_not_called()
            client.request.side_effect = None
            reply.read.return_value = json.dumps(server.PING).encode()
            self.assertTrue(self.open_existing(41234))
            self.browser.assert_not_called()
            self.assertTrue(self.open_existing(41234, open_home=True))
            self.browser.assert_called_once_with('http://127.0.0.1:41234/')
            self.assertEqual(client.close.call_count, 6)

    def test_racing_launch_reuses_one_listener_and_only_opens_browser_on_request(self):
        def while_running(url):
            address = urlsplit(url)
            self.assertEqual(address.hostname, '127.0.0.1')
            self.assertGreater(address.port, 0)
            self.covers.start.assert_called_once()
            self.browser.assert_not_called()
            client = HTTPConnection(address.hostname, address.port, timeout=2)
            try:
                client.request('GET', '/api/ping')
                self.assertEqual(json.load(client.getresponse()), server.PING)
            finally:
                client.close()
            with patch.object(server, 'PORT', address.port):
                self.serve(lambda _: self.fail('A duplicate tray was started'))
                self.browser.assert_not_called()
                self.serve(lambda _: self.fail('A duplicate tray was started'), open_home=True)
            self.browser.assert_called_once_with(url)
            self.covers.close.assert_not_called()

        self.serve(while_running)
        self.covers.start.assert_called_once()
        self.covers.close.assert_called_once()

    def test_an_unrelated_port_owner_is_left_alone(self):
        client = Mock()
        client.getresponse.return_value.status = 200
        client.getresponse.return_value.read.return_value = b'{"app":"unrelated"}'
        with patch.object(server, 'LocalServer', side_effect=OSError), \
                patch.object(server, 'HTTPConnection', return_value=client):
            with self.assertRaisesRegex(RuntimeError, '端口'):
                self.serve(lambda _: self.fail('Port conflict'))
        self.browser.assert_not_called()
        self.covers.start.assert_not_called()
        self.covers.close.assert_not_called()

    def test_open_switch_opens_the_new_tray_once_the_server_is_ready(self):
        def while_running(url):
            self.browser.assert_called_once_with(url)
            self.covers.start.assert_called_once()
            self.covers.close.assert_not_called()
            client = HTTPConnection('127.0.0.1', urlsplit(url).port, timeout=2)
            try:
                client.request('GET', '/api/ping')
                self.assertEqual(json.load(client.getresponse()), server.PING)
            finally:
                client.close()

        self.serve(while_running, open_home=True)
        self.covers.close.assert_called_once()

    def test_tray_initialization_error_still_stops_preloading_and_releases_port(self):
        listener = server.LocalServer(('127.0.0.1', 0), server.Handler)
        with patch.object(server, 'LocalServer', return_value=listener):
            with self.assertRaisesRegex(RuntimeError, 'tray'):
                self.serve(Mock(side_effect=RuntimeError('tray failed')))
        self.assertEqual(listener.fileno(), -1)
        self.covers.close.assert_called_once()

    def test_stop_only_notifies_the_matching_tray_and_waits_for_a_normal_exit(self):
        api, win, event, gui, process = (Mock() for _ in range(5))
        with patch.dict(sys.modules, win32api=api, win32con=win, win32event=event,
                        win32gui=gui, win32process=process):
            gui.FindWindow.return_value = 0
            self.assertFalse(self.stop_tray(8756))
            gui.FindWindow.assert_called_once_with('AniTrace.SourceTray.8756', None)
            api.OpenProcess.assert_not_called()
            gui.FindWindow.return_value = 51
            process.GetWindowThreadProcessId.return_value = (8, 71)
            gui.GetClassName.return_value = 'AniTrace.SourceTray.8757'
            self.assertFalse(self.stop_tray(8756))
            gui.PostMessage.assert_not_called()
            api.OpenProcess.return_value.Close.assert_called_once()

            gui.GetClassName.return_value = 'AniTrace.SourceTray.8756'
            event.WaitForSingleObject.return_value = event.WAIT_OBJECT_0
            self.assertTrue(self.stop_tray(8756))
            api.OpenProcess.assert_called_with(win.SYNCHRONIZE, False, 71)
            gui.PostMessage.assert_called_once_with(51, win.WM_CLOSE, 0, 0)
            event.WaitForSingleObject.assert_called_once_with(api.OpenProcess.return_value, 30000)
            self.browser.assert_not_called()
            self.covers.start.assert_not_called()

            event.WaitForSingleObject.return_value = event.WAIT_TIMEOUT
            with self.assertRaises(TimeoutError):
                self.stop_tray(8756)
            self.assertEqual(api.OpenProcess.return_value.Close.call_count, 3)


class DownloadLauncherTests(unittest.TestCase):
    magnet = 'magnet:?xt=urn:btih:' + 'b' * 40 + '&dn=A+%26+B&tr=udp:%2F%2Ftracker.example.org'

    def test_named_clients_use_installed_exes_and_fixed_arguments(self):
        import desktop

        qb = r'D:\Program Files\qBittorrent\qbittorrent.exe'
        thunder = r'E:\Thunder\Program\Thunder.exe'

        class InstalledPath(PureWindowsPath):
            def is_file(self):
                return str(self) != r'C:\old\Thunder.exe'

        def registry(key, name=''):
            if key.endswith(r'App Paths\thunder.exe'):
                return ['Thunder.exe', r'\\remote\bin\Thunder.exe', r'C:\old\Thunder.exe']
            if key.endswith(r'thunder\shell\open\command'):
                return [r'"C:\other.exe" "%1"', f'"{thunder}" "%1" -untrusted']
            if key == r'SOFTWARE\qBittorrent' and name == 'InstallLocation':
                return [str(PureWindowsPath(qb).parent)]
            return []

        with patch.object(desktop.sys, 'platform', 'win32'), patch.object(desktop, 'Path', InstalledPath), \
                patch.object(desktop, '_registry_strings', registry), patch.object(desktop.subprocess, 'Popen') as run:
            desktop.open_download_client('qbittorrent', self.magnet)
            run.assert_called_once_with([qb, self.magnet], cwd=PureWindowsPath(qb).parent)
            run.reset_mock()
            desktop.open_download_client('thunder', self.magnet)
            run.assert_called_once_with([thunder, self.magnet, '-StartType:magnet'], cwd=PureWindowsPath(thunder).parent)
            run.side_effect = PermissionError()
            with self.assertRaises(PermissionError):
                desktop.open_download_client('thunder', self.magnet)

    def test_bad_requests_and_missing_apps_never_launch_another_handler(self):
        import desktop
        with patch.object(desktop, '_download_candidates', return_value=[]), \
                patch.object(desktop.subprocess, 'Popen') as run, patch.object(desktop.os, 'startfile', create=True) as start:
            for client in ('other', r'C:\Thunder.exe', None, []):
                with self.assertRaises(ValueError):
                    desktop.open_download_client(client, self.magnet)
            for value in ('', None, 'https://example.org/', 'magnet:?xt=bad', self.magnet + ' --extra'):
                with self.assertRaises(ValueError):
                    desktop.open_download_client('thunder', value)
            with self.assertRaises(FileNotFoundError):
                desktop.open_download_client('qbittorrent', self.magnet)
            run.assert_not_called()
            start.assert_not_called()


class BrowserLauncherTests(unittest.TestCase):
    def test_self_test_never_registers_an_icon_or_launches_the_user_browser(self):
        import windows_tray
        api,win,gui=Mock(),Mock(),Mock()
        win.WM_USER,win.WM_CLOSE,win.WM_ENDSESSION=1024,16,22
        win.LR_LOADFROMFILE,win.LR_DEFAULTSIZE=16,64
        gui.CreateWindow.return_value=51
        window=gui.WNDCLASS.return_value
        def dispatch(hwnd,message,wparam,lparam):
            window.lpfnWndProc[message](hwnd,message,wparam,lparam)
        gui.PostMessage.side_effect=dispatch
        opened=[]
        with patch.dict(sys.modules,win32api=api,win32con=win,win32gui=gui), \
                patch('webbrowser.open') as browser:
            windows_tray.tray('http://127.0.0.1:41234/',open_url=opened.append,check=True)
        self.assertEqual(opened,['http://127.0.0.1:41234/'])
        self.assertNotEqual(window.lpszClassName,windows_tray.DESKTOP_TRAY)
        gui.Shell_NotifyIcon.assert_not_called()
        browser.assert_not_called()
        gui.PostQuitMessage.assert_called_once()

    def test_chrome_receives_only_the_loopback_url_and_default_browser_is_the_fallback(self):
        import desktop
        url='http://127.0.0.1:42199/'
        chrome=Path('Program Files/Google/Chrome/Application/chrome.exe')
        with patch.object(desktop,'find_chrome',return_value=chrome) as find, \
                patch.object(desktop.os,'startfile',create=True) as start:
            desktop.open_browser(url)
            start.assert_called_once_with(str(chrome),'open',url,str(chrome.parent))
            start.reset_mock()
            start.side_effect=[OSError('Chrome moved'),None]
            with self.assertLogs(level='WARNING'):
                desktop.open_browser(url)
            self.assertEqual(start.call_count,2)
            start.assert_called_with(url)
            find.return_value=None
            start.reset_mock(side_effect=True)
            desktop.open_browser(url)
            start.assert_called_once_with(url)

    def test_second_launch_reuses_the_owner_instead_of_guessing_the_port(self):
        import desktop
        api,event,gui=Mock(),Mock(),Mock()
        with patch.dict(sys.modules,win32api=api,win32event=event,win32gui=gui), \
                patch.object(desktop.time,'sleep') as pause:
            api.GetLastError.return_value=0
            self.assertFalse(desktop.activate_existing())
            gui.FindWindow.assert_not_called()
            api.GetLastError.return_value=183
            gui.FindWindow.side_effect=[0,0,301]
            self.assertTrue(desktop.activate_existing())
            pause.assert_called_once()
            gui.PostMessage.assert_called_once_with(301,desktop.OPEN_BROWSER,0,0)
            gui.FindWindow.assert_called_with(desktop.DESKTOP_TRAY,None)
            gui.SetForegroundWindow.assert_not_called()

    def test_upgrade_respects_a_running_legacy_window(self):
        import desktop
        api,event,gui=Mock(),Mock(),Mock()
        with patch.dict(sys.modules,win32api=api,win32event=event,win32gui=gui):
            api.GetLastError.return_value=183
            gui.FindWindow.side_effect=[0,41]
            self.assertTrue(desktop.activate_existing())
            gui.SetForegroundWindow.assert_called_once_with(41)
            gui.PostMessage.assert_not_called()
