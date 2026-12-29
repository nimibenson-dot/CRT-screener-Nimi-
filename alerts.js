const fs=require('fs');
const {TELEGRAM_BOT_TOKEN:token,TELEGRAM_CHAT_ID:chat,TEST}=process.env;
const MARKETS={frxEURUSD:'EURUSD',frxGBPUSD:'GBPUSD',frxXAUUSD:'Gold'};
const FRAMES={3600:'1-hour',14400:'4-hour'};
// Estimates: change to match your broker
const SPREAD={frxEURUSD:0.0001,frxGBPUSD:0.00015,frxXAUUSD:0.35};
const BUFFER=0.2,MIN_STOP=0.5,MIN_R=2;

async function send(text){
  const r=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chat,text})});
  if(!r.ok)throw new Error('Telegram refused the message: '+r.status+' '+await r.text());
}
function candles(symbol,granularity){
  return new Promise((res,rej)=>{
    const ws=new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');
    const t=setTimeout(()=>{ws.close();rej(new Error('Deriv timed out'))},20000);
    ws.onopen=()=>ws.send(JSON.stringify({ticks_history:symbol,style:'candles',granularity,count:30,end:'latest'}));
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
  const risk=up?now+spread-stop:stop-now;
  const reward=up?target-now-spread:now-target;
  const r=reward/risk;
  if(!(risk>=MIN_STOP*range&&r>=MIN_R))return null;
  return {up,stop,target,now,r,epoch:b.epoch,from:x.epoch};
}
function finished(o,c){
  if(Date.now()/1000-o.from>30*o.g)return true;
  const spread=SPREAD[o.symbol];
  return c.some(k=>k.epoch>=o.from&&(o.up
    ?(+k.low<=o.stop||+k.high>=o.target)
    :(+k.high+spread>=o.stop||+k.low+spread<=o.target)));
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
  for(const [symbol,name] of Object.entries(MARKETS))for(const [g,label] of Object.entries(FRAMES)){
    total++;
    try{
      const c=await candles(symbol,+g);
      open=open.filter(o=>o.symbol!==symbol||!finished(o,c));
      const s=setup(c,SPREAD[symbol]),key=s&&`${symbol}-${g}-${s.epoch}`;
      if(!s||sent.includes(key)||open.some(o=>o.symbol===symbol&&o.up===s.up))continue;
      const dp=symbol==='frxXAUUSD'?2:5;
      await send(`${name} ${label}: ${s.up?'BUY':'SELL'}\nPrice ${s.now}\nStop ${s.stop.toFixed(dp)}\nTarget ${s.target}\n${s.r.toFixed(1)}R`);
      sent.push(key);
      open.push({symbol,g:+g,up:s.up,stop:s.stop,target:s.target,from:s.from});
    }catch(e){failed++;console.error(name,label,e.message)}
  }
  fs.writeFileSync('sent.json',JSON.stringify({sent:sent.slice(-200),open}));
  if(failed===total)process.exitCode=1;
})();
