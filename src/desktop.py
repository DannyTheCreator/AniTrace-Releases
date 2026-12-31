"""Windows launcher for the local server, Chrome and the notification-area icon."""
import ctypes
import logging
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

from app_info import APP_ID, APP_NAME as TITLE
from windows_tray import DESKTOP_TRAY, OPEN_BROWSER, tray


def activate_existing():
    import win32api
    import win32event
    import win32gui

    # Keep the original mutex for compatibility with a running 1.1.0 window.
    global instance
    instance = win32event.CreateMutex(None, False, rf'Local\{APP_ID}.Desktop')
    if win32api.GetLastError() != 183:  # ERROR_ALREADY_EXISTS
        return False
    for _ in range(50):
        hwnd = win32gui.FindWindow(DESKTOP_TRAY, None)
        if hwnd:
            # The owner knows its actual port, even after a port conflict.
            win32gui.PostMessage(hwnd, OPEN_BROWSER, 0, 0)
            return True
        old = win32gui.FindWindow(None, TITLE)
        if old:
            if win32gui.IsIconic(old):
                win32gui.ShowWindow(old, 9)
            try:
                win32gui.SetForegroundWindow(old)
            except win32gui.error:
                pass
            return True
        time.sleep(.1)
    raise RuntimeError('已有实例正在启动或退出，请稍后重试。')


def _registry_strings(key, name=''):
    import winreg

    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(hive, key, 0, winreg.KEY_READ | view) as reg:
                    value, kind = winreg.QueryValueEx(reg, name)
                if kind in (winreg.REG_SZ, winreg.REG_EXPAND_SZ):
                    yield os.path.expandvars(value.strip())
            except OSError:
                pass


def _installed_exe(path, name):
    try:
        return path.is_absolute() and path.name.lower() == name and path.is_file()
    except OSError:
        return False


def find_chrome():
    for value in _registry_strings(r'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'):
        path = Path(value.strip('"'))
        if _installed_exe(path, 'chrome.exe'):
            return path
    for name in ('LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)'):
        if os.environ.get(name):
            path = Path(os.environ[name]) / 'Google/Chrome/Application/chrome.exe'
            if path.is_file():
                return path
    return None


def _download_candidates(client):
    exe = client + '.exe'
    for value in _registry_strings(rf'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe}'):
        yield Path(value.strip('"'))
    if client == 'qbittorrent':
        for value in _registry_strings(r'SOFTWARE\qBittorrent', 'InstallLocation'):
            yield Path(value.strip('"')) / exe
        protocol = 'qBittorrent.Url.Magnet'
        folders = ('qBittorrent',)
    else:
        protocol = 'thunder'
        folders = ('Thunder Network/Thunder/Program', 'Thunder/Program')
    for key in (protocol, rf'Applications\{exe}', 'magnet'):
        for command in _registry_strings(rf'SOFTWARE\Classes\{key}\shell\open\command'):
            # Use only the executable path. Never replay association commands or arguments.
            if command:
                yield Path(command.split('"', 2)[1] if command.startswith('"') else command.split(maxsplit=1)[0])
    for name in ('ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'):
        if os.environ.get(name):
            for folder in folders:
                yield Path(os.environ[name]) / folder / exe


def find_download_client(client):
    if client not in ('qbittorrent', 'thunder'):
        raise ValueError('Unknown download client')
    if sys.platform == 'win32':
        for path in _download_candidates(client):
            if len(path.drive) == 2 and _installed_exe(path, client + '.exe'):
                return path
    return None


def open_download_client(client, magnet):
    from releases import clean_magnet

    if not magnet or clean_magnet(magnet) != magnet:
        raise ValueError('Invalid magnet')
    path = find_download_client(client)
    if not path:
        raise FileNotFoundError(client)
    args = [str(path), magnet]
    if client == 'thunder':
        args.append('-StartType:magnet')
    subprocess.Popen(args, cwd=path.parent)


def open_browser(url):
    chrome = find_chrome()
    if chrome:
        try:
            # Pass only the service's own loopback URL. Use a normal browser tab.
            os.startfile(str(chrome), 'open', url, str(chrome.parent))
            return
        except OSError:
            logging.warning('Chrome unavailable, trying the default browser', exc_info=True)
    os.startfile(url)


