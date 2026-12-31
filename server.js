'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;

const TASKS = [
  'Get a named Faithful to say the word "pineapple" out loud.',
  'Move a harmless object to a different room without being noticed.',
  'Get two other players to shake hands or high-five.',
  'Persuade somebody to swap seats with you.',
  'Get a group photo taken with a named Faithful in the middle.',
  'Get three different people to say the same word.',
  'Compliment three different people, sincerely.',
  'Be the last person back into the room after a break.',
  'Get somebody else to choose the next song.',
  'Ask an innocent, specific question and get a straight answer.'
];
const CLUES = [
  'A Traitor was seen lingering near the drinks.',
  'A Traitor has been unusually helpful tonight.',
  'A Traitor laughed a fraction too late at a joke.',
  'A Traitor has been watching the room more than joining in.'
];

let state;
function freshState() {
  return {
    phase: 'lobby', // lobby | playing | voting | ended
    round: 0,
    players: new Map(), // id -> {id,name,role,alive,token}
    votes: new Map(), // voterId -> targetId
    task: null, // {text, cutoff, doneBy, doneAt, clueShown}
    taskIndex: 0,
    timer: null, // {label, endsAt}
    announcement: '',
    reveal: null, // {kind:'banish'|'murder', name, role}
    lastTally: null,
    events: [], // {id,type,at,traitorText,faithfulText} — simultaneous phone notifications
    eventSeq: 0
  };
}
state = freshState();

function newTask(minutes) {
  const text = TASKS[state.taskIndex % TASKS.length];
  state.taskIndex++;
  state.task = { text, cutoff: Date.now() + (minutes || 20) * 60000, doneBy: null, doneAt: null, clueShown: false };
}
function emit(type, traitorText, faithfulText) {
  // One event, one timestamp, delivered to every phone on its next poll.
  // Traitors get the real content; Faithfuls get neutral cover at the same
  // moment so checking a phone gives nothing away. No decoy tasks.
  state.eventSeq++;
  state.events.push({ id: state.eventSeq, type, at: Date.now(), traitorText, faithfulText });
  if (state.events.length > 50) state.events = state.events.slice(-50);
}
function checkTaskClue() {
  const t = state.task;
  if (t && !t.doneBy && !t.clueShown && Date.now() > t.cutoff && state.phase !== 'lobby') {
    t.clueShown = true;
    state.announcement = 'The Traitors missed their cut-off. Clue: ' + CLUES[Math.floor(Math.random() * CLUES.length)];
    emit('clue', 'Cut-off missed. A clue has been shown on the TV.', 'Round update — check the TV / stay alert.');
  }
}
function publicState() {
  checkTaskClue();
  return {
    phase: state.phase,
    round: state.round,
    count: state.players.size,
    players: [...state.players.values()].map(p => ({ id: p.id, name: p.name, alive: p.alive })),
    aliveCount: [...state.players.values()].filter(p => p.alive).length,
    votesCast: state.votes.size,
    timer: state.timer,
    announcement: state.announcement,
    reveal: state.reveal,
    lastTally: state.lastTally,
    taskDone: state.task ? !!state.task.doneBy : null,
    latestEvent: state.events.length ? { id: state.events[state.events.length-1].id, type: state.events[state.events.length-1].type, at: state.events[state.events.length-1].at } : null,
    serverTime: Date.now()
  };
}
function meState(p) {
  checkTaskClue();
  const base = publicState();
  base.me = { id: p.id, name: p.name, role: p.role, alive: p.alive };
  const ev = state.events[state.events.length - 1];
  base.notification = ev ? {
    id: ev.id, type: ev.type, at: ev.at,
    text: p.role === 'traitor' ? ev.traitorText : ev.faithfulText
  } : null;
  base.myVote = state.votes.get(p.id) || null;
  if (p.role === 'traitor') {
    base.fellowTraitors = [...state.players.values()]
      .filter(x => x.role === 'traitor' && x.id !== p.id)
      .map(x => ({ name: x.name, alive: x.alive }));
    base.task = state.task ? {
      text: state.task.text, cutoff: state.task.cutoff,
      doneBy: state.task.doneBy, doneAt: state.task.doneAt, clueShown: state.task.clueShown
    } : null;
  }
  return base;
}
function authPlayer(body) {
  const p = state.players.get(body.id);
  if (!p || p.token !== body.token) return null;
  return p;
}

