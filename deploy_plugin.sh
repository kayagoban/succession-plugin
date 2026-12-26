#!/bin/sh
# deploy_plugin.sh — build, stage to the browser's load path.
# The reload itself is a chrome://extensions act (or ask the custodian).
set -e
cd "$(dirname "$0")"
node build.mjs
rm -rf /tmp/plugin-dist && cp -r dist /tmp/plugin-dist
echo "staged to /tmp/plugin-dist — reload in chrome://extensions (or say the word)"
