# The Traitors — standalone party game

Zero dependencies. Node.js built-in `http` only. In-memory state (restart = fresh game).
QR code is generated locally in the host browser by the vendored MIT-licensed
`public/qrcode.js` (Kazuhiko Arase) — the join URL is never sent to a third-party QR API.

## Run locally

```bash
cd ~/workspace/traitors-external
node server.js            # PORT env var overrides 3000
```

- Host / TV screen: `http://localhost:3000/?host=1` — big QR code first, lobby names/count, host controls.
- Guests: scan the QR (or open `http://<host>:3000/`) — name + FAITHFUL/TRAITOR, no account, no app.
  Roles never appear on the TV. Traitors see fellow Traitors and one shared secret task
  with a 20-minute cut-off; either Traitor pressing TASK DONE counts for both.
  Missing the cut-off puts a slight, ambiguous clue on the TV.
- Host controls: BEGIN, 2-min talk / 30-min round timers, start voting (phones),
  close vote & banish (role revealed only then; tie = nobody banished),
  murder reveal (pick name), new round + new secret task, back to QR lobby, reset/new game.
- Rejoining with the same name updates that player's role (same player, no duplicate).

## Deploy tonight (pick one)

Any host that runs a Node web service and gives a public HTTPS URL works.
The QR encodes whatever origin the host page is opened on, so open the host
page on the deployed URL and guests get the right address automatically.

Render / Railway / Fly.io style:

```bash
# start command:  node server.js
# the platform sets PORT automatically; no build step, no dependencies to install
```

Quick tunnel from this machine (no deploy, for a same-night test):

```bash
node server.js
# in another terminal, expose port 3000 with your tunnel of choice, e.g.
#   cloudflared tunnel --url http://localhost:3000
# then open  https://<tunnel-host>/?host=1  on the laptop/TV
```

## Notes / limits

- State is in memory in one process: one game at a time; restarting clears it.
- Host controls are not password-protected — keep the `?host=1` URL on the TV only;
  guests only ever get the plain `/` link from the QR.
- Polling every 2 seconds; fine for a party of ~12 on one server.
- Not phone-proven until a real phone scans the QR on the deployed URL and the
  name appears in the TV lobby.

## Simultaneous notifications

Every game event (begin/new round secret task, task done, missed cut-off clue,
voting open, banishment, murder) creates ONE event with ONE timestamp delivered
to every joined phone on its next 1-second poll. Traitors see their shared
secret task in the notification; Faithfuls get neutral cover only —
"Round update — check the TV / stay alert." — no decoy task, nothing to act
strangely about. Phones show a banner, vibrate if available, and can opt in
to browser notifications with the "Turn on phone notifications" button.
