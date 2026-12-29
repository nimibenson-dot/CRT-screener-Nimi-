const fs=require('fs');
const {TELEGRAM_BOT_TOKEN:token,TELEGRAM_CHAT_ID:chat,TEST}=process.env;
const MARKETS={};
for(const p of 'EURUSD GBPUSD USDJPY USDCHF USDCAD AUDUSD NZDUSD EURGBP EURJPY EURCHF EURCAD EURAUD EURNZD GBPJPY GBPCHF GBPCAD GBPAUD GBPNZD AUDJPY AUDCAD AUDCHF AUDNZD NZDJPY USDMXN'.split(' '))MARKETS['frx'+p]=p;
Object.assign(MARKETS,{frxXAUUSD:'Gold',frxXAGUSD:'Silver',frxXPTUSD:'Platinum',frxXPDUSD:'Palladium',OTC_SPC:'US 500',OTC_NDX:'US Tech 100',OTC_DJI:'Wall Street 30',OTC_FTSE:'UK 100',OTC_GDAXI:'Germany 40',OTC_FCHI:'France 40',OTC_SX5E:'Euro 50',OTC_N225:'Japan 225',OTC_HSI:'Hong Kong 50',OTC_AS51:'Australia 200'});
const FRAMES={3600:'1-hour',14400:'4-hour'};

async function send(text){
  const r=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chat,text})});
  if(!r.ok)throw new Error('Telegram refused the message: '+r.status+' '+await r.text());
}
function candles(symbol,granularity){
  return new Promise((res,rej)=>{
    const ws=new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');
    const t=setTimeout(()=>{ws.close();rej(new Error('Deriv timed out'))},20000);
    ws.onopen=()=>ws.send(JSON.stringify({ticks_history:symbol,style:'candles',granularity,count:5,end:'latest'}));
    ws.onerror=()=>{clearTimeout(t);rej(new Error('Could not connect to Deriv'))};
    ws.onmessage=e=>{clearTimeout(t);ws.close();const m=JSON.parse(e.data);m.candles?res(m.candles):rej(new Error(m.error?.message||'No candles'))};
  });
}
function setup(c){
  if(c.length<3)return null;
  const [a,b,x]=c.slice(-3),ah=+a.high,al=+a.low,bh=+b.high,bl=+b.low,close=+b.close,now=+x.close;
  const up=bl<al&&bh<=ah&&close>al,dn=bh>ah&&bl>=al&&close<ah;
  if(!up&&!dn)return null;
  const stop=up?bl:bh,target=up?ah:al;
  if(up?(+x.low<=stop||+x.high>=target):(+x.high>=stop||+x.low<=target))return null;
  const r=(up?target-now:now-target)/(up?now-stop:stop-now);
  return r>0&&isFinite(r)?{up,stop,target,now,r,epoch:b.epoch}:null;
}
(async()=>{
  if(!token||!chat)throw new Error('Add both secrets first');
  if(TEST==='true')await send('CRT alerts are connected.');
  let sent=[];
  try{sent=JSON.parse(fs.readFileSync('sent.json'))}catch{}
  let failed=0;const found=[];
  for(const [symbol,name] of Object.entries(MARKETS))for(const [g,label] of Object.entries(FRAMES)){
    try{
      const s=setup(await candles(symbol,+g)),key=s&&`${symbol}-${g}-${s.epoch}`;
      if(!s||sent.includes(key))continue;
      found.push({key,r:s.r,text:`${name} ${label}: ${s.up?'BUY':'SELL'} ${s.r.toFixed(1)}R\nPrice ${s.now}\nStop ${s.stop}\nTarget ${s.target}`});
    }catch(e){failed++;console.error(name,label,e.message)}
  }
  found.sort((a,b)=>b.r-a.r);
  for(let i=0;i<found.length;i+=15){
    const part=found.slice(i,i+15);
    await send(part.map(f=>f.text).join('\n\n'));
    sent.push(...part.map(f=>f.key));
  }
  fs.writeFileSync('sent.json',JSON.stringify(sent.slice(-1000)));
  if(failed)process.exitCode=1;
})();
