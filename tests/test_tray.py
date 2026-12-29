"""Check the optional source tray's server lifetime without a GUI or real downloads."""
from http.client import HTTPConnection
import json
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
        self.stop_tray = entry['stop_tray']
        self.covers = self.enterContext(patch.object(server, 'auto_covers'))
        self.browser = self.enterContext(patch('webbrowser.open'))
        self.enterContext(patch.object(server, 'PORT', 0))

    def test_one_listener_until_tray_exits_and_duplicate_opens_browser(self):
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
