/* Stock / Options Desk: separate feed and underlying-price levels.
   No provider keys or account credentials belong in this browser module. */
(function(root){
"use strict";
const esc=v=>String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const finite=v=>typeof v==="number"&&Number.isFinite(v);
const stamp=v=>typeof v==="string"&&/(Z|[+-]\d\d:\d\d)$/.test(v)?Date.parse(v):NaN;
const cash=v=>finite(v)?"$"+v.toFixed(2):"Awaiting level";
const states=["watching","armed","triggered","invalidated","expired"];
function timing(basis){
  return basis==="weekly"?"4–8 weeks":basis==="intraday"?"Weekly: aggressive momentum only":"2–4 weeks";
}
const WEEKLY_OK=["SPY","QQQ","IWM","DIA"];
const V2_FROM="2026-10-30";
const V3_FROM="2026-12-07";
// The stock's recent movement as a yearly volatility figure, from its 14-day ATR (ATR ~ 1.25 standard deviations).
const recentVol=c=>finite(c.atr)&&finite(c.underlyingPrice)&&c.underlyingPrice>0?c.atr/c.underlyingPrice/1.25*Math.sqrt(252):null;
function spreadCheck(it,now){
  const s=it&&it.creditSpread,why=[];
  if(!s||typeof s!=="object")return {ok:false,why:["No spread published"],credit:null,width:null,maxLoss:null};
  const sh=s.short||{},lg=s.long||{},put=s.type==="put_credit";
  if(s.type!==(it.bias==="bullish"?"put_credit":"call_credit"))why.push("Spread type must match the bias (bullish: put credit, bearish: call credit)");
  const at=stamp(s.verifiedAt),expiry=Date.parse(String(s.expiration)+"T16:00:00-04:00"),days=(expiry-now)/86400000;
  if(!(/^\d{4}-\d\d-\d\d$/.test(s.expiration||"")&&expiry>now))why.push("Invalid expiration");
  else if(days<(WEEKLY_OK.includes(it.ticker)?4:7)||days>45)why.push(WEEKLY_OK.includes(it.ticker)?"Expiry must be 4 to 45 days out":"Expiry must be 7 to 45 days out (weeklies only on SPY, QQQ, IWM, DIA)");
  if(!(Number.isFinite(at)&&at<=now&&now-at<=90000))why.push("Chain quotes are not fresh");
  if(!s.source)why.push("Missing data source");
  if(!(finite(s.underlyingPrice)&&s.underlyingPrice>0))why.push("Missing underlying price");
  const legOk=l=>finite(l.strike)&&l.strike>0&&finite(l.bid)&&l.bid>=0&&finite(l.ask)&&l.ask>0&&l.ask>=l.bid&&finite(l.openInterest)&&l.openInterest>=100&&typeof l.instrumentId==="string"&&l.instrumentId;
  if(!legOk(sh)||!legOk(lg))why.push("Both legs need quotes, open interest of 100+ and an instrument id");
  const width=legOk(sh)&&legOk(lg)?Math.abs(sh.strike-lg.strike):NaN;
  if(Number.isFinite(width)){
    if(put?!(lg.strike<sh.strike):!(lg.strike>sh.strike))why.push("Long leg must be further out of the money than the short leg");
    if(!(width>0&&width<=Math.max(5,0.02*(s.underlyingPrice||0))))why.push("Spread is too wide");
    // Liquidity is judged on the whole spread: the natural credit may give up at most 25% of the mid credit
    // (min 10 cents), and no single leg may be wider than 25% of its own mid (min 20 cents).
    const midCredit=(sh.bid+sh.ask)/2-(lg.bid+lg.ask)/2,natural=sh.bid-lg.ask;
    if(!(midCredit>0&&midCredit-natural<=Math.max(0.1,0.25*midCredit)))why.push("The spread's bid/ask is too wide");
    const legWide=l=>(l.ask-l.bid)>Math.max(0.2,0.25*(l.ask+l.bid)/2);
    if(legWide(sh)||legWide(lg))why.push("A leg's bid/ask is too wide");
    if(!(sh.bid>0))why.push("Short leg has no bid");
    if(finite(it.invalidation)&&(put?sh.strike>it.invalidation:sh.strike<it.invalidation))why.push("Short strike must sit beyond the stock's invalidation level");
  }
  if(!(finite(sh.delta)&&Math.abs(sh.delta)>=0.10&&Math.abs(sh.delta)<=0.30&&Math.sign(sh.delta)===(put?-1:1)))why.push("Short delta must be 0.10 to 0.30");
  if(!(finite(sh.iv)&&sh.iv>0))why.push("Missing implied volatility");
  if(!(finite(sh.volume)&&sh.volume>0))why.push("Short leg has no volume today");
  if(!(typeof s.catalystCheck==="string"&&s.catalystCheck.trim()))why.push("Missing earnings/catalyst check");
  const credit=finite(sh.bid)&&finite(lg.ask)?+(sh.bid-lg.ask).toFixed(2):null;
  if(Number.isFinite(width)&&credit!=null){
    if(!(credit>0&&credit<width))why.push("Credit must be positive and below the width");
    else if(credit<width*0.13)why.push("Credit is under 13% of the width (under 15% return on risk)");
  }
  const maxLoss=Number.isFinite(width)&&credit!=null?+(width-credit).toFixed(2):null;
  return {ok:!why.length,why,credit,width:Number.isFinite(width)?width:null,maxLoss,ror:maxLoss>0&&credit!=null?+(credit/maxLoss).toFixed(3):null};
}
function check(it,now=Date.now()){
  const issues=[];
  if(!it||typeof it!=="object")return {status:"watching",issues:["Missing setup"],chainReady:false,rr:null};
  if(!/^[A-Z][A-Z0-9.-]{0,9}$/.test(it.ticker||""))issues.push("Missing valid ticker");
  if(!["bullish","bearish"].includes(it.bias))issues.push("Bias must be bullish or bearish");
  if(!["daily","weekly","intraday"].includes(it.basis))issues.push("Missing setup timeframe");
  if(!it.timeframeRead?.weekly||!it.timeframeRead?.daily||!it.timeframeRead?.intraday)issues.push("Weekly, daily and intraday chart reads required");
  if(!it.triggerRule)issues.push("Missing technical trigger");
  if(!finite(it.score)||it.score<0||it.score>10)issues.push("Score must be 0–10");
  const levels=[it.trigger,it.invalidation,...(Array.isArray(it.targets)?it.targets:[])];
  if(!Array.isArray(it.targets)||!it.targets.length||!levels.every(v=>finite(v)&&v>0))issues.push("Positive numeric trigger, invalidation and targets required");
  const d=it.bias==="bearish"?-1:1;
  const risk=d*(it.trigger-it.invalidation);
  const reward=Array.isArray(it.targets)?d*(it.targets[0]-it.trigger):NaN;
  const rr=risk>0&&reward>0?reward/risk:null;
  if(rr==null)issues.push("Levels do not match direction");
  else if(it.lane!=="credit"&&rr<(it.lane==="long"?1.5:2))issues.push(it.lane==="long"?"First target offers less than 1.5:1":"First target offers less than 2:1");
  if(Array.isArray(it.targets)&&it.targets.some((v,i)=>i>0&&d*(v-it.targets[i-1])<=0))issues.push("Targets must follow price direction");
  let status=states.includes(it.status)?it.status:"watching";
  const q=it.quote||{},qt=stamp(q.at),fresh=finite(q.price)&&q.price>0&&q.feed==="realtime"&&Number.isFinite(qt)&&qt<=now&&now-qt<=90000;
  if(status==="armed"&&!fresh)issues.push("Fresh real-time quote required to arm");
  if(status==="triggered"){
    const a=it.activation||{},at=stamp(a.at),confirmed=stamp(a.barClosedAt),quoted=stamp(a.quoteAt);
    if(!a.evidence||!finite(a.entry)||a.entry<=0||!Number.isFinite(at)||at>now||
       !Number.isFinite(confirmed)||confirmed>at||at-confirmed>90000||
       !Number.isFinite(quoted)||quoted>at||at-quoted>90000||a.feed!=="realtime"){
      issues.push("Activation requires a completed-bar trigger, real-time quote and timestamped fill reference");
    }
    const actualRisk=d*(a.entry-it.invalidation),actualReward=d*((it.targets||[])[0]-a.entry);
    if(!(actualRisk>0&&actualReward>0&&(it.lane==="credit"||actualReward/actualRisk>=(it.lane==="long"?1.5:2))))issues.push("Activation entry must still offer 2:1");
  }
  if(issues.length&&["armed","triggered"].includes(status))status="watching";
  const c=it.optionCandidate;
  let chainReady=false;
  if(c){
    const at=stamp(c.verifiedAt),expiry=Date.parse(String(c.expiration)+"T16:00:00-04:00");
    chainReady=!!(c.source&&/^\d{4}-\d\d-\d\d$/.test(c.expiration||"")&&expiry>now&&
      Number.isFinite(at)&&at<=now&&now-at<=90000&&finite(c.underlyingPrice)&&c.underlyingPrice>0&&
      ["call","put"].includes(c.type)&&c.type===(it.bias==="bullish"?"call":"put")&&
      finite(c.strike)&&c.strike>0&&finite(c.bid)&&c.bid>0&&finite(c.ask)&&c.ask>=c.bid&&
      finite(c.volume)&&c.volume>0&&finite(c.openInterest)&&c.openInterest>=100&&
      finite(c.iv)&&c.iv>0&&finite(c.delta)&&Math.abs(c.delta)>=0.35&&Math.abs(c.delta)<=0.7&&
      Math.sign(c.delta)===(c.type==="call"?1:-1)&&
      (c.ask-c.bid)/((c.ask+c.bid)/2)<=0.1&&
      Math.abs(c.strike/c.underlyingPrice-1)<=0.05&&
      typeof c.catalystCheck==="string"&&c.catalystCheck.trim().length>0);
    const days=(expiry-now)/86400000;
    if(chainReady){
      if(it.basis==="daily"&&days<14)chainReady=false;
      if(it.basis==="weekly"&&days<28)chainReady=false;
    }
    // Long calls/puts quoted from Oct 30, 2026: more time, real volume, and decay small next to a normal day's move.
    if(it.lane!=="credit"&&String(c.verifiedAt||"")>=V2_FROM){
      const why=[];
      if(!(days>=30&&days<=60))why.push("expiration must be 30 to 60 days out");
      if(!(finite(c.volume)&&c.volume>=100))why.push("needs 100+ contracts traded today");
      if(!(finite(c.openInterest)&&c.openInterest>=100))why.push("needs 100+ open interest");
      if(!(finite(c.theta)&&finite(c.atr)&&c.atr>0))why.push("theta and the stock's average daily move (atr) are required");
      else if(!(Math.abs(c.delta||0)*c.atr>=3*Math.abs(c.theta)))why.push("a normal day's move (delta x daily range) must be at least 3x the daily time decay");
      if(String(c.verifiedAt||"")>=V3_FROM){
        if(!(finite(c.openInterest)&&c.openInterest>=500))why.push("needs 500+ open interest");
        const rv=recentVol(c);
        if(!(finite(c.iv)&&c.iv>0&&rv))why.push("implied volatility (iv) and the stock's recent movement are required");
        else if(c.iv>1.5*rv)why.push("implied volatility "+(c.iv*100).toFixed(0)+"% is more than 1.5x the stock's recent movement ("+(rv*100).toFixed(0)+"%): the option is expensive");
      }
      if(why.length){chainReady=false;why.forEach(w=>issues.push("Contract: "+w));if(["armed","triggered"].includes(status))status="watching"}
    }
  }
  const spread=it.lane==="credit"?spreadCheck(it,now):null;
  if(issues.length||["invalidated","expired"].includes(status)){chainReady=false;if(spread)spread.ok=false}
  return {status,issues,chainReady,rr,fresh,spread};
}
function candidate(it,checked){
  const c=it.optionCandidate;
  if(!checked.chainReady)return '<p class="small muted"><b>Options:</b> '+esc(timing(it.basis))+' · Contract verification pending. No strike published.</p>';
  return '<div class="small"><b>Contract to watch:</b> '+esc(c.expiration)+' · '+cash(c.strike)+' '+esc(c.type)+
    '<br>Bid '+cash(c.bid)+' / ask '+cash(c.ask)+' · volume '+esc(c.volume)+' · OI '+esc(c.openInterest)+
    '<br>IV '+esc((c.iv*100).toFixed(1))+'% · delta '+esc(c.delta.toFixed(2))+
    '<br><span class="note">Source: '+esc(c.source)+' · '+esc(c.verifiedAt)+' · '+esc(c.catalystCheck)+
    '. Recheck the live chain before trading. Premium is quoted per share.</span></div>'+explain(it);
}
function explain(it){
  const c=it.optionCandidate||{},call=c.type==="call",ask=c.ask,d=Math.abs(c.delta||0),th=Math.abs(c.theta||0);
  if(!finite(ask)||!finite(c.strike))return "";
  const m=v=>"$"+Math.round(v).toLocaleString(),p=v=>"$"+v.toFixed(2),be=call?c.strike+ask:c.strike-ask;
  const rv=recentVol(c),ivr=rv&&finite(c.iv)?c.iv/rv:null;
  const ivWord=ivr==null?"":ivr<=0.9?"cheap next to how much the stock has been moving":ivr<=1.2?"fairly priced next to how much the stock has been moving":ivr<=1.5?"a bit pricey next to how much the stock has been moving":"expensive next to how much the stock has been moving";
  const days=c.expiration?Math.round((Date.parse(c.expiration+"T21:00:00Z")-Date.now())/86400000):null;
  const li=[
    "<b>What you're buying:</b> the right to "+(call?"buy":"sell")+" 100 shares of "+esc(it.ticker)+" at "+p(c.strike)+" until "+esc(c.expiration)+(days!=null&&days>0?" (about "+days+" days)":"")+". You profit if the stock moves "+(call?"up":"down")+" enough, soon enough.",
    "<b>Cost:</b> "+p(ask)+" per share = <b>"+m(ask*100)+" per contract</b>. That's the most one contract can lose.",
    "<b>Break-even at expiration:</b> "+esc(it.ticker)+" "+(call?"above":"below")+" "+p(be)+". Before then the option can be worth more or less than that suggests.",
    d?"<b>Delta "+d.toFixed(2)+":</b> each $1 the stock moves your way adds about "+m(d*100)+" per contract (and takes it away if it moves against you).":"",
    th?"<b>Theta:</b> time decay costs about "+m(th*100)+" per contract per day if the stock goes nowhere."+(finite(c.atr)&&d?" A normal day's move ("+p(c.atr)+") is worth about "+m(d*c.atr*100)+", so the move matters more than the clock.":""):"",
    finite(c.iv)?"<b>Implied volatility "+(c.iv*100).toFixed(0)+"%:</b> "+(ivWord?"this option is "+ivWord+(rv?" (about "+(rv*100).toFixed(0)+"% a year)":"")+". ":"")+"If IV drops after news, the option loses value even if the stock doesn't move.":"",
    "<b>Liquidity:</b> "+esc(c.volume)+" contracts traded and "+esc(c.openInterest)+" open. Bid "+p(c.bid)+" / ask "+p(c.ask)+": use a limit order near the middle, never a market order.",
    "<b>Plan:</b> sell half at about "+p(ask*1.5)+" (+50%) and move the rest's stop to "+p(ask)+"; otherwise cut at about "+p(ask*0.6)+" (−40%), or if "+esc(it.ticker)+" closes "+(call?"below":"above")+" "+cash(it.invalidation)+". Close everything with 21 days left or after 15 trading days.",
  ].filter(Boolean);
  return '<details class="small"><summary><b>How this trade works</b> (plain English)</summary><ul style="margin:6px 0 0;padding-left:18px">'+li.map(x=>"<li>"+x+"</li>").join("")+'</ul></details>';
}
function spreadBlock(it,v){
  const s=it.creditSpread;if(it.lane!=="credit")return "";
  if(!s)return '<p class="small muted"><b>Credit spread:</b> no spread published yet.</p>';
  const sp=v.spread||{},sh=s.short||{},lg=s.long||{},put=s.type==="put_credit",k=put?"P":"C";
  return '<div class="small"><b>'+(put?"Put":"Call")+' credit spread:</b> sell '+cash(sh.strike)+k+' / buy '+cash(lg.strike)+k+' · exp '+esc(s.expiration)+
    '<br>'+(sp.credit!=null?'Credit '+cash(sp.credit)+' · max loss '+cash(sp.maxLoss)+' (per share, ×100 per spread)':'')+
    ' · short delta '+esc(finite(sh.delta)?sh.delta.toFixed(2):"–")+
    (sp.ok?'<br><span class="pos">Passes the spread checks.</span>':'<br><span class="note">Not published as a trade: '+(sp.why||[]).map(esc).join("; ")+'.</span>')+'</div>';
}
function ticket(it,now){
  const v=check(it,now),side=it.bias==="bearish"?"put":"call",disabled=["invalidated","expired"].includes(v.status);
  return '<article class="ticket"><div class="t-h"><span class="sym">'+esc(it.ticker||"Unknown")+'</span>'+
    '<span class="chip '+(disabled?"":it.bias==="bullish"?"long":"short")+'">'+esc(it.bias||"Unclassified")+'</span>'+
    '<span class="chip">'+esc(v.status)+'</span></div><div class="t-b">'+
    '<h3>'+esc(it.setup||"Chart watch")+'</h3><p>'+esc(it.thesis||"")+'</p>'+
    '<p class="small"><b>Current zone:</b> '+esc(it.currentZone||"Awaiting chart")+'<br><b>Support:</b> '+esc(it.support||"Awaiting chart")+'</p>'+
    '<div class="levels"><div><span>Stock trigger</span><b>'+cash(it.trigger)+'</b></div><div><span>Invalidation</span><b>'+cash(it.invalidation)+'</b></div>'+
    '<div><span>First target</span><b>'+cash((it.targets||[])[0])+'</b></div><div><span>Planned R:R</span><b>'+(v.rr==null?"—":v.rr.toFixed(2)+":1")+'</b></div></div>'+
    '<p class="small"><b>Best entry:</b> '+esc(it.triggerRule||"Awaiting confirmation")+'</p>'+
    '<p class="small"><b>Targets:</b> '+(Array.isArray(it.targets)?it.targets:[]).map(cash).join(" · ")+'</p>'+
    (v.status==="triggered"?'<p class="small"><b>Trigger recorded:</b> '+esc(it.activation.at)+' at underlying '+cash(it.activation.entry)+'. This is a recorded trigger, not a current entry quote.</p>':"")+
    '<details><summary class="small">Timeframe read</summary><p class="small">Weekly: '+esc(it.timeframeRead?.weekly||"Missing")+
    '<br>Daily: '+esc(it.timeframeRead?.daily||"Missing")+'<br>Intraday: '+esc(it.timeframeRead?.intraday||"Missing")+'</p></details>'+
    (it.lane==='credit'?spreadBlock(it,v):candidate(it,v))+'<p class="note">'+esc(it.riskNote||"If the underlying loses invalidation, the setup is dead. Option premium can fall even when the stock moves favorably.")+'</p>'+
    (disabled?'<p class="small neg">This setup is '+esc(v.status)+'.</p>':"")+
    (v.issues.length?'<p class="note">Watching: '+v.issues.map(esc).join("; ")+'.</p>':"")+
    '<p class="note">Underlying quote: '+cash(it.quote?.price)+' · '+esc(it.quote?.at||"No timestamp")+' · '+esc(it.quote?.source||"No source")+
    (it.quote?.feed!=="realtime"?' · Not a verified real-time feed':!v.fresh?' · Historical snapshot; refresh before entry':"")+
    '</p></div><div class="t-f small">'+esc(side==="call"?"Call-side watch":"Put-side watch")+' · '+esc(timing(it.basis))+'</div></article>';
}
function render(el,desk,now=Date.now()){
  const scans=(Array.isArray(desk?.scans)?desk.scans:[]).filter(s=>s&&typeof s==="object")
    .sort((a,b)=>String(b.createdAt||b.date||"").localeCompare(String(a.createdAt||a.date||"")));
  const latest=scans[0],ideas=(Array.isArray(latest?.ideas)?latest.ideas:[]).filter(i=>i&&typeof i==="object");
  const counts={watching:0,armed:0,triggered:0,invalidated:0,expired:0};
  ideas.forEach(it=>counts[check(it,now).status]++);
  const status="watching → armed → triggered → invalidated / expired";
  el.innerHTML='<div class="panel"><div class="panel-h"><div><div class="eyebrow">Trade for Luxury</div><h2>Stock / Options Desk</h2></div><span class="chip">Chart first · contract second</span></div>'+
    '<p class="muted">Weekly structure. Daily setup. Intraday entry confirmation. Stock-price levels determine the trigger and invalidation; the current option chain determines the contract.</p>'+
    '<p class="small">'+esc(status)+'</p></div>'+PRIMER+
    '<div class="stats">'+["watching","armed","triggered","invalidated"].map(k=>'<div class="stat"><div class="eyebrow">'+esc(k)+'</div><b>'+counts[k]+'</b></div>').join("")+'</div>'+
    (!ideas.length?'<div class="panel"><h3>Waiting for the first sourced scan</h3><p class="muted">No stock or option calls have been published here yet. Live triggers begin after the market-data connection is ready.</p><p class="small">Each setup will show support, reclaim or breakout trigger, targets, invalidation, timeframe reads and an options verification status.</p></div>':
    '<div class="panel"><div class="eyebrow">'+esc(latest.date)+' · '+esc(latest.createdAt||"")+'</div><h3>'+esc(latest.headline||"Latest stock watchlist")+'</h3><p class="muted">'+esc(latest.summary||"")+'</p>'+
    '<label for="so-filter">Show setups</label><select id="so-filter" class="btn"><option value="all">All setups</option><option value="bullish">Call-side watches</option><option value="bearish">Put-side watches</option></select></div>'+
    '<div id="so-tickets" class="tickets">'+ideas.map(it=>ticket(it,now)).join("")+'</div>')+
    '<div class="panel"><h3>Results</h3><p class="muted">Stock-trigger outcomes and option-contract returns are separate. No options performance is inferred from stock moves. This desk has no automated results yet.</p></div>'+
    '<p class="note">Not financial advice. Just my chart read. Contract liquidity and quotes must be verified before publishing an option idea.</p>';
  const filter=el.querySelector("#so-filter");
  if(filter)filter.addEventListener("change",()=>{el.querySelector("#so-tickets").innerHTML=ideas.filter(it=>filter.value==="all"||it.bias===filter.value).map(it=>ticket(it,Date.now())).join("")});
}
const PRIMER='<details class="panel"><summary><b>Options refresher</b> <span class="note">the basics, in plain English</span></summary><div class="small" style="max-width:80ch">'+
  '<p><b>Calls and puts.</b> A call is the right to buy 100 shares at the strike price before expiration; it gains when the stock rises. A put is the right to sell; it gains when the stock falls. Prices are quoted per share, so a $2.50 option costs $250. When you buy, the most you can lose is what you paid.</p>'+
  '<p><b>Strike and expiration.</b> Strikes near the current price react most to the stock. More time costs more but decays more slowly; the last few weeks before expiration is when time decay speeds up, so the desk buys well ahead and gets out early.</p>'+
  '<p><b>The Greeks.</b> <i>Delta</i>: how much the option moves per $1 in the stock (0.50 = about $50 per contract). <i>Theta</i>: what one day of time costs if the stock goes nowhere. <i>Vega</i>: sensitivity to implied volatility.</p>'+
  '<p><b>Implied volatility (IV).</b> How big a move the market is already pricing in. High IV means the option is expensive; after earnings or big news IV usually drops and takes the option\'s price with it ("IV crush"). Buyers want IV that is normal or low for the stock; sellers of spreads want it higher.</p>'+
  '<p><b>Liquidity.</b> Look for plenty of contracts traded today, plenty of open interest, and a tight bid/ask gap. A thin contract is easy to get into and hard to get out of at a fair price.</p>'+
  '<p><b>Placing the order.</b> Use limit orders near the middle of the bid and ask, never market orders. Long options are normally closed by selling them, not exercised. Don\'t hold a contract into its last days.</p>'+
  '<p><b>Credit spreads.</b> Selling one option and buying a further one as protection: you collect cash up front and keep it if the stock stays on your side of the strike. The most you can lose is the gap between strikes minus the cash collected.</p>'+
  '<p><b>How the desk picks contracts.</b> A clear stock setup comes first; then a contract with enough time, active trading, a tight market, fair implied volatility, and a normal day\'s move worth well more than a day of decay. Each card below has a plain-English breakdown of its contract.</p>'+
  '</div></details>';
root.StockOptionsDesk={check,spreadCheck,timing,render};
})(typeof window!=="undefined"?window:globalThis);
