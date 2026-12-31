"""Optional Windows notification-area host for the source version of 放課後."""
import ctypes
import logging
import os
import sys
import threading
import webbrowser

from app_info import APP_ID, APP_NAME
from windows_tray import stop_tray, tray


def open_existing(port, *, open_home=False):
    """Fast path only. A miss still goes through source_server's bind and identity check."""
    import json
    from http.client import HTTPConnection, HTTPException

    client = HTTPConnection('127.0.0.1', port, timeout=0.2)
    try:
        client.request('GET', '/api/ping')
        response = client.getresponse()
        if response.status != 200 or json.loads(response.read(256)) != {'app': APP_ID.lower()}:
            return False
    except (HTTPException, OSError, ValueError):
        return False
    finally:
        client.close()
    if open_home:
        webbrowser.open(f'http://127.0.0.1:{port}/')
    return True


def serve(show_tray, *, open_home=False):
    """The icon owns one local server. Never stop or replace another instance."""
    import server
    http = server.source_server()
    if http is None:
        if open_home:
            webbrowser.open(f'http://127.0.0.1:{server.PORT}/')
        return

    with http:
        threading.Thread(target=http.serve_forever, daemon=True).start()
        try:
            server.auto_covers.start()
            url = f'http://127.0.0.1:{http.server_port}/'
            if open_home:
                webbrowser.open(url)
            show_tray(url)
        finally:
            http.shutdown()
            server.auto_covers.close()


if __name__ == '__main__':
    if sys.argv[1:] == ['--stop']:
        port = int(os.environ.get('ANITRACE_PORT', '8756'))
        stopped = stop_tray(port)
        if sys.stdout:
            print(f'{APP_NAME}托盘已退出。' if stopped else f'端口 {port} 没有正在运行的{APP_NAME}托盘。')
        raise SystemExit(0)
    try:
        from app_paths import DATA
        logging.basicConfig(handlers=[logging.FileHandler(DATA/f'{APP_NAME}托盘.log',
                                                          encoding='utf8', delay=True)])
        open_home = '--open' in sys.argv
        if not open_existing(int(os.environ.get('ANITRACE_PORT', '8756')), open_home=open_home):
            serve(tray, open_home=open_home)
    except Exception as exc:
        logging.exception('Tray startup')
        detail = ('后台运行需要 pywin32，可先双击「启动放課後.cmd」在前台使用。'
                  if isinstance(exc, ModuleNotFoundError) and (exc.name or '').startswith('win32') else str(exc))
        ctypes.windll.user32.MessageBoxW(None, f'{APP_NAME} 启动失败。\n{detail}', APP_NAME, 16)
        raise SystemExit(1)
