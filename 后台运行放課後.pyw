"""Optional Windows notification-area host for the source version of 放課後."""
import ctypes
import logging
import os
import sys
import threading
import webbrowser

from app_info import APP_ID, APP_NAME


def tray_class(port):
    return f'{APP_ID}.SourceTray.{port}'


def stop_tray(port):
    """Request a normal tray exit and wait for the cache checkpoint to finish."""
    import win32api
    import win32con as win
    import win32event
    import win32gui as gui
    import win32process

    hwnd = gui.FindWindow(tray_class(port), None)
    if not hwnd:
        return False
    _, pid = win32process.GetWindowThreadProcessId(hwnd)
    # Only request permission to wait. The tray itself runs the normal exit path.
    handle = win32api.OpenProcess(win.SYNCHRONIZE, False, pid)
    try:
        if gui.GetClassName(hwnd) != tray_class(port) or win32process.GetWindowThreadProcessId(hwnd)[1] != pid:
            return False
        gui.PostMessage(hwnd, win.WM_CLOSE, 0, 0)
        if win32event.WaitForSingleObject(handle, 30000) != win32event.WAIT_OBJECT_0:
            raise TimeoutError(f'{APP_NAME}托盘仍在退出，请稍后查看。')
    finally:
        handle.Close()
    return True


def serve(show_tray, *, open_home=False):
    """The icon owns one local server. Never stop or replace another instance."""
    import server
    http = server.source_server()
    if http is None:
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


def tray(url):
    import server
    import win32api
    import win32con as win
    import win32gui as gui

    callback = win.WM_USER + 1
    icon = gui.LoadImage(0, str(server.ROOT/'windows'/f'{APP_NAME}.ico'),
                         win.IMAGE_ICON, 0, 0, win.LR_LOADFROMFILE | win.LR_DEFAULTSIZE)

    def add_icon(hwnd, *_):
        flags = gui.NIF_ICON | gui.NIF_MESSAGE | gui.NIF_TIP
        gui.Shell_NotifyIcon(gui.NIM_ADD, (hwnd, 1, flags, callback, icon, f'{APP_NAME} · {url}'))
        return 0

    def on_click(hwnd, message, identifier, event):
        if event == win.WM_LBUTTONDBLCLK:
            webbrowser.open(url)
        elif event == win.WM_RBUTTONUP:
            menu = gui.CreatePopupMenu()
            try:
                hd = server.auto_covers.hd.snapshot()
                label = f"高清图已检查 {hd['checked']:,} / {hd['total']:,}，已缓存 {hd['cached']:,} 部"
                gui.AppendMenu(menu, win.MF_GRAYED, 0, label)
                gui.AppendMenu(menu, win.MF_SEPARATOR, 0, '')
                gui.AppendMenu(menu, win.MF_STRING, 1, f'打开{APP_NAME}')
                gui.AppendMenu(menu, win.MF_STRING, 2, '打开高清图缓存目录')
                gui.AppendMenu(menu, win.MF_SEPARATOR, 0, '')
                gui.AppendMenu(menu, win.MF_STRING, 3, '停止服务并退出')
                x, y = gui.GetCursorPos()
                try:
                    gui.SetForegroundWindow(hwnd)
                except gui.error:
                    # Windows may briefly deny focus when switching applications.
                    logging.warning('Tray menu could not get focus', exc_info=True)
                flags = win.TPM_RIGHTBUTTON | win.TPM_RETURNCMD | win.TPM_NONOTIFY
                choice = gui.TrackPopupMenu(menu, flags, x, y, 0, hwnd, None)
                gui.PostMessage(hwnd, win.WM_NULL, 0, 0)
            finally:
                gui.DestroyMenu(menu)
            if choice == 1:
                webbrowser.open(url)
            elif choice == 2:
                os.startfile(server.posters.ORIGINALS)
            elif choice == 3:
                gui.PostQuitMessage(0)
        return 0

    def on_close(hwnd, message, ending, _):
        if message != win.WM_ENDSESSION or ending:
            gui.PostQuitMessage(0)
        return 0

    window = gui.WNDCLASS()
    window.hInstance = win32api.GetModuleHandle(None)
    window.lpszClassName = tray_class(server.PORT)
    window.lpfnWndProc = {
        callback: on_click, win.WM_CLOSE: on_close, win.WM_ENDSESSION: on_close,
        gui.RegisterWindowMessage('TaskbarCreated'): add_icon,
    }
    atom = gui.RegisterClass(window)
    # The packaged desktop app searches for its exact title on a second launch.
    hwnd = gui.CreateWindow(atom, f'{APP_NAME} · 后台服务', 0, 0, 0, 0, 0, 0, 0, window.hInstance, None)
    try:
        add_icon(hwnd)
        try:
            gui.PumpMessages()
        finally:
            gui.Shell_NotifyIcon(gui.NIM_DELETE, (hwnd, 1))
    finally:
        gui.DestroyWindow(hwnd)
        gui.DestroyIcon(icon)
        gui.UnregisterClass(window.lpszClassName, window.hInstance)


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
        serve(tray, open_home='--open' in sys.argv)
    except Exception as exc:
        logging.exception('Tray startup')
        detail = ('后台运行需要 pywin32，可先双击「启动放課後.cmd」在前台使用。'
                  if isinstance(exc, ModuleNotFoundError) and (exc.name or '').startswith('win32') else str(exc))
        ctypes.windll.user32.MessageBoxW(None, f'{APP_NAME} 启动失败。\n{detail}', APP_NAME, 16)
        raise SystemExit(1)
