"""Windows tray shared by the optional source launcher and the packaged service."""
import logging
import os

from app_info import APP_ID, APP_NAME

DESKTOP_TRAY = f'{APP_ID}.BrowserTray'
OPEN_BROWSER = 0x8001  # WM_APP + 1, no arguments or URL from the sender.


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


def tray(url, *, open_url=None, check=False):
    import server
    import win32api
    import win32con as win
    import win32gui as gui

    desktop = open_url is not None
    if not desktop:
        import webbrowser
        open_url = webbrowser.open
    callback = win.WM_USER + 1
    icon = gui.LoadImage(0, str(server.ROOT/'windows'/f'{APP_NAME}.ico'),
                         win.IMAGE_ICON, 0, 0, win.LR_LOADFROMFILE | win.LR_DEFAULTSIZE)

    def add_icon(hwnd, *_):
        if check:
            return 0
        flags = gui.NIF_ICON | gui.NIF_MESSAGE | gui.NIF_TIP
        gui.Shell_NotifyIcon(gui.NIM_ADD, (hwnd, 1, flags, callback, icon, f'{APP_NAME} · {url}'))
        return 0

    def open_home(hwnd, *_):
        try:
            open_url(url)
        except OSError:
            logging.exception('Browser launch failed')
            if not check:
                gui.MessageBox(hwnd, f'请在浏览器中打开 {url}，可在托盘中停止服务。', APP_NAME, win.MB_ICONWARNING)
        return 0

    def on_click(hwnd, message, identifier, event):
        if event == win.WM_LBUTTONDBLCLK:
            open_home(hwnd)
        elif event == win.WM_RBUTTONUP:
            menu = gui.CreatePopupMenu()
            try:
                hd = server.auto_covers.hd.snapshot()
                label = f"高清图已检查 {hd['checked']:,} / {hd['total']:,}，已缓存 {hd['cached']:,} 部"
                gui.AppendMenu(menu, win.MF_GRAYED, 0, label)
                gui.AppendMenu(menu, win.MF_SEPARATOR, 0, '')
                gui.AppendMenu(menu, win.MF_STRING, 1, f'打开{APP_NAME}')
                if desktop:
                    gui.AppendMenu(menu, win.MF_STRING, 4, '打开收藏与备份目录')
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
                open_home(hwnd)
            elif choice == 2:
                os.startfile(server.posters.ORIGINALS)
            elif choice == 3:
                gui.PostQuitMessage(0)
            elif choice == 4:
                os.startfile(server.USER_DATA)
        return 0

    def on_close(hwnd, message, ending, _):
        if message != win.WM_ENDSESSION or ending:
            gui.PostQuitMessage(0)
        return 0

    window = gui.WNDCLASS()
    window.hInstance = win32api.GetModuleHandle(None)
    window.lpszClassName = (f'{DESKTOP_TRAY}.Test.{os.getpid()}' if check else
                            DESKTOP_TRAY if desktop else tray_class(server.PORT))
    window.lpfnWndProc = {
        callback: on_click, win.WM_CLOSE: on_close, win.WM_ENDSESSION: on_close,
        gui.RegisterWindowMessage('TaskbarCreated'): add_icon,
    }
    if desktop:
        window.lpfnWndProc[OPEN_BROWSER] = open_home
    atom = gui.RegisterClass(window)
    hwnd = gui.CreateWindow(atom, f'{APP_NAME} · 后台服务', 0, 0, 0, 0, 0, 0, 0, window.hInstance, None)
    try:
        add_icon(hwnd)
        try:
            if desktop:
                gui.PostMessage(hwnd, OPEN_BROWSER, 0, 0)
            if check:
                gui.PostMessage(hwnd, win.WM_CLOSE, 0, 0)
            gui.PumpMessages()
        finally:
            if not check:
                gui.Shell_NotifyIcon(gui.NIM_DELETE, (hwnd, 1))
    finally:
        gui.DestroyWindow(hwnd)
        gui.DestroyIcon(icon)
        gui.UnregisterClass(window.lpszClassName, window.hInstance)
