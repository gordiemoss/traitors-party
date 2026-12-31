'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;

const TASKS = [
  'Get a named Faithful to say the word "pineapple" out loud.',
  'Persuade somebody to swap seats with you.',
  'Get a group photo taken with a named Faithful in the middle.',
  'Ask an innocent, specific question and get a straight answer.',
  'Compliment three different people, sincerely.',
  'Get somebody else to choose the next song.',
  'Move a harmless object to a different room without being noticed.',
  'Get two other players to shake hands or high-five.',
  'Get three different people to say the same word.',
  'Be the last person back into the room after a break.'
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
    clueText: '',
    reveal: null, // {kind:'banish'|'murder', name, role}
    lastTally: null,
    cycle: { stage: 'idle', endsAt: null, pausedRemaining: null, minutes: 30 },
    pendingMurder: null, // {id,name,chosenBy}
    traitorsRevealed: false,
    tasks: [], // 3 shared subtle tasks for the night, no cut-off pressure
    winnerOverride: null, // 'traitors' | 'faithfuls' | null (host edit)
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
    state.announcement = 'The Traitors missed their cut-off. Clue: ' + (state.clueText || CLUES[Math.floor(Math.random() * CLUES.length)]);
    emit('clue', 'Cut-off missed. A clue has been shown on the TV.', 'Round update — check the TV / stay alert.');
  }
}
function setCycle(stage, minutes) {
  state.cycle.stage = stage;
  state.cycle.endsAt = minutes ? Date.now() + minutes * 60000 : null;
  state.cycle.pausedRemaining = null;
  const labels = { countdown: 'Round table in', talk: 'Talk', voting: 'Voting', 'murder-choice': 'Night', morning: 'Morning' };
  state.timer = state.cycle.endsAt ? { label: labels[stage] || stage, endsAt: state.cycle.endsAt } : null;
}
function checkCycle() {
  const c = state.cycle;
  if (!c.endsAt || c.pausedRemaining !== null || Date.now() < c.endsAt) return;
  if (c.stage === 'countdown') {
    state.announcement = 'Round table — vote somebody off';
    setCycle('talk', 2);
    emit('round-table', 'Round table — vote somebody off. 2 minutes to talk.', 'Round table — vote somebody off. 2 minutes to talk.');
  } else if (c.stage === 'talk') {
    state.phase = 'voting'; state.votes.clear(); state.lastTally = null;
    state.announcement = 'Voting is open — vote on your phone.';
    setCycle('voting', null);
    emit('vote', 'Voting is open — vote on your phone.', 'Voting is open — vote on your phone.');
  }
}
function afterBanishment(banishedRole, override) {
  // Gordon's rule: Traitors only murder if none of them was found.
  if (banishedRole === 'traitor' && !override) {
    state.pendingMurder = null;
    setCycle('morning', null);
    emit('no-murder', 'A Traitor was found — no murder tonight.', 'Round update — check the TV / stay alert.');
  } else {
    startMurderChoice();
  }
}
function startMurderChoice() {
  state.pendingMurder = null;
  setCycle('murder-choice', null);
  emit('murder-choice', 'Traitors: privately choose your murder victim on your phone. Either of you can confirm.', 'Round update — check the TV / stay alert.');
}
function issueThreeTasks() {
  state.tasks = [0,1,2].map(i => ({
    id: 'task-' + (state.taskIndex + i),
    text: TASKS[(state.taskIndex + i) % TASKS.length],
    doneBy: null, doneAt: null
  }));
  state.taskIndex += 3;
  state.task = null;
  emit('task', 'Complete all 3 tasks or you cannot win, even if you survive to the end. Your 3 secret tasks: ' + state.tasks.map((t,i)=>(i+1)+'. '+t.text).join(' '),
       'Round update — check the TV / stay alert.');
}
function publicState() {
  checkCycle();
  checkTaskClue();
  return {
    phase: state.phase,
    round: state.round,
    count: state.players.size,
    players: [...state.players.values()].map(p => ({ id: p.id, name: p.name, alive: p.alive, status: p.status || (p.alive?'alive':'out') })),
    aliveCount: [...state.players.values()].filter(p => p.alive).length,
    eliminated: [...state.players.values()].filter(p => !p.alive).map(p => ({
      id: p.id, name: p.name,
      how: p.status === 'murdered' ? 'Murdered' : 'Voted off',
      status: p.status || 'banished',
      // Banished role was revealed at banishment. Murdered role stays
      // hidden until Reveal Traitors.
      role: (p.status === 'banished' || state.traitorsRevealed) ? p.role : null
    })),
    votesCast: state.votes.size,
    timer: state.timer,
    announcement: state.announcement,
    reveal: state.reveal,
    lastTally: state.lastTally,
    taskDone: state.task ? !!state.task.doneBy : null,
    traitorsRevealed: state.traitorsRevealed,
    winner: state.winnerOverride || (state.traitorsRevealed ? (
      ([...state.players.values()].some(p=>p.role==='traitor'&&p.alive) &&
       state.tasks.length>0 && state.tasks.every(t=>t.doneBy)) ? 'traitors' : 'faithfuls') : null),
    winnerReason: state.traitorsRevealed ? (
      state.winnerOverride ? 'Host decision.' :
      ![...state.players.values()].some(p=>p.role==='traitor'&&p.alive) ? 'No Traitor remains.' :
      !(state.tasks.length>0 && state.tasks.every(t=>t.doneBy)) ? 'Tasks incomplete ('+state.tasks.filter(t=>t.doneBy).length+'/'+state.tasks.length+') — Traitors cannot win.' :
      'A Traitor remains and all tasks are done.') : null,
    tasksDone: state.tasks.filter(t=>t.doneBy).length, tasksTotal: state.tasks.length,
    revealedTraitors: state.traitorsRevealed ? [...state.players.values()].filter(p=>p.role==='traitor').map(p=>({name:p.name,status:p.status||(p.alive?'alive':'out')})) : null,
    cycle: { stage: state.cycle.stage, endsAt: state.cycle.endsAt, paused: state.cycle.pausedRemaining !== null, minutes: state.cycle.minutes },
    latestEvent: state.events.length ? { id: state.events[state.events.length-1].id, type: state.events[state.events.length-1].type, at: state.events[state.events.length-1].at } : null,
    serverTime: Date.now()
  };
}
function meState(p) {
  checkTaskClue();
  const base = publicState();
  base.me = { id: p.id, name: p.name, role: p.role, alive: p.alive, status: p.status || (p.alive?'alive':'out') };
  const ev = state.events[state.events.length - 1];
  base.notification = ev ? {
    id: ev.id, type: ev.type, at: ev.at,
    text: p.role === 'traitor' ? ev.traitorText : ev.faithfulText
  } : null;
  base.myVote = state.votes.get(p.id) || null;
  if (p.role === 'traitor') {
    base.fellowTraitors = [...state.players.values()]
      .filter(x => x.role === 'traitor' && x.id !== p.id)
      .map(x => ({ name: x.name, alive: x.alive, status: x.status || (x.alive?'alive':'out') }));
    base.pendingMurder = state.pendingMurder;
    base.tasks = state.tasks;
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
  .elim{border:2px solid #ff5c8a;background:#2a1030}
  .elim .big{color:#ff5c8a}
  .card{background:#141c42;border:1px solid #d4af37;border-radius:14px;padding:16px;margin:14px auto;max-width:640px}
  .hostbtns button{font-size:1rem;padding:10px 14px}
  .editpanel{text-align:left;font-size:1rem}
  .editpanel input,.editpanel select,.editpanel textarea{font-size:1rem;padding:8px;width:auto;max-width:90%}
  .editpanel textarea{width:95%}
  .editpanel .row{border-top:1px solid #d4af37;padding:8px 0}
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
  const alive=s.players.filter(p=>p.alive);
  return '<div class="names">'+(alive.length?alive.map(p=>esc(p.name)).join(' &nbsp;·&nbsp; '):'Nobody left')+'</div>';
}
function eliminatedHtml(s){
  if(!s.eliminated || !s.eliminated.length) return '';
  return '<div class="card elim"><div class="big">ELIMINATED</div>'+
    s.eliminated.map(p=>'<div class="names">'+esc(p.name)+' — '+esc(p.how)+
      (p.role?' — <span class="'+p.role+'">'+p.role.toUpperCase()+'</span>':'')+'</div>').join('')+'</div>';
}
function revealHtml(s){
  if(!s.reveal) return '';
  const r=s.reveal;
  return '<div class="card"><div class="big">'+(r.kind==='banish'?'Banished':'Murdered')+': '+esc(r.name)+'</div>'+
    (r.role?'<div class="role '+r.role+'">'+r.role.toUpperCase()+'</div>':'')+'</div>';
}

/* ---------- HOST ---------- */
let qrDrawn=false; let editOpen=false;
async function hostTick(){
  if(editOpen) return;
  const s = await api('/api/state');
  let h = '<h1>THE TRAITORS</h1>';
  if(s.phase==='lobby'){
    h += '<div class="big">SCAN TO JOIN</div><div id="qr"></div>'+
         '<div>'+esc(location.origin+'/')+'</div>'+
         '<div class="big">'+s.count+' joined</div>'+namesList(s)+eliminatedHtml(s);
  } else {
    h += '<div class="big">Round '+s.round+' — '+s.aliveCount+' alive</div>'+fmtTimer(s.timer)+
         '<div>Cycle: '+esc(s.cycle.stage)+(s.cycle.paused?' (paused)':'')+'</div>'+
         '<div class="announce">'+esc(s.announcement||'')+'</div>'+revealHtml(s)+namesList(s)+eliminatedHtml(s);
    if(s.phase==='voting') h += '<div class="big">Votes cast: '+s.votesCast+'</div>';
    if(s.lastTally) h += '<div class="card">Vote result:<br>'+s.lastTally.map(t=>esc(t.name)+': '+t.votes).join('<br>')+'</div>';
    if(s.taskDone!==null) h += '<div>Secret task: '+(s.taskDone?'completed':'not completed yet')+'</div>';
    if(s.traitorsRevealed && s.revealedTraitors) h += '<div class="card"><div class="big">THE TRAITORS WERE</div>'+
      s.revealedTraitors.map(t=>'<div class="role traitor" style="font-size:2rem">'+esc(t.name)+' <span style="font-size:1.2rem">('+esc(t.status)+')</span></div>').join('')+
      '<div class="big">Tasks completed: '+s.tasksDone+'/'+s.tasksTotal+'</div>'+
      '<div class="role '+(s.winner==='traitors'?'traitor':'faithful')+'">'+(s.winner==='traitors'?'TRAITORS WIN':'FAITHFULS WIN')+'</div>'+
      '<div>'+esc(s.winnerReason||'')+'</div></div>';
  }
  h += '<div class="card hostbtns"><div>HOST CONTROLS</div>';
  if(s.phase==='lobby') h += '<button onclick="hostAct(\\'begin\\')">BEGIN THE GAME</button>';
  else {
    h += '<button onclick="hostAct(\\'timer\\',{minutes:2,label:\\'Talk\\'})">2-min talk timer</button>'+
         '<button onclick="hostAct(\\'timer\\',{minutes:30,label:\\'Round\\'})">30-min round timer</button>'+
         '<button onclick="hostAct(\\'start-vote\\')">Start voting</button>'+
         '<button onclick="hostAct(\\'close-vote\\')">Close vote &amp; banish</button>'+
         '<button onclick="hostAct(\\'new-round\\')">Morning: start next 30-min cycle</button><br>'+
         '<select id="murderSel">'+s.players.filter(p=>p.alive).map(p=>'<option value="'+p.id+'">'+esc(p.name)+'</option>').join('')+'</select>'+
         '<button onclick="hostAct(\\'murder\\',{id:document.getElementById(\\'murderSel\\').value})">Reveal murder</button><br>'+
         '<button onclick="hostAct(\\'back-lobby\\')">Back to QR lobby</button>';
  }
  h += '<button onclick="if(confirm(\\'Clear everyone and start again?\\'))hostAct(\\'reset\\')">Reset / new game</button><br><button onclick="if(confirm(\\'Reveal all Traitors on TV?\\'))hostAct(\\'reveal-traitors\\')">Reveal Traitors</button><button onclick="openEdit()">Edit game (host only)</button></div>';
  app.innerHTML = h;
  if(s.phase==='lobby'){
    const qr = qrcode(0,'M'); qr.addData(location.origin+'/'); qr.make();
    document.getElementById('qr').innerHTML = qr.createSvgTag({cellSize:10, margin:8, scalable:true});
    const svg=document.querySelector('#qr svg'); if(svg){svg.style.width='min(70vw,520px)';svg.style.height='auto';}
  }
}
async function hostAct(action, extra){ await api('/api/host/'+action, extra||{}); hostTick(); }
async function editAct(action, extra){ await api('/api/host/'+action, extra||{}); openEdit(); }
function closeEdit(){ editOpen=false; hostTick(); }
async function openEdit(){
  editOpen=true;
  const s=await api('/api/host/state');
  const sel=(id,val,opts)=>'<select id="'+id+'">'+opts.map(o=>'<option value="'+o+'"'+(o===val?' selected':'')+'>'+o+'</option>').join('')+'</select>';
  let h='<h1>EDIT GAME — HOST ONLY</h1><div class="card editpanel">';
  h+='<button onclick="closeEdit()">Close edits — back to TV screen</button> <button onclick="openEdit()">Refresh</button>';
  h+='<h2>Players</h2>';
  for(const pl of s.players){
    h+='<div class="row"><input id="n-'+pl.id+'" value="'+esc(pl.name)+'"> '+
      sel('r-'+pl.id,pl.role,['faithful','traitor'])+' '+
      sel('st-'+pl.id,pl.status,['alive','banished','murdered'])+
      '<button onclick="savePlayer(\\''+pl.id+'\\')">Save</button>'+
      '<button onclick="editAct(\\'banish\\',{id:\\''+pl.id+'\\'})">Move to Eliminated — voted off</button>'+
      '<button onclick="editAct(\\'banish\\',{id:\\''+pl.id+'\\',overrideMurder:true})">Banish + allow murder anyway</button>'+
      '<button onclick="editAct(\\'murder\\',{id:\\''+pl.id+'\\'})">Move to Eliminated — murdered</button>'+
      '<button onclick="editAct(\\'revive\\',{id:\\''+pl.id+'\\'})">Revive — move back in</button>'+
      '<button onclick="if(confirm(\\'Remove '+esc(pl.name)+'?\\'))editAct(\\'remove-player\\',{id:\\''+pl.id+'\\'})">Remove</button></div>';
  }
  h+='<div class="row"><b>Add player</b> <input id="addName" placeholder="Name"> '+sel('addRole','faithful',['faithful','traitor'])+
     '<button onclick="editAct(\\'add-player\\',{name:document.getElementById(\\'addName\\').value,role:document.getElementById(\\'addRole\\').value})">Add</button></div>';
  h+='<h2>Game</h2><div class="row">Phase '+sel('phase',s.phase,['lobby','playing','voting','ended'])+
     ' Round <input id="round" type="number" value="'+s.round+'" style="width:70px">'+
     '<br>Announcement <input id="announce" value="'+esc(s.announcement||'')+'" style="width:95%">'+
     '<br>Timer label <input id="tLabel" value="Timer"> minutes <input id="tMins" type="number" step="0.1" style="width:80px">'+
     '<button onclick="saveGame()">Save game</button><button onclick="editAct(\\'edit-game\\',{clearTimer:true})">Clear timer</button></div>';
  h+='<h2>Secret task</h2><div class="row"><textarea id="taskText" rows="2">'+esc(s.task?s.task.text:'')+'</textarea>'+
     '<br>Cut-off minutes <input id="taskMins" type="number" value="20" style="width:80px">'+
     '<button onclick="editAct(\\'edit-task\\',{text:document.getElementById(\\'taskText\\').value,cutoffMinutes:document.getElementById(\\'taskMins\\').value})">Save task + notify all phones</button></div>';
  h+='<h2>Clue</h2><div class="row"><input id="clueText" value="'+esc(s.clueText||'')+'" style="width:95%">'+
     '<button onclick="editAct(\\'edit-game\\',{clueText:document.getElementById(\\'clueText\\').value})">Save clue</button>'+
     '<button onclick="editAct(\\'show-clue\\',{clueText:document.getElementById(\\'clueText\\').value})">Show clue on TV now</button></div>';
  h+='<h2>Half-hour cycle</h2><div class="row">Stage: <b>'+esc(s.cycle.stage)+'</b>'+(s.cycle.pausedRemaining!==null&&s.cycle.pausedRemaining!==undefined?' (paused)':'')+
     '<br>Cycle minutes <input id="cycleMins" type="number" step="0.1" value="'+s.cycle.minutes+'" style="width:80px">'+
     '<button onclick="cycleAct(\\'start\\')">Start countdown</button>'+
     '<button onclick="cycleAct(\\'pause\\')">Pause</button>'+
     '<button onclick="cycleAct(\\'resume\\')">Resume</button>'+
     '<button onclick="cycleAct(\\'skip\\')">Skip to next stage</button>'+
     '<button onclick="cycleAct(\\'reset\\')">Reset countdown</button>'+
     '<br>Jump to stage '+sel('cycleStage',s.cycle.stage,['idle','countdown','talk','voting','murder-choice','morning'])+
     '<button onclick="editAct(\\'cycle\\',{op:\\'set-stage\\',stage:document.getElementById(\\'cycleStage\\').value})">Set stage (override)</button>'+
     (s.pendingMurder?'<br>Pending murder chosen: <b>'+esc(s.pendingMurder.name)+'</b> by '+esc(s.pendingMurder.chosenBy)+
       ' <button onclick="editAct(\\'murder\\',{})">Reveal murdered (morning)</button>':'')+
     '</div>';
  h+='<div class="row"><button onclick="if(confirm(\\'Reveal all Traitors on TV?\\'))editAct(\\'reveal-traitors\\')">Reveal Traitors on TV</button>'+
     '<br>Winner override '+sel('winnerOverride',s.winnerOverride||'auto',['auto','traitors','faithfuls'])+
     '<button onclick="editAct(\\'set-winner\\',{winner:document.getElementById(\\'winnerOverride\\').value})">Save winner override</button></div>';
  h+='<button onclick="closeEdit()">Close edits — back to TV screen</button></div>';
  app.innerHTML=h;
}
function savePlayer(id){ editAct('edit-player',{id:id,name:document.getElementById('n-'+id).value,role:document.getElementById('r-'+id).value,status:document.getElementById('st-'+id).value}); }
function saveGame(){ editAct('edit-game',{phase:document.getElementById('phase').value,round:document.getElementById('round').value,announcement:document.getElementById('announce').value,timerLabel:document.getElementById('tLabel').value,timerMinutes:document.getElementById('tMins').value}); }
function addTaskRow(){ const d=document.createElement('div'); d.className='row';
  d.innerHTML='<textarea class="taskText" data-id="" data-done="" rows="2"></textarea><button onclick="this.parentNode.remove()">Remove</button>';
  document.getElementById('taskRows').appendChild(d); }
function saveTasks(){ const tasks=[...document.querySelectorAll('.taskText')].map(el=>({id:el.dataset.id||undefined,text:el.value,doneBy:el.dataset.done||null}));
  editAct('edit-task',{tasks}); }
function cycleAct(op){ editAct('cycle',{op:op,minutes:document.getElementById('cycleMins').value}); }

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
  b.innerHTML='🔔 '+esc(n.text)+'<button onclick="document.getElementById(\\'banner\\').style.display=\\'none\\'">OK</button>';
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
    if(s.tasks && s.tasks.length){
      h+='<div class="card"><div class="big">Your 3 secret tasks</div><p><b>Complete all 3 tasks or you cannot win, even if you survive to the end.</b></p><p>Do them any time tonight — early is fine.</p>'+
        s.tasks.map(t=>'<p>'+(t.doneBy?'✅ ':'⬜ ')+esc(t.text)+
          (t.doneBy?' <i>done by '+esc(t.doneBy)+'</i>':' <button onclick="taskDone(\\''+t.id+'\\')">DONE</button>')+'</p>').join('')+'</div>';
    }
    if(s.cycle && s.cycle.stage==='murder-choice' && s.me.alive){
      h+='<div class="card"><div class="big">Choose murder victim</div>'+
         (s.pendingMurder?'<p>Chosen: '+esc(s.pendingMurder.name)+' (by '+esc(s.pendingMurder.chosenBy)+'). Either Traitor can change it.</p>':'')+
         s.players.filter(p=>p.alive&&p.id!==s.me.id).map(p=>'<button onclick="murderChoice(\\''+p.id+'\\')">'+esc(p.name)+'</button>').join('')+'</div>';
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
  h+='<div class="card"><div>Still in</div>'+namesList(s)+'</div>'+eliminatedHtml(s);
  if('Notification' in window && Notification.permission==='default')
    h+='<button onclick="Notification.requestPermission().then(guestTick)">Turn on phone notifications</button>';
  h+='<button onclick="changeMe()">Change my name or role</button>';
  app.innerHTML=h;
}
async function vote(targetId){ await api('/api/vote',{id:me.id,token:me.token,targetId}); guestTick(); }
async function taskDone(taskId){ await api('/api/task-done',{id:me.id,token:me.token,taskId}); guestTick(); }
async function murderChoice(targetId){ await api('/api/murder-choice',{id:me.id,token:me.token,targetId}); guestTick(); }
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
    if (req.method === 'GET' && url.pathname === '/api/host/state') {
      // Host edit view only. Guest page never calls this; main TV lobby
      // (publicState) still never carries living roles.
      return sendJson(res, 200, {
        phase: state.phase, round: state.round, announcement: state.announcement,
        clueText: state.clueText, timer: state.timer, reveal: state.reveal, cycle: state.cycle, pendingMurder: state.pendingMurder, tasks: state.tasks, winnerOverride: state.winnerOverride,
        task: state.task ? { text: state.task.text, cutoff: state.task.cutoff, doneBy: state.task.doneBy, clueShown: state.task.clueShown } : null,
        players: [...state.players.values()].map(p => ({ id: p.id, name: p.name, role: p.role, alive: p.alive, status: p.status || (p.alive ? 'alive' : 'out') }))
      });
    }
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
      const p = { id: crypto.randomUUID(), name, role, alive: true, status: 'alive', token: crypto.randomUUID() };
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
      const t = state.tasks.find(x => x.id === b.taskId) || state.tasks.find(x => !x.doneBy);
      if (t && !t.doneBy) {
        t.doneBy = p.name; t.doneAt = Date.now();
        const done = state.tasks.filter(x => x.doneBy).length;
        emit('task-done', 'Task done (' + done + '/' + state.tasks.length + '): ' + t.text, 'Round update — check the TV / stay alert.');
      }
      return sendJson(res, 200, { ok: true, tasks: state.tasks });
    }
    if (req.method === 'POST' && url.pathname === '/api/murder-choice') {
      const b = await readBody(req);
      const p = authPlayer(b);
      if (!p || p.role !== 'traitor' || !p.alive) return sendJson(res, 401, { error: 'alive traitors only' });
      const target = state.players.get(b.targetId);
      if (!target || !target.alive || target.role === 'traitor') return sendJson(res, 400, { error: 'bad victim' });
      state.pendingMurder = { id: target.id, name: target.name, chosenBy: p.name };
      emit('murder-chosen', 'Murder chosen: ' + target.name + '. Host reveals at morning.', 'Round update — check the TV / stay alert.');
      return sendJson(res, 200, { ok: true, pendingMurder: state.pendingMurder });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/host/')) {
      const action = url.pathname.slice('/api/host/'.length);
      const b = await readBody(req);
      if (action === 'begin') {
        state.phase = 'playing'; state.round = 1; state.votes.clear();
        state.reveal = null; state.lastTally = null;
        state.announcement = 'The game has begun. Trust no one.';
        setCycle('countdown', state.cycle.minutes); issueThreeTasks();
      } else if (action === 'new-round') {
        state.phase = 'playing'; state.round++; state.votes.clear();
        state.reveal = null; state.lastTally = null;
        state.announcement = 'Round ' + state.round + '.';
        setCycle('countdown', state.cycle.minutes); issueThreeTasks();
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
        let banishedRole = null;
        if (!state.lastTally.length) {
          state.announcement = 'No votes cast. Nobody banished.';
        } else if (state.lastTally.length > 1 && state.lastTally[0].votes === state.lastTally[1].votes) {
          state.announcement = 'A tie. Nobody banished — vote again.';
          state.reveal = null;
        } else {
          const topId = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
          const p = state.players.get(topId);
          p.alive = false; p.status = 'banished';
          banishedRole = p.role;
          state.reveal = { kind: 'banish', name: p.name, role: p.role };
          state.announcement = p.name + ' has been banished.';
        }
        emit('banish', state.announcement + ' Check the TV.', state.announcement + ' Check the TV.');
        afterBanishment(banishedRole, b.overrideMurder);
      } else if (action === 'murder') {
        const p = state.players.get(b.id || (state.pendingMurder && state.pendingMurder.id));
        if (p && p.alive) {
          p.alive = false; p.status = 'murdered';
          state.reveal = { kind: 'murder', name: p.name, role: null }; // murdered role hidden until Reveal Traitors
          state.announcement = p.name + ' did not come to breakfast.';
          state.pendingMurder = null; setCycle('morning', null);
          emit('murder', state.announcement + ' Check the TV.', state.announcement + ' Check the TV.');
        }
      } else if (action === 'edit-player') {
        const p = state.players.get(b.id);
        if (!p) return sendJson(res, 404, { error: 'no such player' });
        if (b.name) p.name = String(b.name).trim().slice(0, 30) || p.name;
        if (b.role === 'traitor' || b.role === 'faithful') p.role = b.role;
        if (['alive', 'banished', 'murdered'].includes(b.status)) {
          p.status = b.status; p.alive = b.status === 'alive';
          if (b.status === 'banished') { state.reveal = { kind: 'banish', name: p.name, role: p.role }; state.announcement = p.name + ' has been banished.'; }
          else if (b.status === 'murdered') { state.reveal = { kind: 'murder', name: p.name, role: null }; state.announcement = p.name + ' did not come to breakfast.'; }
          else if (state.reveal && state.reveal.name === p.name) state.reveal = null;
        }
        emit('update', 'Round update — check the TV / stay alert.', 'Round update — check the TV / stay alert.');
      } else if (action === 'add-player') {
        const name = String(b.name || '').trim().slice(0, 30);
        const role = b.role === 'traitor' ? 'traitor' : 'faithful';
        if (!name) return sendJson(res, 400, { error: 'name required' });
        const p = { id: crypto.randomUUID(), name, role, alive: true, status: 'alive', token: crypto.randomUUID() };
        state.players.set(p.id, p);
        emit('update', 'Round update — check the TV / stay alert.', 'Round update — check the TV / stay alert.');
      } else if (action === 'remove-player') {
        state.players.delete(b.id); state.votes.delete(b.id);
        emit('update', 'Round update — check the TV / stay alert.', 'Round update — check the TV / stay alert.');
      } else if (action === 'banish') {
        const p = state.players.get(b.id);
        if (p) {
          p.alive = false; p.status = 'banished';
          state.reveal = { kind: 'banish', name: p.name, role: b.reveal === false ? null : p.role };
          state.announcement = p.name + ' has been banished.';
          emit('banish', state.announcement + ' Check the TV.', state.announcement + ' Check the TV.');
          afterBanishment(p.role, b.overrideMurder);
        }
      } else if (action === 'revive') {
        const p = state.players.get(b.id);
        if (p) {
          p.alive = true; p.status = 'alive';
          if (state.reveal && state.reveal.name === p.name) state.reveal = null;
          state.announcement = p.name + ' is back in the game.';
          emit('update', state.announcement, state.announcement);
        }
      } else if (action === 'edit-game') {
        if (['lobby', 'playing', 'voting', 'ended'].includes(b.phase)) state.phase = b.phase;
        if (b.round !== undefined && b.round !== '') state.round = Math.max(0, Number(b.round) || 0);
        if (b.announcement !== undefined) state.announcement = String(b.announcement).slice(0, 300);
        if (b.clueText !== undefined) state.clueText = String(b.clueText).slice(0, 300);
        if (b.clearTimer) state.timer = null;
        else if (b.timerMinutes !== undefined && b.timerMinutes !== '')
          state.timer = { label: String(b.timerLabel || 'Timer').slice(0, 40), endsAt: Date.now() + (Number(b.timerMinutes) || 0) * 60000 };
        emit('update', 'Round update — check the TV / stay alert.', 'Round update — check the TV / stay alert.');
      } else if (action === 'edit-task') {
        if (Array.isArray(b.tasks)) {
          state.tasks = b.tasks.filter(t => String(t.text||'').trim()).map((t,i) => ({
            id: t.id || ('task-host-' + Date.now() + '-' + i),
            text: String(t.text).trim().slice(0,500),
            doneBy: t.doneBy || null, doneAt: t.doneAt || null
          }));
        } else if (b.text) {
          state.tasks = [{ id: 'task-host-' + Date.now(), text: String(b.text).slice(0,500), doneBy: null, doneAt: null }];
        }
        emit('task', 'Your secret tasks: ' + state.tasks.map((t,i)=>(i+1)+'. '+t.text+(t.doneBy?' (done)':'')).join(' '),
             'Round update — check the TV / stay alert.');
      } else if (action === 'show-clue') {
        if (b.clueText !== undefined) state.clueText = String(b.clueText).slice(0, 300);
        state.announcement = 'Clue: ' + (state.clueText || CLUES[0]);
        if (state.task) state.task.clueShown = true;
        emit('clue', 'A clue has been shown on the TV.', 'Round update — check the TV / stay alert.');
      } else if (action === 'task-schedule') {
        if (b.op === 'reset-done') { for (const t of state.tasks) { t.doneBy = null; t.doneAt = null; } }
        else issueThreeTasks();
        emit('update', 'Round update — check the TV / stay alert.', 'Round update — check the TV / stay alert.');
      } else if (action === 'set-winner') {
        state.winnerOverride = ['traitors','faithfuls'].includes(b.winner) ? b.winner : null;
        emit('update', 'Round update — check the TV / stay alert.', 'Round update — check the TV / stay alert.');
      } else if (action === 'reveal-traitors') {
        state.traitorsRevealed = true;
        state.phase = 'ended';
        const names = [...state.players.values()].filter(p => p.role === 'traitor').map(p => p.name);
        state.announcement = 'The Traitors were: ' + (names.join(', ') || 'nobody');
        setCycle('idle', null);
        emit('reveal-traitors', state.announcement + '. Check the TV.', state.announcement + '. Check the TV.');
      } else if (action === 'cycle') {
        const c = state.cycle;
        if (b.minutes !== undefined && b.minutes !== '') c.minutes = Math.max(0.01, Number(b.minutes) || 30);
        if (b.op === 'start') { setCycle('countdown', c.minutes); state.announcement = 'Next round table in ' + c.minutes + ' minutes.'; }
        else if (b.op === 'pause' && c.endsAt && c.pausedRemaining === null) { c.pausedRemaining = Math.max(0, c.endsAt - Date.now()); }
        else if (b.op === 'resume' && c.pausedRemaining !== null) { c.endsAt = Date.now() + c.pausedRemaining; c.pausedRemaining = null; if (state.timer) state.timer.endsAt = c.endsAt; }
        else if (b.op === 'skip') { c.endsAt = Date.now() - 1; c.pausedRemaining = null; checkCycle(); }
        else if (b.op === 'reset') { setCycle('countdown', c.minutes); }
        else if (b.op === 'set-stage' && ['idle','countdown','talk','voting','murder-choice','morning'].includes(b.stage)) {
          if (b.stage === 'voting') { state.phase = 'voting'; state.votes.clear(); }
          if (b.stage === 'murder-choice') startMurderChoice();
          else setCycle(b.stage, b.stage === 'countdown' ? c.minutes : b.stage === 'talk' ? 2 : null);
        }
        emit('update', 'Round update — check the TV / stay alert.', 'Round update — check the TV / stay alert.');
      } else if (action === 'back-lobby') {
        state.phase = 'lobby'; state.votes.clear(); state.reveal = null; state.announcement = ''; state.traitorsRevealed = false;
        for (const p of state.players.values()) { p.alive = true; p.status = 'alive'; }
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
