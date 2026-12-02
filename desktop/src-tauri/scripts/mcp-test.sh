#!/usr/bin/env sh
# Smoke-test the local MCP endpoint of a running Monolith app.
# Usage: scripts/mcp-test.sh <port> <token>
# (Settings shows both; or call bridge.mcp.status() in the devtools console.)
set -e
PORT="${1:?port}"; TOKEN="${2:?token}"
URL="http://127.0.0.1:$PORT/mcp"
rpc() {
  curl -sS -X POST "$URL" -H "Authorization: Bearer $TOKEN" \
    -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
    --data-binary "$1"; echo
}
echo "== initialize";  rpc '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
echo "== initialized (expect HTTP 202)"
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$URL" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  --data-binary '{"jsonrpc":"2.0","method":"notifications/initialized"}'
echo "== ping";        rpc '{"jsonrpc":"2.0","id":2,"method":"ping"}'
echo "== tools/list";  rpc '{"jsonrpc":"2.0","id":3,"method":"tools/list"}'
echo "== list_spaces"; rpc '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_spaces","arguments":{}}}'
echo "== bad token (expect 401)"
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$URL" -H 'Authorization: Bearer nope' -d '{}'