def check_handler(server):
    """Exercise the shipped page with a temporary profile, disconnected from upstreams."""
    def offline(*args, **kwargs):
        raise OSError('Offline test')

    server.NEXT_CHECK = float('inf')
    server.bangumi.read_url = server.hero_art.download = server.scene_art.fetch = server.preload.fetch = offline

    class CheckPage(server.Handler):
        def reply(self, data, mime='application/json', *args, **kwargs):
            if mime.startswith('text/html'):
                probe = b"""<script>
                document.addEventListener('DOMContentLoaded', async () => {
                  while (!catalogReady) await new Promise(resolve => setTimeout(resolve, 50));
                  if (!document.querySelector('html[data-desktop] .spotlight h1') || all.length < 8000) return;
                  if (!Object.keys(records).length) {
                    await save({'400602':{status:'watch',progress:3,score:8}},'test');
                    document.documentElement.dataset.verified = 'saved';
                  } else if (records['400602']?.progress === 3) {
                    document.documentElement.dataset.verified = 'reopened';
                  }
                });
                </script>"""
                data = data.replace(b'</body>', probe + b'</body>')
            return super().reply(data, mime, *args, **kwargs)

    return CheckPage


def verify_browser(url, chrome, profile):
    if not chrome:
        raise RuntimeError('构建自检需要安装 Chrome。')
    for expected in ('saved', 'reopened'):
        result = subprocess.run([
            chrome, '--headless=new', '--no-first-run', '--no-default-browser-check',
            '--disable-background-networking', '--disable-extensions', '--disable-gpu',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server',
            f'--user-data-dir={profile}', '--window-size=1440,940', '--virtual-time-budget=10000',
            '--dump-dom', url], capture_output=True, timeout=60, check=True)
        if f'data-verified="{expected}"'.encode() not in result.stdout:
            raise RuntimeError(f'Chrome self-test failed: {expected}')


def run(check=False, chrome=None):
    from app_paths import HOME, DATA
    from cache_management import initialize_desktop_profile
    logging.basicConfig(filename=HOME/'desktop.log', encoding='utf8', level=logging.WARNING)
    initialize_desktop_profile(DATA)
    import server
    handler = check_handler(server) if check else server.Handler
    if check and (server.library() or not server.auto_covers.paused.is_set() or not server.auto_covers.hd.suspended()):
        raise RuntimeError('Expected an empty library and paused bulk downloads')
    try:
        http = server.LocalServer(('127.0.0.1', 0 if check else server.PORT), handler)
    except OSError as exc:
        if exc.winerror not in (10048, 10013):
            raise
        http = server.LocalServer(('127.0.0.1', 0), handler)
    url = f'http://127.0.0.1:{http.server_port}/'
    with http:
        threading.Thread(target=http.serve_forever, daemon=True).start()
        try:
            # Never pass the one-file bundle's DLL search path to a system browser.
            ctypes.windll.kernel32.SetDllDirectoryW(None)
            if check:
                opened = []
                tray(url, open_url=opened.append, check=True)
                if opened != [url]:
                    raise RuntimeError('Tray launch check failed')
                verify_browser(url, chrome, HOME/'test-chrome')
                if server.library().get('400602', {}).get('progress') != 3:
                    raise RuntimeError('Library persistence check failed')
                if not server.auto_covers.paused.is_set():
                    raise RuntimeError('Opening the homepage resumed bulk downloads')
            else:
                server.auto_covers.start()
                tray(url, open_url=open_browser)
        finally:
            http.shutdown()
            server.auto_covers.close()
    return 0


def main():
    check = sys.argv[1:] == ['--self-test']
    try:
        if not getattr(sys, 'frozen', False):
            raise RuntimeError('请使用打包后的启动器，源码版请运行 server.py。')
        temp_root = Path(sys._MEIPASS).parent
        os.environ.update(TMPDIR=str(temp_root), TEMP=str(temp_root), TMP=str(temp_root))
        if check:
            chrome = find_chrome()
            with tempfile.TemporaryDirectory(dir=temp_root, prefix=f'{TITLE}-test-', ignore_cleanup_errors=True) as tmp:
                os.environ['LOCALAPPDATA'] = tmp
                try:
                    return run(True, chrome)
                finally:
                    logging.shutdown()
        if activate_existing():
            return 0
        return run()
    except Exception as exc:
        logging.exception('Desktop startup')
        if not check:
            ctypes.windll.user32.MessageBoxW(None, f'{TITLE} 启动失败。\n{exc}', TITLE, 16)
        return 1


if __name__ == '__main__':
    sys.exit(main())
