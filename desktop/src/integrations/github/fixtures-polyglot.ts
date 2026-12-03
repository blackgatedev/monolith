// Fixture data for the harness: a pull request touching many languages (Luau first: Roblox games), plus a
// markdown body with GitHub's own `pl-*` highlighted HTML, an unlabeled fence (auto-detect) and a labeled fence
// GitHub left plain. Exercises syntax highlighting in diffs, the file viewer and rendered markdown.
/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

const SPRINT_LUAU = `--!strict
-- Sprint + dash for the lobby. Server-authoritative stamina.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local Remotes = ReplicatedStorage:WaitForChild("Remotes")
local DASH_COOLDOWN = 1.25
local SPRINT_SPEED: number = 24

export type Stamina = {
	current: number,
	max: number,
	regen: number?,
}

local stamina: { [Player]: Stamina } = {}

--[[
	Dash: impulse along the look vector, clamped by stamina.
]]
local function dash(player: Player, direction: Vector3): boolean
	local character = player.Character
	if not character then return false end
	local root = character:FindFirstChild("HumanoidRootPart") :: BasePart?
	if root == nil then
		return false
	end
	local s = stamina[player]
	if s.current < 20 then
		warn(\`{player.Name} is out of stamina ({s.current}/{s.max})\`)
		return false
	end
	s.current -= 20
	root:ApplyImpulse(direction.Unit * root.AssemblyMass * 60)
	task.delay(DASH_COOLDOWN, function()
		Remotes.DashReady:FireClient(player)
	end)
	return true
end

Players.PlayerAdded:Connect(function(player)
	stamina[player] = { current = 100, max = 100, regen = 8 }
	player.CharacterAdded:Connect(function(character)
		local humanoid = character:WaitForChild("Humanoid") :: Humanoid
		humanoid.WalkSpeed = SPRINT_SPEED
	end)
end)

RunService.Heartbeat:Connect(function(dt)
	for _, s in stamina do
		if s.current >= s.max then continue end
		s.current = math.min(s.max, s.current + (s.regen or 5) * dt)
	end
end)

Remotes.Dash.OnServerInvoke = dash
`;

const CLIENT_OLD = `local UserInputService = game:GetService("UserInputService")
local Remotes = game.ReplicatedStorage.Remotes

UserInputService.InputBegan:Connect(function(input, processed)
	if processed then return end
	if input.KeyCode == Enum.KeyCode.Q then
		Remotes.Dash:InvokeServer(workspace.CurrentCamera.CFrame.LookVector)
	end
end)
`;
const CLIENT_NEW = `local UserInputService = game:GetService("UserInputService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Remotes = ReplicatedStorage:WaitForChild("Remotes")

local DASH_KEY = Enum.KeyCode.Q
local ready = true

UserInputService.InputBegan:Connect(function(input: InputObject, processed: boolean)
	if processed or not ready then return end
	if input.KeyCode == DASH_KEY then
		ready = false
		local ok = Remotes.Dash:InvokeServer(workspace.CurrentCamera.CFrame.LookVector)
		if not ok then ready = true end
	end
end)

Remotes.DashReady.OnClientEvent:Connect(function()
	ready = true
end)
`;

