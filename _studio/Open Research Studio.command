#!/bin/sh
set -eu
cd "$(dirname "$0")"
studio_url='http://127.0.0.1:8765/studio/'
# Reuse the running studio when the launcher is opened a second time.
if /usr/bin/curl --noproxy '*' --silent --fail --max-time 2 "$studio_url" | /usr/bin/grep -q '<title>Research studio · Seunghu Kim</title>'; then
  /usr/bin/open "$studio_url"
else
  exec /usr/bin/env python3 server.py --open
fi
