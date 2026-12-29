"""Shared product and Windows package names. Importing this must not open a profile."""

APP_NAME = '放課後'
VERSION = '1.1.0'
WINDOW_HOST = f'{APP_NAME}.Window.exe'
WINDOWS_PACKAGE = f'{APP_NAME}-{VERSION}-win-x64'

# Stable across display name changes, including existing profiles and running instances.
APP_ID = 'AniTrace'
USER_AGENT = f'{APP_ID}/{VERSION}'
