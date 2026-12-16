// Original vector art travels with the exported HTML, including offline copies.
function scene(shape:string, width=640,height=490){
 return `<svg aria-hidden="true" focusable="false" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">${shape}</svg>`;
}

const palm=(x:number,y:number,scale:number|string)=>`<g transform="translate(${x} ${y}) scale(${scale})" fill="#103f3a">
<path d="M0 0Q-65 90 -42 327L-65 327Q-79 109 -4 0"/>
${[-135,-99,-63,-29,6,42,80].map((a,i)=>`<path transform="rotate(${a}) scale(${i%2?.78:1})" d="M0 0 Q94 -96 168 10Q133 -13 109 -13L98 -32L102 -12L76 -13L60 -30L67 -14L42 -12L34 -22L38 -10Z"/>`).join("")}</g>`;

export function coast(){
 return scene(`<defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#79c9cf"/><stop offset="1" stop-color="#ffdfad"/></linearGradient>
 <linearGradient id="lagoon" x2="0" y2="1"><stop stop-color="#198494"/><stop offset="1" stop-color="#93e2cb"/></linearGradient></defs>
 <path fill="url(#sky)" d="M0 0h640v267H0z"/><circle cx="401" cy="162" r="70" fill="#fff1bd"/>
 <path fill="#fff2cf" d="M145 180h231Q310 173 290 155Q265 135 229 162Z M440 111h188l-88 -10 -36 4Z"/>
 <path fill="#3d8682" d="M285 266Q367 241 457 248Q565 206 640 237V269Z"/>
 <path fill="url(#lagoon)" d="M0 261H640V490H0Z"/>
 ${Array.from({length:22},(_,i)=>`<path stroke="#ffedc5" opacity=".7" stroke-width="3" d="M${370+(i*37)%62} ${265+5*i}h${16+i%5*8}"/>`).join("")}
 <path fill="#124e53" d="M275 304l97 -5 -14 12 -68 2Z M315 205l9 97h-3Z"/><path fill="#fff9dc" d="M315 213l4 83 -46 -9Z M322 232l38 60 -32 3Z"/>
 <path d="M0 300Q158 359 277 364T640 478V490H0Z" fill="#f9d7a2" stroke="#fff8d9" stroke-width="8"/>
 <path fill="#c38051" d="M0 211H166V331H0Z"/><path fill="#ffe5ba" d="M92 211H190V338H92Z"/>
 <path fill="#184746" d="M111 338V277a29 29 0 0 1 58 0v61Z"/>
 <path fill="#9c5034" d="M-8 227L68 105L212 218L194 235Z"/><path fill="#da8850" d="M68 105L110 224L214 226Z"/>
 ${palm(224,108,.78)}${palm(550,41,"-1.28 1.28")}
 <path fill="#104340" d="M0 343Q46 301 111 364Q164 348 195 391L0 420Z M640 375Q540 311 513 397Q466 370 413 421Q380 398 333 490H640Z"/>
 <path fill="#277265" d="M640 490Q561 420 470 425L565 473Q462 450 429 490Z M0 490V358L46 430L34 362L88 442L143 388L120 450L200 443L158 490Z"/>`);
}
export function furniture(kind:number){
 const wood='<path stroke="#5d3222" stroke-width="12" d="M139 332l-12 68M473 331l17 69M214 313l-9 56M414 315l4 55"/>';
 return scene(`<defs>
 <linearGradient id="clay" x2=".35" y2="1"><stop stop-color="#fbb26e"/><stop offset=".4" stop-color="#c56331"/><stop offset="1" stop-color="#883519"/></linearGradient>
 <linearGradient id="oak"><stop stop-color="#793b21"/><stop offset=".65" stop-color="#da9358"/><stop offset="1" stop-color="#964321"/></linearGradient></defs>
 <path fill="${["#e6c09e","#d5d2b9","#e6cdbb"][kind]}" d="M0 0H640V490H0Z"/>
 <path fill="#fff0c8" opacity=".56" d="M0 0H373L0 339ZM425 0H640L238 360H30Z"/>
 <path fill="#efd8b9" d="M0 350H640V490H0Z"/><ellipse cx="337" cy="401" rx="259" ry="26" fill="#733616" opacity=".18"/>
 ${kind===0?wood+`<rect x="126" y="68" width="362" height="244" rx="90" fill="url(#clay)"/>
 <rect x="164" y="103" width="287" height="167" rx="59" fill="url(#clay)"/>
 <rect x="119" y="266" width="374" height="90" rx="38" fill="#8c3518"/>
 <rect x="152" y="237" width="311" height="85" rx="40" fill="url(#clay)"/>
 <rect x="89" y="192" width="93" height="163" rx="45" fill="url(#clay)"/><rect x="435" y="192" width="93" height="163" rx="45" fill="url(#clay)"/>`:
 kind===1?wood+`<rect x="91" y="194" width="443" height="156" rx="56" fill="#9b8667"/><rect x="91" y="156" width="443" height="123" rx="55" fill="#fff4d8"/><path stroke="#ccb999" stroke-width="3" fill="none" d="M97 218Q106 259 165 259H473Q518 256 526 217"/>`:
 `<path d="M237 157H399L420 364Q316 422 213 364Z" fill="url(#oak)"/><rect x="96" y="116" width="443" height="75" rx="35" fill="url(#oak)"/><ellipse cx="317" cy="125" rx="220" ry="50" fill="#e9ab73"/>`}`);
}
export function shopHero(zuri:boolean,heading:string){
 return `<div class="feature"><div class="lead"><small>${zuri?"Zanzibar &nbsp; / &nbsp; Tanzania":"Furniture &nbsp; / &nbsp; Living room"}</small><h1>${heading}</h1>
 <button type="button" id="explore">${zuri?"Explore rooms":"Shop collection"} &nbsp; ↓</button></div>${zuri?coast():furniture(0)}</div><div id="browse" tabindex="-1"></div>`;
}
export const shopStyles=`
.feature{display:grid;grid-template-columns:1fr 1.1fr;align-items:center;background:#f5e7d4;border-radius:4px;overflow:hidden}
.feature svg,article svg{display:block;width:100%;height:auto}
.lead{padding:clamp(24px,4vw,64px)}
.lead small{display:block;text-transform:uppercase;font:600 11px/1.6 system-ui;letter-spacing:.17em}
.feature h1{font:400 clamp(34px,4.6vw,68px)/1.02 Georgia,serif;letter-spacing:-.046em;margin:20px 0 30px;max-width:15ch}
.feature button{display:inline-block;border:0;background:#342219;color:white;text-decoration:none;padding:13px 22px;font:600 14px/1.4 system-ui;border-radius:3px}
[data-template=zuri] .feature{background:#083d3c;color:#fff5d7}
[data-template=zuri] .feature button{background:#ffdf9d;color:#153e38;border-radius:32px}
#browse{scroll-margin-top:14px}
@media(max-width:700px){.feature{grid-template-columns:1fr}.feature svg{grid-row:1;max-height:310px;background:#f5e7d4}.feature h1{margin:10px 0 18px}.feature .lead{padding:22px}}
`;
