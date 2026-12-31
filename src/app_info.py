"""Product metadata and public assets. Importing this must not open a profile."""

APP_NAME = '放課後'
VERSION = '1.3.0'
WINDOWS_PACKAGE = f'{APP_NAME}-{VERSION}-win-x64'

# Stable across display name changes, including existing profiles and running instances.
APP_ID = 'AniTrace'
USER_AGENT = f'{APP_ID}/{VERSION}'

# Only these bundled web assets are served directly by the local HTTP server.
PUBLIC_ASSETS = ('index.html app.js discovery.js crops.js showcase.js downloads.js icons.js preferences.js share.js '
                 'motion.js motion.css style.css extra.css discovery.css showcase.css preferences.css schedule.css '
                 'share.css logo.svg lucide-LICENSE')