function sendJson(res, code, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(data);
}
function readBody(req) {
  return new Promise(resolve => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}

const HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>The Traitors</title>
<script src="/qrcode.js"></script>
<style>
  body{margin:0;font-family:Georgia,serif;background:#0b1026;color:#f5edd8;text-align:center;padding:16px;box-sizing:border-box}
  h1{color:#d4af37;letter-spacing:4px;margin:8px 0}
  .big{font-size:2rem} button{font-family:inherit;font-size:1.2rem;padding:14px 22px;margin:6px;border-radius:12px;border:2px solid #d4af37;background:#16204d;color:#f5edd8;cursor:pointer}
  button:active{background:#d4af37;color:#0b1026}
  input,select{font-size:1.4rem;padding:12px;border-radius:10px;border:2px solid #d4af37;width:min(90vw,420px);text-align:center}
  #qr{background:#fff;padding:16px;display:inline-block;border-radius:12px;line-height:0}
  .names{font-size:1.6rem;line-height:1.7}
  .dead{opacity:.45;text-decoration:line-through}
  .role{font-size:3rem;font-weight:bold}
  .traitor{color:#ff5c8a}.faithful{color:#7fd4ff}
  .card{background:#141c42;border:1px solid #d4af37;border-radius:14px;padding:16px;margin:14px auto;max-width:640px}
  .hostbtns button{font-size:1rem;padding:10px 14px}
  #timer{font-size:3rem;color:#d4af37}
  .announce{font-size:1.5rem;color:#ffe9a8;min-height:1.6em}
  #banner{display:none;position:fixed;top:0;left:0;right:0;z-index:99;background:#d4af37;color:#0b1026;
    font-size:1.3rem;font-weight:bold;padding:16px 12px;box-shadow:0 4px 18px rgba(0,0,0,.5)}
  #banner button{font-size:1rem;padding:6px 14px;margin:0 0 0 10px;border-color:#0b1026}
</style></head><body>
<div id="banner"></div><div id="app">Loading…</div>
<script>
const isHost = new URLSearchParams(location.search).has('host');
const app = document.getElementById('app');
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path, body){
  const r = await fetch(path, body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : undefined);
  return r.json();
}
function fmtTimer(t){
  if(!t) return '';
  const left = Math.max(0, Math.round((t.endsAt - Date.now())/1000));
  return '<div id="timer">'+esc(t.label)+' '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0')+'</div>';
}
function namesList(s){
  return '<div class="names">'+s.players.map(p=>'<span class="'+(p.alive?'':'dead')+'">'+esc(p.name)+'</span>').join(' &nbsp;·&nbsp; ')+'</div>';
}
function revealHtml(s){
  if(!s.reveal) return '';
  const r=s.reveal;
  return '<div class="card"><div class="big">'+(r.kind==='banish'?'Banished':'Murdered')+': '+esc(r.name)+'</div>'+
    (r.role?'<div class="role '+r.role+'">'+r.role.toUpperCase()+'</div>':'')+'</div>';
}

/* ---------- HOST ---------- */
let qrDrawn=false;
async function hostTick(){
  const s = await api('/api/state');
  let h = '<h1>THE TRAITORS</h1>';
  if(s.phase==='lobby'){
    h += '<div class="big">SCAN TO JOIN</div><div id="qr"></div>'+
         '<div>'+esc(location.origin+'/')+'</div>'+
         '<div class="big">'+s.count+' joined</div>'+namesList(s);
  } else {
    h += '<div class="big">Round '+s.round+' — '+s.aliveCount+' alive</div>'+fmtTimer(s.timer)+
         '<div class="announce">'+esc(s.announcement||'')+'</div>'+revealHtml(s)+namesList(s);
    if(s.phase==='voting') h += '<div class="big">Votes cast: '+s.votesCast+'</div>';
    if(s.lastTally) h += '<div class="card">Vote result:<br>'+s.lastTally.map(t=>esc(t.name)+': '+t.votes).join('<br>')+'</div>';
    if(s.taskDone!==null) h += '<div>Secret task: '+(s.taskDone?'completed':'not completed yet')+'</div>';
  }
  h += '<div class="card hostbtns"><div>HOST CONTROLS</div>';
  if(s.phase==='lobby') h += '<button onclick="hostAct(\\'begin\\')">BEGIN THE GAME</button>';
  else {
    h += '<button onclick="hostAct(\\'timer\\',{minutes:2,label:\\'Talk\\'})">2-min talk timer</button>'+
         '<button onclick="hostAct(\\'timer\\',{minutes:30,label:\\'Round\\'})">30-min round timer</button>'+
         '<button onclick="hostAct(\\'start-vote\\')">Start voting</button>'+
         '<button onclick="hostAct(\\'close-vote\\')">Close vote &amp; banish</button>'+
         '<button onclick="hostAct(\\'new-round\\')">New round + new secret task</button><br>'+
         '<select id="murderSel">'+s.players.filter(p=>p.alive).map(p=>'<option value="'+p.id+'">'+esc(p.name)+'</option>').join('')+'</select>'+
         '<button onclick="hostAct(\\'murder\\',{id:document.getElementById(\\'murderSel\\').value})">Reveal murder</button><br>'+
         '<button onclick="hostAct(\\'back-lobby\\')">Back to QR lobby</button>';
  }
  h += '<button onclick="if(confirm(\\'Clear everyone and start again?\\'))hostAct(\\'reset\\')">Reset / new game</button></div>';
  app.innerHTML = h;
  if(s.phase==='lobby'){
    const qr = qrcode(0,'M'); qr.addData(location.origin+'/'); qr.make();
    document.getElementById('qr').innerHTML = qr.createSvgTag({cellSize:10, margin:8, scalable:true});
    const svg=document.querySelector('#qr svg'); if(svg){svg.style.width='min(70vw,520px)';svg.style.height='auto';}
  }
}
async function hostAct(action, extra){ await api('/api/host/'+action, extra||{}); hostTick(); }

/* ---------- GUEST ---------- */
let me = JSON.parse(localStorage.getItem('traitors-me')||'null');
function joinForm(msg){
  app.innerHTML = '<h1>THE TRAITORS</h1>'+(msg?'<div class="announce">'+esc(msg)+'</div>':'')+
    '<p class="big">Your name</p><input id="name" autocomplete="off" maxlength="30"><p class="big">You are a…</p>'+
    '<button onclick="join(\\'faithful\\')">FAITHFUL</button><button onclick="join(\\'traitor\\')">TRAITOR</button>';
}
async function join(role){
  const name=document.getElementById('name').value.trim();
  if(!name){ alert('Type your name first'); return; }
  const r=await api('/api/join',{name,role});
  if(r.error){ alert(r.error); return; }
  me={id:r.id,token:r.token}; localStorage.setItem('traitors-me',JSON.stringify(me));
  guestTick();
}
let lastEventId = Number(localStorage.getItem('traitors-last-event')||0);
let eventBaselineSet = lastEventId > 0;
function showNotification(n){
  const b=document.getElementById('banner');
  b.innerHTML='🔔 '+esc(n.text)+'<button onclick="document.getElementById(\'banner\').style.display=\'none\'">OK</button>';
  b.style.display='block';
  if(navigator.vibrate) navigator.vibrate([200,100,200]);
  if('Notification' in window && Notification.permission==='granted'){
    try{ new Notification('The Traitors', {body:n.text}); }catch(e){}
  }
}
async function guestTick(){
  if(!me){ joinForm(); return; }
  const s=await api('/api/me?id='+encodeURIComponent(me.id)+'&token='+encodeURIComponent(me.token));
  if(s.error){ me=null; localStorage.removeItem('traitors-me'); joinForm('Game was reset — join again.'); return; }
  if(s.notification){
    if(!eventBaselineSet){ lastEventId=s.notification.id; eventBaselineSet=true; localStorage.setItem('traitors-last-event',String(lastEventId)); }
    else if(s.notification.id>lastEventId){
      lastEventId=s.notification.id; localStorage.setItem('traitors-last-event',String(lastEventId));
      showNotification(s.notification);
    }
  }
  let h='<h1>THE TRAITORS</h1><div class="big">You\\'re in, '+esc(s.me.name)+'.</div>'+
    '<div class="role '+s.me.role+'">'+s.me.role.toUpperCase()+'</div>';
  if(!s.me.alive) h+='<div class="big">You are out of the game. Watch quietly.</div>';
  h+='<div class="announce">'+esc(s.announcement||'')+'</div>'+fmtTimer(s.timer)+revealHtml(s);
  if(s.phase==='lobby') h+='<div>'+s.count+' joined so far. Waiting for the host to begin.</div>';
  if(s.me.role==='traitor'){
    h+='<div class="card"><div class="big">Fellow Traitors</div>'+
       (s.fellowTraitors.length?s.fellowTraitors.map(f=>esc(f.name)+(f.alive?'':' (out)')).join('<br>'):'None yet')+'</div>';
    if(s.task){
      const left=Math.max(0,Math.round((s.task.cutoff-Date.now())/1000));
      h+='<div class="card"><div class="big">Secret task</div><p>'+esc(s.task.text)+'</p>'+
         (s.task.doneBy?'<p>Done by '+esc(s.task.doneBy)+'.</p>'
           :'<p>Cut-off in '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0')+'</p><button onclick="taskDone()">TASK DONE</button>')+'</div>';
    }
  } else {
    h+='<div class="card">Stay sharp. Watch for anyone acting strangely.</div>';
  }
  if(s.phase==='voting' && s.me.alive){
    h+='<div class="card"><div class="big">Vote to banish</div>'+
       s.players.filter(p=>p.alive&&p.id!==s.me.id).map(p=>
         '<button onclick="vote(\\''+p.id+'\\')"'+(s.myVote===p.id?' style="background:#d4af37;color:#0b1026"':'')+'>'+esc(p.name)+'</button>').join('')+
       '<div>Votes cast: '+s.votesCast+'</div></div>';
  }
  h+='<div class="card"><div>Still in</div>'+namesList(s)+'</div>';
  if('Notification' in window && Notification.permission==='default')
    h+='<button onclick="Notification.requestPermission().then(guestTick)">Turn on phone notifications</button>';
  h+='<button onclick="changeMe()">Change my name or role</button>';
  app.innerHTML=h;
}
async function vote(targetId){ await api('/api/vote',{id:me.id,token:me.token,targetId}); guestTick(); }
async function taskDone(){ await api('/api/task-done',{id:me.id,token:me.token}); guestTick(); }
function changeMe(){ joinForm('Rejoin with the same name to update your role.'); }

if(isHost){ hostTick(); setInterval(hostTick,2000); }
else { guestTick(); setInterval(()=>{ if(me) guestTick(); },1000); }
</script></body></html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(HTML);
    }
    if (req.method === 'GET' && url.pathname === '/qrcode.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'public, max-age=86400' });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'qrcode.js')));
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, publicState());
    if (req.method === 'GET' && url.pathname === '/api/me') {
      const p = authPlayer({ id: url.searchParams.get('id'), token: url.searchParams.get('token') });
      if (!p) return sendJson(res, 401, { error: 'not joined' });
      return sendJson(res, 200, meState(p));
    }
    if (req.method === 'POST' && url.pathname === '/api/join') {
      const b = await readBody(req);
      const name = String(b.name || '').trim().slice(0, 30);
      const role = b.role === 'traitor' ? 'traitor' : b.role === 'faithful' ? 'faithful' : null;
      if (!name || !role) return sendJson(res, 400, { error: 'name and role required' });
      const existing = [...state.players.values()].find(p => p.name.toLowerCase() === name.toLowerCase());
      if (existing) { existing.role = role; return sendJson(res, 200, { id: existing.id, token: existing.token }); }
      const p = { id: crypto.randomUUID(), name, role, alive: true, token: crypto.randomUUID() };
      state.players.set(p.id, p);
      return sendJson(res, 200, { id: p.id, token: p.token });
    }
    if (req.method === 'POST' && url.pathname === '/api/vote') {
      const b = await readBody(req);
      const p = authPlayer(b);
      if (!p || !p.alive) return sendJson(res, 401, { error: 'not an alive player' });
      if (state.phase !== 'voting') return sendJson(res, 400, { error: 'voting is not open' });
      const target = state.players.get(b.targetId);
      if (!target || !target.alive || target.id === p.id) return sendJson(res, 400, { error: 'bad target' });
      state.votes.set(p.id, target.id);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/task-done') {
      const b = await readBody(req);
      const p = authPlayer(b);
      if (!p || p.role !== 'traitor') return sendJson(res, 401, { error: 'traitors only' });
      if (state.task && !state.task.doneBy) {
        state.task.doneBy = p.name; state.task.doneAt = Date.now();
        state.announcement = 'The Traitors have earned their murder.';
        emit('task-done', 'Task done. You have earned your murder.', 'Round update — check the TV / stay alert.');
      }
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/host/')) {
      const action = url.pathname.slice('/api/host/'.length);
      const b = await readBody(req);
      if (action === 'begin') {
        state.phase = 'playing'; state.round = 1; state.votes.clear();
        state.reveal = null; state.lastTally = null;
        state.announcement = 'The game has begun. Trust no one.';
        newTask(20);
        emit('task', 'Secret task: ' + state.task.text, 'Round update — check the TV / stay alert.');
      } else if (action === 'new-round') {
        state.phase = 'playing'; state.round++; state.votes.clear();
        state.reveal = null; state.lastTally = null;
        state.announcement = 'Round ' + state.round + '.';
        newTask(20);
        emit('task', 'Secret task: ' + state.task.text, 'Round update — check the TV / stay alert.');
      } else if (action === 'timer') {
        state.timer = { label: String(b.label || 'Timer'), endsAt: Date.now() + (Number(b.minutes) || 2) * 60000 };
      } else if (action === 'start-vote') {
        state.phase = 'voting'; state.votes.clear(); state.lastTally = null;
        state.announcement = 'Round table. Vote on your phones.';
        emit('vote', 'Voting is open — vote on your phone.', 'Voting is open — vote on your phone.');
      } else if (action === 'close-vote') {
        const tally = new Map();
        for (const t of state.votes.values()) tally.set(t, (tally.get(t) || 0) + 1);
        state.lastTally = [...tally.entries()]
          .map(([id, votes]) => ({ name: state.players.get(id)?.name || '?', votes }))
          .sort((a, b) => b.votes - a.votes);
        state.phase = 'playing';
        if (!state.lastTally.length) {
          state.announcement = 'No votes cast. Nobody banished.';
        } else if (state.lastTally.length > 1 && state.lastTally[0].votes === state.lastTally[1].votes) {
          state.announcement = 'A tie. Nobody banished — vote again.';
          state.reveal = null;
        } else {
          const topId = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
          const p = state.players.get(topId);
          p.alive = false;
          state.reveal = { kind: 'banish', name: p.name, role: p.role };
          state.announcement = p.name + ' has been banished.';
        }
        emit('banish', state.announcement + ' Check the TV.', state.announcement + ' Check the TV.');
      } else if (action === 'murder') {
        const p = state.players.get(b.id);
        if (p && p.alive) {
          p.alive = false;
          state.reveal = { kind: 'murder', name: p.name, role: p.role };
          state.announcement = p.name + ' did not come to breakfast.';
          emit('murder', state.announcement + ' Check the TV.', state.announcement + ' Check the TV.');
        }
      } else if (action === 'back-lobby') {
        state.phase = 'lobby'; state.votes.clear(); state.reveal = null; state.announcement = '';
        for (const p of state.players.values()) p.alive = true;
      } else if (action === 'reset') {
        state = freshState();
      } else {
        return sendJson(res, 404, { error: 'unknown host action' });
      }
      return sendJson(res, 200, publicState());
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  } catch (e) {
    sendJson(res, 500, { error: String(e && e.message || e) });
  }
});

server.listen(PORT, () => {
  console.log('Traitors running on port ' + PORT);
  console.log('Host/TV:  http://localhost:' + PORT + '/?host=1');
  console.log('Guests:   http://localhost:' + PORT + '/');
});
