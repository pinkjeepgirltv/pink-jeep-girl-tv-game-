const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {Server} = require('socket.io');
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const CODE = 'PINK1', PASSWORD = process.env.HOST_PASSWORD || '';
const names = ['Pink Promenade','Glitter Gardens','Dream Cafe','Palm Palace','Rose Boulevard','Jeep Junction','Sunset Suites','Sparkle Square','Miami Marina','Queen’s Court','Diamond Drive','Dream Castle'];
const price = i => 80+(i%4)*20;
const hash = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const same = (a,b) => crypto.timingSafeEqual(Buffer.from(hash(a)),Buffer.from(hash(b)));
const random = () => crypto.randomBytes(24).toString('hex');
const clean = v => String(v||'').trim().replace(/[<>]/g,'').slice(0,24);
let r = null;
const online = new Map();
let bad = [];
function fresh(name,token){return {version:1,players:[player(name||'Pink Jeep Girl',token)],properties:{},turn:0,round:1,phase:'lobby',log:['Welcome to Dream City!']}}
function player(name,token){return {id:random(),name,money:1000,pos:0,properties:[],token:hash(token)}}
function host(){return r?.players[0]}
function checkpoint(){
  const data=Buffer.from(JSON.stringify(r)).toString('base64url');
  const sig=crypto.createHmac('sha256',PASSWORD).update(data).digest('hex');
  return data+'.'+sig;
}
function restore(value){
  if(!PASSWORD||typeof value!=='string'||value.length>60000)return null;
  try{
    const [data,sig,extra]=value.split('.');
    if(extra||!data||!sig||!same(sig,crypto.createHmac('sha256',PASSWORD).update(data).digest('hex')))return null;
    const saved=JSON.parse(Buffer.from(data,'base64url').toString());
    if(saved.version!==1||!Array.isArray(saved.players)||!saved.players.length||saved.players.length>8)return null;
    return saved;
  }catch{return null}
}
function log(message){r.log.push(message);r.log=r.log.slice(-30)}
function worth(p){return p.money+p.properties.reduce((a,i)=>a+price(i),0)}
function state(){return {code:CODE,host:host().id,hostOnline:online.has(host().id),players:r.players.map(({token,...p})=>({...p,online:online.has(p.id),worth:worth(p)})),properties:r.properties,turn:r.turn,round:r.round,phase:r.phase,pending:r.pending,started:r.phase!=='lobby'&&r.phase!=='finished',log:r.log.slice(-8),spaces:names}}
function publish(){
  if(!r)return;
  io.to(CODE).emit('state',state());
  const sid=online.get(host().id);
  if(sid&&PASSWORD)io.to(sid).emit('checkpoint',checkpoint());
}
function attach(s,p,cb){
  const previous=online.get(p.id);
  if(previous&&previous!==s.id){
    const old=io.sockets.sockets.get(previous);
    if(old){old.data.pid=null;old.leave(CODE);old.emit('replaced')}
  }
  s.data.pid=p.id;online.set(p.id,s.id);s.join(CODE);
  cb({ok:true,id:p.id,host:p.id===host().id});publish();
}
function advance(){
  delete r.pending;
  if(r.turn===r.players.length-1){
    if(r.round===5){r.phase='finished';const max=Math.max(...r.players.map(worth));log('Winner: '+r.players.filter(p=>worth(p)===max).map(p=>p.name).join(' & ')+' — $'+max+'!');return}
    r.round++;r.turn=0;
  }else r.turn++;
  r.phase='roll';
}
function validToken(t){return typeof t==='string'&&/^[a-f0-9]{48}$/.test(t)}
io.on('connection',s=>{
  const reply=fn=>(payload,cb)=>{if(typeof cb!=='function')return;try{fn(payload||{},cb)}catch(e){console.error(e.message);cb({error:'Something went wrong. Please try again.'})}};
  const current=()=>r?.players.find(p=>p.id===s.data.pid&&online.get(p.id)===s.id);
  const reject=(cb,error)=>cb({error});
  s.on('enter',reply(({name,token,password,backup,mode},cb)=>{
    if(!validToken(token))return reject(cb,'Open the game in a regular browser.');
    if(current())return attach(s,current(),cb);
    let saved=!r?restore(backup):null;
    let candidate=r||saved;
    let existing=candidate?.players.find(p=>same(p.token,hash(token)));
    if(existing && (r||existing.id===candidate.players[0].id)){
      if(!r)r=saved;
      return attach(s,existing,cb);
    }
    if(mode==='resume')return reject(cb,'Waiting for your saved room. The host may need to reopen it.');
    if(mode==='host'){
      if(!PASSWORD)return reject(cb,'Host password has not been configured on Render.');
      bad=bad.filter(t=>Date.now()-t<60000);
      if(bad.length>=6)return reject(cb,'Too many attempts. Wait one minute.');
      if(typeof password!=='string'||!same(password,PASSWORD)){bad.push(Date.now());return reject(cb,'Incorrect host password.')}
      if(!r)r=saved||fresh(clean(name),token);
      host().token=hash(token);
      return attach(s,host(),cb);
    }
    if(!r||!online.has(host().id))return reject(cb,'Waiting for Pink Jeep Girl to open the room.');
    if(r.phase!=='lobby')return reject(cb,'Game in progress. Please join the next game.');
    if(r.players.length>=8)return reject(cb,'Room is full.');
    name=clean(name);
    if(!name)return reject(cb,'Enter a player name.');
    if(r.players.some(p=>p.name.toLowerCase()===name.toLowerCase()))return reject(cb,'That name is taken.');
    const p=player(name,token);r.players.push(p);log(name+' joined');attach(s,p,cb);
  }));
  s.on('start',reply((_,cb)=>{
    const p=current();if(!p||p.id!==host().id||r.phase!=='lobby')return reject(cb,'Only the host can start.');
    if(r.players.length<2||r.players.some(x=>!online.has(x.id)))return reject(cb,'Invite a player and wait for everyone to connect.');
    r.phase='roll';log('Game started!');publish();cb({ok:true});
  }));
  s.on('roll',reply((_,cb)=>{
    const p=current();if(!p||!online.has(host().id)||r.phase!=='roll'||p.id!==r.players[r.turn].id)return reject(cb,'Wait for your turn.');
    const die=crypto.randomInt(1,7),old=p.pos;p.pos=(p.pos+die)%names.length;
    if(p.pos<old)p.money+=100;
    log(p.name+' rolled '+die+' and landed on '+names[p.pos]);
    if(p.pos===0){p.money+=50;log(p.name+' earned $50!')}
    else if([3,8].includes(p.pos)){const prize=[-60,-30,25,50,75][crypto.randomInt(5)];p.money=Math.max(0,p.money+prize);log('Glam surprise: '+(prize>=0?'+':'')+'$'+Math.abs(prize)+(prize<0?' charge':''))}
    else if(r.properties[p.pos]&&r.properties[p.pos]!==p.id){
      const owner=r.players.find(x=>x.id===r.properties[p.pos]);const rent=Math.min(75,p.money);p.money-=rent;owner.money+=rent;log(p.name+' paid $'+rent+' rent to '+owner.name);
    }else if(!r.properties[p.pos]&&p.money>=price(p.pos)){
      r.pending={index:p.pos,price:price(p.pos)};r.phase='decision';publish();return cb({ok:true,die});
    }
    advance();publish();cb({ok:true,die});
  }));
  s.on('decision',reply(({buy},cb)=>{
    const p=current();if(!p||!online.has(host().id)||r.phase!=='decision'||p.id!==r.players[r.turn].id)return reject(cb,'Wait for your turn.');
    const i=r.pending.index,c=r.pending.price;
    if(buy===true&&p.money>=c&&!r.properties[i]){p.money-=c;p.properties.push(i);r.properties[i]=p.id;log(p.name+' bought '+names[i]+' for $'+c)}
    else log(p.name+' passed.');
    advance();publish();cb({ok:true});
  }));
  s.on('skip',reply((_,cb)=>{
    const p=current();if(!p||p.id!==host().id||!['roll','decision'].includes(r.phase)||online.has(r.players[r.turn].id))return reject(cb,'Only disconnected players can be skipped.');
    log(r.players[r.turn].name+' was skipped.');advance();publish();cb({ok:true});
  }));
  s.on('reset',reply((_,cb)=>{
    const p=current();if(!p||p.id!==host().id)return reject(cb,'Only the host can reset.');
    for(const guest of r.players.slice(1)){
      const sock=io.sockets.sockets.get(online.get(guest.id));
      if(sock){sock.data.pid=null;sock.leave(CODE);sock.emit('newgame')}
      online.delete(guest.id);
    }
    r={version:1,players:[{...p,money:1000,pos:0,properties:[]}],properties:{},turn:0,round:1,phase:'lobby',log:['New game ready!']};
    publish();cb({ok:true});
  }));
  s.on('disconnect',()=>{const id=s.data.pid;if(online.get(id)===s.id){online.delete(id);publish()}});
});
app.get('/',(req,res)=>{
  const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
  const cut=html.indexOf('<script>const s=io()');
  if(cut<0)return res.status(500).send('Game page format changed. Please check index.html.');
  res.type('html').send(html.slice(0,cut)+'<script>'+client.toString().replace(/^function client\(\)\s*\{|\}$/g,'')+'</script></body></html>');
});
function client(){
  const s=io(),$=id=>document.getElementById(id);
  const store=(key,value)=>{try{localStorage.setItem(key,value)}catch{}};
  const get=key=>{try{return localStorage.getItem(key)||''}catch{return ''}};
  let token=get('dc-token');
  if(!token){token=Array.from(crypto.getRandomValues(new Uint8Array(24)),v=>v.toString(16).padStart(2,'0')).join('');store('dc-token',token)}
  let me=null,role='',latest=null,joining=false;
  const invite=location.origin+'/?room=PINK1';
  const emojis=['🚗','🌸','☕','🏝️','🌹','💖','🌅','✨','🌴','👑','💎','🏰'];
  $('code').value='PINK1';$('code').readOnly=true;
  $('name').value=get('dc-name');
  $('code').insertAdjacentHTML('afterend','<div><input id="hostPassword" type="password" placeholder="Host password (host only)" autocomplete="current-password"></div>');
  function send(mode){
    if(joining||!s.connected)return;
    joining=true;
    const name=$('name').value,password=$('hostPassword').value;
    s.timeout(5000).emit('enter',{mode,name,token,password:mode==='host'?password:undefined,backup:get('dc-backup')},(err,r)=>{
      joining=false;
      if(err||!r?.ok){if(mode!=='resume')$('error').textContent=err?'Server did not respond. Try again.':r.error;return}
      me=r.id;role=r.host?'host':'player';store('dc-role',role);store('dc-name',name);$('hostPassword').value='';
      $('lobby').classList.add('hidden');$('game').classList.remove('hidden');
      history.replaceState({},'',location.pathname+'?room=PINK1');
    });
  }
  window.create=()=>send('host');window.join=()=>send('join');
  window.copyLink=async()=>{try{await navigator.clipboard.writeText(invite);$('notice').textContent='Permanent invitation link copied!'}catch{$('notice').textContent='Copy the invitation URL shown above.'}};
  function action(type,payload={}){if(!s.connected)return;s.timeout(5000).emit(type,payload,(err,v)=>{$('notice').textContent=err?'Connection interrupted. Try again.':v.error|| (v.die?'🎲 You rolled '+v.die+'!':'')})}
  function lobby(message){me=null;role='';store('dc-role','');$('game').classList.add('hidden');$('lobby').classList.remove('hidden');$('error').textContent=message}
  s.on('newgame',()=>lobby('A new game is open. Join again!'));
  s.on('replaced',()=>lobby('This seat was opened in another browser.'));
  s.on('checkpoint',v=>store('dc-backup',v));
  s.on('connect',()=>{if(get('dc-role'))send('resume')});
  s.on('disconnect',()=>{me=null;$('notice').textContent='Reconnecting… your seat is saved.'; $('controls').replaceChildren()});
  setInterval(()=>{if(s.connected&&!me&&get('dc-role'))send('resume')},3000);
  function element(tag,text,cls){const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el}
  function button(label,fn){const b=element('button',label);b.onclick=fn;$('controls').append(b)}
  s.on('state',r=>{
    latest=r;const my=r.players.find(p=>p.id===me),turn=r.players[r.turn],isHost=r.host===me;
    if(!my)return;
    $('roomCode').textContent=r.code;$('share').textContent=invite;
    const status=r.phase==='lobby'?'Waiting for the host to start…':r.phase==='finished'?'🏆 Game finished!':!r.hostOnline?'Waiting for the host to reconnect…':'Round '+r.round+' of 5 · '+turn.name+(turn.online?'':' (disconnected)');
    $('turn').textContent=status;$('controls').replaceChildren();
    if(isHost&&r.phase==='lobby')button('▶ Start game',()=>action('start'));
    if(r.hostOnline&&turn?.id===me&&r.phase==='roll')button('🎲 Roll dice',()=>action('roll'));
    if(r.hostOnline&&turn?.id===me&&r.phase==='decision'){button('Buy $'+r.pending.price,()=>action('decision',{buy:true}));button('Pass',()=>action('decision',{buy:false}))}
    if(isHost&&['roll','decision'].includes(r.phase)&&!turn.online)button('Skip disconnected player',()=>action('skip'));
    if(isHost)button('🔄 New game',()=>{if(confirm('Clear this game and its guests?'))action('reset')});
    $('board').replaceChildren(...r.spaces.map((n,i)=>{
      const t=element('div','','tile '+(my.pos===i?'mine':''));
      t.append(element('div',emojis[i],'emoji'),element('b',n),element('div',r.players.find(p=>p.id===r.properties[i])?.name||''),element('div',r.players.filter(p=>p.pos===i).map(p=>p.name).join(', '),'chips'));return t;
    }));
    $('players').replaceChildren(...[...r.players].sort((a,b)=>b.worth-a.worth).map(p=>{
      const el=element('div','','player '+(p.id===turn?.id&&r.started?'current':''));
      el.append(element('b',p.name+(p.id===r.host?' 👑':'')+(p.online?'':' · offline')),element('div','💵 $'+p.money),element('div','🏠 '+p.properties.length+' properties · value $'+p.worth));return el;
    }));
    $('log').replaceChildren(...[...r.log].reverse().map(t=>element('div',t)));
  });
}
server.listen(process.env.PORT||3000,'0.0.0.0',()=>console.log('Dream City running'));