const RUST = `use std::collections::HashMap;

/// Merges two stamina snapshots; the newer timestamp wins.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub at: u64,
    pub values: HashMap<String, f32>,
}

impl Snapshot {
    pub fn merge(mut self, other: &Snapshot) -> Self {
        if other.at > self.at {
            for (k, v) in &other.values {
                self.values.insert(k.clone(), *v);
            }
            self.at = other.at;
        }
        self
    }
}
`;
const PYTHON = `#!/usr/bin/env python3
"""Export the place's analytics to CSV."""
import csv
from dataclasses import dataclass


@dataclass
class Session:
    user_id: int
    seconds: float
    dashes: int = 0


def export(sessions: list[Session], path: str) -> None:
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["user", "seconds", "dashes"])
        for s in sessions:
            if s.seconds < 1.0:  # skip bounces
                continue
            w.writerow([s.user_id, f"{s.seconds:.1f}", s.dashes])
`;
const GO = `package matchmaking

import (
	"context"
	"time"
)

// Queue holds players waiting for a lobby.
type Queue struct {
	players []string
	maxSize int
}

func (q *Queue) Pop(ctx context.Context) ([]string, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(250 * time.Millisecond):
		n := min(len(q.players), q.maxSize)
		out := q.players[:n]
		q.players = q.players[n:]
		return out, nil
	}
}
`;
const DOCKERFILE = `FROM node:26-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "dist/server.js"]
`;
const YAML = `name: Rojo build
on:
  push:
    branches: [main]
jobs:
  build:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - name: Install Rokit tools
        run: rokit install --no-trust-check
      - run: rojo build default.project.json -o game.rbxl # place file
      - run: selene src && stylua --check src
`;
const PROJECT_JSON = `{
  "name": "lobby",
  "tree": {
    "$className": "DataModel",
    "ServerScriptService": { "$path": "src/server" },
    "StarterPlayer": {
      "StarterPlayerScripts": { "$path": "src/client" }
    },
    "ReplicatedStorage": { "$path": "src/shared", "$ignoreUnknownInstances": true }
  },
  "servePort": 34872
}
`;
const PS1 = `# Publishes the place with Open Cloud.
param(
    [Parameter(Mandatory = $true)][string]$ApiKey,
    [int]$PlaceId = 1234567890
)
$ErrorActionPreference = 'Stop'
$uri = "https://apis.roblox.com/universes/v1/places/$PlaceId/versions?versionType=Published"
Invoke-RestMethod -Method Post -Uri $uri -Headers @{ 'x-api-key' = $ApiKey } -InFile ./game.rbxl
Write-Host "Published $PlaceId" -ForegroundColor Green
`;
const SQL = `-- Daily active players per place
SELECT place_id, date_trunc('day', started_at) AS day, COUNT(DISTINCT user_id) AS dau
FROM sessions
WHERE started_at >= NOW() - INTERVAL '30 days'
GROUP BY place_id, day
ORDER BY day DESC
LIMIT 100;
`;
const SH = `#!/usr/bin/env bash
set -euo pipefail
for f in src/**/*.luau; do
  if ! stylua --check "$f" >/dev/null 2>&1; then
    echo "needs formatting: $f"
    exit 1
  fi
done
`;

