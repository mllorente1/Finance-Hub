// Pure helpers: CSV parsing and categorizing (kept separate so they can be tested)
(function(root){
const FH=(()=>{
 const CATS=['Housing','Utilities & phone','Groceries','Dining & coffee','Transport','Travel','Shopping','Subscriptions','Health & fitness','Entertainment','Gifts & donations','Fees & interest','Other','Transfers & payments','Income'];
 const EXCLUDED=new Set(['Transfers & payments','Income']);
 const KW=[
  ['Housing',/\b(rent|mortgage|hoa|lemonade|renters ins|bilt|landlord|property mgmt)\b/],
  ['Transfers & payments',/\b(payment|autopay|auto pay|thank you|transfer|xfer|zelle|venmo|cash app|cashapp|online pymt|epay|ach pmt|crypto\.com)\b/],
  ['Income',/\b(payroll|direct dep|salary|interest paid|dividend)\b/],
  ['Fees & interest',/\b(interest charge|late fee|annual fee|membership fee|foreign transaction|atm fee|overdraft|service fee)\b/],
  ['Utilities & phone',/\b(con ?ed|consolidated edison|national grid|verizon|spectrum|t-mobile|tmobile|at&t|att\*|optimum|comcast|xfinity|electric|internet|google fi|mint mobile)\b/],
  ['Groceries',/\b(whole foods|wholefds|trader joe|wegmans|key food|safeway|kroger|grocery|supermarket|instacart|fresh ?direct|aldi|costco|food bazaar|met fresh|c-town|ctown|h mart|amazon fresh)\b/],
  ['Subscriptions',/\b(netflix|spotify|hulu|disney|apple\.com\/bill|youtube|nytimes|new york times|icloud|adobe|openai|chatgpt|anthropic|claude\.ai|patreon|substack|max\.com|hbo|peacock|paramount|audible|dropbox|google \*|wsj)\b/],
  ['Dining & coffee',/\b(restaurant|cafe|coffee|starbucks|dunkin|doordash|uber ?eats|grubhub|seamless|caviar|pizza|sweetgreen|chipotle|bakery|deli|taco|sushi|ramen|burger|bar|pub|kitchen|bistro|tst\*|sq \*|toast)\b/],
  ['Transport',/\b(uber|lyft|mta|omny|metrocard|citi ?bike|shell|exxon|mobil|sunoco|parking|amtrak|nj transit|lirr|path|e-?zpass|revel|via)\b/],
  ['Travel',/\b(airline|airlines|delta air|united|jetblue|american air|lot polish|lufthansa|ryanair|hotel|airbnb|booking\.com|expedia|marriott|hilton|hyatt|vrbo|kayak)\b/],
  ['Health & fitness',/\b(gym|equinox|crunch|planet fitness|blink|cvs|walgreens|pharmacy|duane reade|dental|dentist|doctor|medical|fitness|classpass|barry|orangetheory|zocdoc|one medical)\b/],
  ['Entertainment',/\b(ticketmaster|amc|cinema|movie|theat(er|re)|steam|playstation|xbox|nintendo|concert|stubhub|seatgeek|eventbrite|bowling)\b/],
  ['Gifts & donations',/\b(donation|gofundme|charity|foundation|church)\b/],
  ['Shopping',/\b(amazon|amzn|target|walmart|best buy|apple store|uniqlo|zara|nike|etsy|ikea|h&m|nordstrom|macy|home depot|lowe|sephora|wayfair)\b/]];
 const key=d=>String(d).toLowerCase().replace(/[0-9#*]+/g,' ').replace(/[^a-z&.' ]/g,' ').replace(/\s+/g,' ').trim().split(' ').slice(0,3).join(' ');
 function categorize(desc,rules){const k=key(desc);if(rules&&rules[k])return rules[k];const d=' '+String(desc).toLowerCase()+' ';for(const [c,re] of KW)if(re.test(d))return c;return'Other'}
 function parseCSV(t){const rows=[];let r=[],f='',q=false;t=String(t).replace(/^﻿/,'');
  for(let i=0;i<t.length;i++){const c=t[i];
   if(q){if(c==='"'){if(t[i+1]==='"'){f+='"';i++}else q=false}else f+=c}
   else if(c==='"')q=true;else if(c===','){r.push(f);f=''}
   else if(c==='\n'||c==='\r'){if(c==='\r'&&t[i+1]==='\n')i++;r.push(f);rows.push(r);r=[];f=''}
   else f+=c}
  if(f||r.length){r.push(f);rows.push(r)}
  return rows.filter(x=>x.some(v=>v.trim()))}
 const pad=n=>String(n).padStart(2,'0');
 function pdate(s){s=String(s||'').trim();let m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);if(m)return m[1]+'-'+pad(m[2])+'-'+pad(m[3]);
  m=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);if(m){let y=+m[3];if(y<100)y+=2000;if(+m[1]>12)return null;return y+'-'+pad(m[1])+'-'+pad(m[2])}return null}
 function pamt(s){s=String(s||'').trim();if(!s)return null;let neg=/^\(.*\)$/.test(s)||/^-/.test(s)||/-$/.test(s);const n=parseFloat(s.replace(/[^0-9.]/g,''));if(!isFinite(n))return null;return neg?-n:n}
 // Returns {items:[{d,desc,amt}], error}
 function readStatement(text){
  const rows=parseCSV(text);let h=-1;
  for(let i=0;i<Math.min(rows.length,15);i++)if(rows[i].some(c=>/date/i.test(c))&&rows[i].some(c=>/amount|debit|credit|withdraw/i.test(c))){h=i;break}
  if(h<0)return{items:[],error:'Couldn’t find a header row with Date and Amount columns.'};
  const H=rows[h].map(c=>c.trim().toLowerCase());const find=re=>H.findIndex(c=>re.test(c));
  let di=find(/trans.*date/);if(di<0)di=find(/date/);
  let si=find(/desc|merchant|payee|^name|details|memo/);
  const ai=find(/amount/),dbi=find(/debit|withdraw/),cri=find(/credit|deposit/);
  if(si<0)return{items:[],error:'Couldn’t find a Description column.'};
  const raw=[];
  for(const r of rows.slice(h+1)){const d=pdate(r[di]);const desc=(r[si]||'').trim();if(!d||!desc)continue;
   let a;if(ai>=0)a=pamt(r[ai]);else{const db=pamt(r[dbi])||0,cr=pamt(r[cri])||0;a=Math.abs(db)-Math.abs(cr);a=-a}
   if(a==null||a===0)continue;raw.push({d,desc,a})}
  if(!raw.length)return{items:[],error:'No transactions found in that file.'};
  // Decide sign: most real purchases point the same way
  const purchases=raw.filter(x=>categorize(x.desc)!=='Transfers & payments'&&categorize(x.desc)!=='Income');
  const negs=purchases.filter(x=>x.a<0).length;const flip=(ai<0)||negs>purchases.length/2?-1:1;
  return{items:raw.map(x=>({d:x.d,desc:x.desc.replace(/\s+/g,' ').slice(0,80),amt:Math.round(x.a*flip*100)/100}))}}
 return{CATS,EXCLUDED,categorize,key,readStatement,parseCSV,pdate,pamt};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=FH;else root.FH=FH;
})(typeof window!=='undefined'?window:globalThis);
