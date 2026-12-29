"""Windows desktop entry point. The window owns the local server's lifetime."""
import ctypes
import logging
import os
import subprocess
import sys
import tempfile
import threading

from app_info import APP_ID, APP_NAME as TITLE, WINDOW_HOST

kernel = ctypes.WinDLL('kernel32', use_last_error=True)
user = ctypes.WinDLL('user32', use_last_error=True)


def activate_existing():
    kernel.CreateMutexW.restype = ctypes.c_void_p
    # Keep the handle until process exit, including during startup and shutdown.
    handle = kernel.CreateMutexW(None, False, rf'Local\{APP_ID}.Desktop')
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    if ctypes.get_last_error() != 183:
        return False
    user.FindWindowW.restype = ctypes.c_void_p
    hwnd = ctypes.c_void_p(user.FindWindowW(None, TITLE))
    if hwnd:
        if user.IsIconic(hwnd):
            user.ShowWindow(hwnd, 9)
        user.SetForegroundWindow(hwnd)
    return True


def run(check=False):
    from app_paths import BUNDLE, HOME, DATA
    from cache_management import initialize_desktop_profile
    logging.basicConfig(filename=HOME/'desktop.log', encoding='utf8', level=logging.WARNING)
    # The server constructs its background downloaders at import time.
    initialize_desktop_profile(DATA)
    import server
    if check:
        # Use only local fixtures when verifying a release.
        server.NEXT_CHECK = float('inf')
        def offline(*args, **kwargs):
            raise OSError('Offline test')
        server.bangumi.read_url = offline
        server.hero_art.download = offline
        server.scene_art.fetch = offline
        server.preload.fetch = offline
        if server.library():
            raise RuntimeError('Expected a new library')
        if not server.auto_covers.paused.is_set() or not server.auto_covers.hd.suspended():
            raise RuntimeError('Bulk downloads enabled on a new desktop profile')
    try:
        http = server.LocalServer(('127.0.0.1', 0 if check else server.PORT), server.Handler)
    except OSError as exc:
        if exc.winerror not in (10048, 10013):
            raise
        http = server.LocalServer(('127.0.0.1', 0), server.Handler)
    url = f'http://127.0.0.1:{http.server_port}/'
    with http:
        threading.Thread(target=http.serve_forever, daemon=True).start()
        try:
            if not check:
                server.auto_covers.start()
            # Do not propagate the frozen Python DLL search path to WebView2.
            kernel.SetDllDirectoryW(None)
            command = [BUNDLE/'window'/WINDOW_HOST, url, HOME/'WebView2', str(os.getpid())]
            if check:
                command.append('--self-test')
            code = subprocess.call(command, cwd=BUNDLE/'window', timeout=60 if check else None)
            if code == 2 and not check:
                import webbrowser
                webbrowser.open(url)
                user.MessageBoxW(None, f'未检测到可用的 WebView2，已尝试用默认浏览器打开 {TITLE}。\n'
                                 f'使用期间请保留此窗口，点击“确定”退出 {TITLE}。', TITLE, 64)
                return 0
            if code:
                raise RuntimeError(f'窗口启动或运行失败（{code}），请检查 Microsoft Edge WebView2 运行时。')
            if check:
                if server.library().get('400602', {}).get('progress') != 3:
                    raise RuntimeError('Library persistence check failed')
                if not server.auto_covers.paused.is_set():
                    raise RuntimeError('Opening the homepage resumed bulk downloads')
                command[-1] = '--check-reopen'
                subprocess.run(command, cwd=BUNDLE/'window', timeout=60, check=True)
        finally:
            server.auto_covers.close()
            http.shutdown()
    return 0


def main():
    check = sys.argv[1:] == ['--self-test']
    try:
        if not getattr(sys, 'frozen', False):
            raise RuntimeError('请使用打包后的桌面程序，源码版请运行 server.py。')
        if check:
            with tempfile.TemporaryDirectory(prefix=f'{TITLE}-test-', ignore_cleanup_errors=True) as tmp:
                os.environ['LOCALAPPDATA'] = tmp
                try:
                    return run(True)
                finally:
                    logging.shutdown()
        if activate_existing():
            return 0
        return run()
    except Exception as exc:
        logging.exception('Desktop startup')
        if not check:
            user.MessageBoxW(None, f'{TITLE} 启动失败。\n{exc}', TITLE, 16)
        return 1


if __name__ == '__main__':
    sys.exit(main())