function added(text: string): { patch: string; additions: number } {
  const lines = text.replace(/\n$/, '').split('\n');
  return { patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`, additions: lines.length };
}
/** A one-hunk patch replacing `a` with `b` (common prefix/suffix as context). */
function modified(a: string, b: string): { patch: string; additions: number; deletions: number } {
  const A = a.replace(/\n$/, '').split('\n'), B = b.replace(/\n$/, '').split('\n');
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const body = [
    ...A.slice(0, pre).map((l) => ` ${l}`),
    ...A.slice(pre, A.length - suf).map((l) => `-${l}`),
    ...B.slice(pre, B.length - suf).map((l) => `+${l}`),
    ...A.slice(A.length - suf).map((l) => ` ${l}`),
  ];
  return { patch: `@@ -1,${A.length} +1,${B.length} @@\n${body.join('\n')}`, additions: B.length - pre - suf, deletions: A.length - pre - suf };
}

const add = (filename: string, text: string): J => ({ filename, status: 'added', deletions: 0, ...added(text) });
export const POLY_FILES: J[] = [
  add('game/src/server/Sprint.server.luau', SPRINT_LUAU),
  { filename: 'game/src/client/Dash.client.luau', status: 'modified', ...modified(CLIENT_OLD, CLIENT_NEW) },
  add('game/default.project.json', PROJECT_JSON),
  add('.github/workflows/rojo.yml', YAML),
  add('tools/publish.ps1', PS1),
  add('tools/format-check.sh', SH),
  add('services/analytics/export.py', PYTHON),
  add('services/analytics/daily.sql', SQL),
  add('services/matchmaking/queue.go', GO),
  add('services/merge/src/snapshot.rs', RUST),
  add('services/Dockerfile', DOCKERFILE),
];

// GitHub-rendered markdown: highlighted blocks use Primer `pl-*` spans inside div.highlight.
const s = (cls: string, t: string) => `<span class="${cls}">${t}</span>`;
const str = (t: string) => s('pl-s', `${s('pl-pds', '"')}${t}${s('pl-pds', '"')}`);
export const POLY_BODY_HTML = `<p>Adds a server-authoritative <strong>sprint + dash</strong> for the lobby, plus the tooling around it (Rojo build, publish script, analytics export).</p>
<h3>Server</h3>
<div class="highlight highlight-source-luau notranslate position-relative overflow-auto" dir="auto"><pre>${s('pl-c', `${s('pl-c', '--')} Server-authoritative stamina`)}
${s('pl-k', 'local')} Players ${s('pl-k', '=')} ${s('pl-c1', 'game')}:${s('pl-c1', 'GetService')}(${str('Players')})
${s('pl-k', 'local')} DASH_COOLDOWN ${s('pl-k', '=')} ${s('pl-c1', '1.25')}

${s('pl-k', 'local')} ${s('pl-k', 'function')} ${s('pl-en', 'dash')}(${s('pl-smi', 'player')}: ${s('pl-v', 'Player')}, ${s('pl-smi', 'direction')}: ${s('pl-v', 'Vector3')}): ${s('pl-c1', 'boolean')}
  ${s('pl-k', 'if')} ${s('pl-k', 'not')} player.${s('pl-smi', 'Character')} ${s('pl-k', 'then')} ${s('pl-k', 'return')} ${s('pl-c1', 'false')} ${s('pl-k', 'end')}
  ${s('pl-c1', 'task')}.${s('pl-c1', 'delay')}(DASH_COOLDOWN, ${s('pl-k', 'function')}() Remotes.${s('pl-smi', 'DashReady')}:${s('pl-en', 'FireClient')}(player) ${s('pl-k', 'end')})
  ${s('pl-k', 'return')} ${s('pl-c1', 'true')}
${s('pl-k', 'end')}</pre></div>
<h3>Client hook (TypeScript tooling)</h3>
<div class="highlight highlight-source-ts notranslate position-relative overflow-auto" dir="auto"><pre>${s('pl-k', 'export')} ${s('pl-k', 'async')} ${s('pl-k', 'function')} ${s('pl-en', 'publish')}${s('pl-kos', '(')}${s('pl-s1', 'placeId')}: ${s('pl-smi', 'number')}${s('pl-kos', ')')}: ${s('pl-smi', 'Promise')}${s('pl-kos', '&lt;')}${s('pl-smi', 'void')}${s('pl-kos', '&gt;')} ${s('pl-kos', '{')}
  ${s('pl-k', 'const')} ${s('pl-s1', 'res')} ${s('pl-c1', '=')} ${s('pl-k', 'await')} ${s('pl-en', 'fetch')}${s('pl-kos', '(')}${s('pl-s', `\`/places/${s('pl-s1', `${s('pl-kos', '${')}${s('pl-s1', 'placeId')}${s('pl-kos', '}')}`)}\``)}${s('pl-kos', ',')} ${s('pl-kos', '{')} ${s('pl-c1', 'method')}: ${s('pl-s', "'POST'")} ${s('pl-kos', '}')}${s('pl-kos', ')')}${s('pl-kos', ';')}
  ${s('pl-k', 'if')} ${s('pl-kos', '(')}${s('pl-c1', '!')}${s('pl-s1', 'res')}${s('pl-kos', '.')}${s('pl-c1', 'ok')}${s('pl-kos', ')')} ${s('pl-k', 'throw')} ${s('pl-k', 'new')} ${s('pl-v', 'Error')}${s('pl-kos', '(')}${s('pl-s', "'publish failed'")}${s('pl-kos', ')')}${s('pl-kos', ';')} ${s('pl-c', '// retried by CI')}
${s('pl-kos', '}')}</pre></div>
<h3>Diff of the tuning table</h3>
<div class="highlight highlight-source-diff notranslate position-relative overflow-auto" dir="auto"><pre>${s('pl-mdr', '@@ -1,3 +1,3 @@')}
 local Tuning = {
${s('pl-md', '-  DashForce = 50,')}
${s('pl-mi1', '+  DashForce = 60,')}
 }</pre></div>
<h3>Labeled fence GitHub left plain</h3>
<pre lang="luau"><code>local Tween = game:GetService("TweenService")
local info = TweenInfo.new(0.25, Enum.EasingStyle.Quint)
for _, part in workspace.Lobby:GetChildren() do
	if part:IsA("BasePart") then
		Tween:Create(part, info, { Transparency = 0.5 }):Play()
	end
end</code></pre>
<h3>Unlabeled fence (auto-detected)</h3>
<pre><code>const ready = new Set&lt;string&gt;();
export function markReady(id: string): boolean {
  if (ready.has(id)) return false;
  ready.add(id);
  return true;
}</code></pre>
<h3>Unlabeled log output (stays plain)</h3>
<pre><code>[12:01:33] Rojo server listening on port 34872
[12:01:35] Synced 41 instances</code></pre>`;
