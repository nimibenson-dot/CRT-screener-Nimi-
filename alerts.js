const fs=require('fs');
const {TELEGRAM_BOT_TOKEN:token,TELEGRAM_CHAT_ID:chat,TEST}=process.env;
const MARKETS={frxEURUSD:'EURUSD',frxGBPUSD:'GBPUSD',frxXAUUSD:'Gold',cryBTCUSD:'Bitcoin',cryETHUSD:'Ethereum'};
const FRAMES={3600:'1-hour',14400:'4-hour'};
// Estimates: change to match your broker
const SPREAD={frxEURUSD:0.0001,frxGBPUSD:0.00015,frxXAUUSD:0.35,cryBTCUSD:30,cryETHUSD:2};
const BUFFER=0.2,MIN_STOP=0.5,MIN_R=1.5;
const dp=s=>s.startsWith('frx')&&s!=='frxXAUUSD'?5:2;
const lagos=t=>new Date(t*1000).toLocaleString('en-GB',{timeZone:'Africa/Lagos',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const span=s=>{const m=Math.max(0,Math.round(s/60));return m<60?`${m}m`:`${Math.floor(m/60)}h ${m%60}m`};

async function send(text){
  const r=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chat,text})});
  if(!r.ok)throw new Error('Telegram refused the message: '+r.status+' '+await r.text());
}
function candles(symbol,granularity){
  return new Promise((res,rej)=>{
    const ws=new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');
    const t=setTimeout(()=>{ws.close();rej(new Error('Deriv timed out'))},30000);
    ws.onopen=()=>ws.send(JSON.stringify({ticks_history:symbol,style:'candles',granularity,count:5000,end:'latest'}));
    ws.onerror=()=>{clearTimeout(t);rej(new Error('Could not connect to Deriv'))};
    ws.onmessage=e=>{clearTimeout(t);ws.close();const m=JSON.parse(e.data);m.candles?res(m.candles):rej(new Error(m.error?.message||'No candles'))};
  });
}
function atr(c){
  const s=c.slice(-15);
  let sum=0;
  for(let i=1;i<s.length;i++){
    const h=+s[i].high,l=+s[i].low,pc=+s[i-1].close;
    sum+=Math.max(h-l,Math.abs(h-pc),Math.abs(l-pc));
  }
  return sum/(s.length-1);
}
function setup(c,spread){
  if(c.length<16)return null;
  const [a,b,x]=c.slice(-3),ah=+a.high,al=+a.low,bh=+b.high,bl=+b.low,close=+b.close,now=+x.close;
  const up=bl<al&&bh<=ah&&close>al,dn=bh>ah&&bl>=al&&close<ah;
  if(!up&&!dn)return null;
  const wick=up?bl:bh,target=up?ah:al;
  if(up?(+x.low<=wick||+x.high>=target):(+x.high>=wick||+x.low<=target))return null;
  const range=atr(c.slice(0,-1));
  const stop=up?wick-BUFFER*range:wick+BUFFER*range+spread;
  const entry=up?now+spread:now;
  const risk=Math.abs(entry-stop);
  const reward=up?target-entry:now-target;
  const r=reward/risk;
  if(!((up?entry>stop:stop>entry)&&risk>=MIN_STOP*range&&r>=MIN_R))return null;
  return {up,stop,target,now,entry,risk,reward,r,epoch:b.epoch,from:x.epoch};
}
function result(o,c){
  const sp=SPREAD[o.symbol];
  for(const k of c){
    if(k.epoch<o.from)continue;
    const lost=o.up?+k.low<=o.stop:+k.high+sp>=o.stop;
    const won=o.up?+k.high>=o.target:+k.low+sp<=o.target;
    if(lost&&won)return {text:'UNCLEAR (both levels hit in one candle)',time:k.epoch};
    if(lost)return {text:'LOST (stop hit)',time:k.epoch};
    if(won)return {text:'WON (target hit)',time:k.epoch};
  }
  const end=o.from+30*o.g;
  return Date.now()/1000>end?{text:'EXPIRED',time:end}:null;
}
function history(c,symbol,g,up){
  let n=0,wins=0,sum=0;
  for(let i=16;i<c.length;i++){
    const p=c[i].open,x={epoch:c[i].epoch,high:p,low:p,close:p};
    const s=setup([...c.slice(i-16,i),x],SPREAD[symbol]);
    if(!s||s.up!==up)continue;
    const out=result({symbol,g,up,stop:s.stop,target:s.target,from:s.from},c.slice(i,i+30));
    if(!out)continue;
    n++;
    if(out.text.startsWith('WON')){wins++;sum+=s.r}else sum-=1;
  }
  if(!n)return 'Past win rate: no history';
  const avg=sum/n;
  return `Past win rate: ${Math.round(100*wins/n)}% (${wins} of ${n})\nPast average: ${avg>0?'+':''}${avg.toFixed(2)}R per trade${n<30?'\nToo few trades to trust':''}`;
}
(async()=>{
  if(!token||!chat)throw new Error('Add both secrets first');
  if(TEST==='true')await send('CRT alerts are connected.');
  let sent=[],open=[];
  try{
    const d=JSON.parse(fs.readFileSync('sent.json'));
    if(Array.isArray(d))sent=d;else({sent,open}=d);
  }catch{}
  let failed=0,total=0;
  for(const [symbol,name] of Object.entries(MARKETS)){
    const d=dp(symbol);
    // Check open trades on 5-minute candles for closer hit times
    try{
      if(open.some(o=>o.symbol===symbol)){
        const fine=await candles(symbol,300);
        for(const o of open.filter(o=>o.symbol===symbol)){
          const out=result(o,fine);
          if(!out)continue;
          const risk=o.risk?`\nEntry ${o.entry.toFixed(d)}\nIntended risk ${o.risk.toFixed(d)} (1R), reward ${o.r.toFixed(1)}R`:'';
          const at=o.at||o.from;
          await send(`${name} ${FRAMES[o.g]} ${o.up?'BUY':'SELL'}: ${out.text}${risk}\nStop ${o.stop.toFixed(d)}\nTarget ${o.target}\nSignal ${lagos(at)}\n${out.text==='EXPIRED'?'Expired':'Hit about'} ${lagos(out.time)} (after ${span(out.time-at)})`);
          open=open.filter(x=>x!==o);
        }
      }
    }catch(e){console.error(name,'open trades',e.message)}
    for(const [g,label] of Object.entries(FRAMES)){
      total++;
      try{
        const c=await candles(symbol,+g);
        const s=setup(c,SPREAD[symbol]),key=s&&`${symbol}-${g}-${s.epoch}`;
        console.log(name,label,s?'setup found':'no setup',c.length,'candles');
        if(!s||sent.includes(key)||open.some(o=>o.symbol===symbol&&o.up===s.up))continue;
        const at=Math.floor(Date.now()/1000);
        await send(`${name} ${label}: ${s.up?'BUY':'SELL'}\nTime ${lagos(at)} (Lagos)\nEntry ${s.entry.toFixed(d)}\nStop ${s.stop.toFixed(d)}\nTarget ${s.target}\nIntended risk ${s.risk.toFixed(d)} (1R)\nReward ${s.reward.toFixed(d)} (${s.r.toFixed(1)}R)\n${history(c,symbol,+g,s.up)}`);
        sent.push(key);
        open.push({symbol,g:+g,up:s.up,stop:s.stop,target:s.target,entry:s.entry,risk:s.risk,r:s.r,at,from:Math.floor(at/300)*300});
      }catch(e){failed++;console.error(name,label,e.message)}
    }
  }
  fs.writeFileSync('sent.json',JSON.stringify({sent:sent.slice(-200),open}));
  if(failed===total)process.exitCode=1;
})();
