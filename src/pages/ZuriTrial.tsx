import {useEffect,useState, type FormEvent} from "react";
import {Link,useSearchParams} from "react-router";
import {ArrowLeft,ArrowRight,CalendarDays,Check,MapPin} from "lucide-react";
import {rooms,quoteTrial,trialDates} from "../lib/zuri-trial.mjs";
import {coast} from "../lib/starter-art";
import "./ZuriTrial.css";
const coastArt="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(coast());

type Room = keyof typeof rooms;
type Dates = {room:Room;arrival:string;departure:string};
type Request = Dates & {id:string;total:number;status:"pending"|"approved"};
const money=(n:number)=>"TSh "+n.toLocaleString("en-TZ");
export default function ZuriTrial(){
 const [params]=useSearchParams();
 const sw=params.get("lang")!=="en";
 const t=(s:string,e:string)=>sw?s:e;
 useEffect(()=>{const title=document.title;document.title="Zuri Stays | KIKOA AI";if(!location.hash)window.scrollTo(0,0);return()=>{document.title=title};},[]);
 const [dates]=useState(trialDates);
 const [stay,setStay]=useState<Dates>({room:"garden",arrival:dates.arrival,departure:dates.departure});
 const [request,setRequest]=useState<Request|null>(null);
 const [issue,setIssue]=useState("");
 const [checked,setChecked]=useState(false);
 const sample={room:"ocean",arrival:dates.arrival,departure:dates.departure,status:"approved"};
 const quote=quoteTrial(stay,request?[sample,request]:[sample],dates.today);
 function edit(next:Partial<Dates>){setStay({...stay,...next});setChecked(false);setIssue("");}
 function check(e:FormEvent){e.preventDefault();setChecked(true);setIssue(quote.ok?"":quote.reason==="dates"
   ?t("Chagua tarehe halali za usiku 1–30.","Choose valid dates for 1–30 nights.")
   :t("Chumba hiki kimechukuliwa kwa tarehe hizo. Jaribu tarehe au chumba kingine.","This room is unavailable on those dates. Try different dates or another room."));}
 function submit(){
  if (!quote.ok || !checked || request) return;
  setRequest({...stay,id:"ZURI-001",total:quote.total,status:"pending"});
 }
 return <main className="z-trial" lang={sw?"sw":"en"}>
  <header className="z-nav">
   <Link to="/build"><ArrowLeft size={17} aria-hidden="true"/> KIKOA AI</Link>
   <Link to={sw?"?lang=en":"?lang=sw"} aria-label={sw?"Read in English":"Soma kwa Kiswahili"}>{sw?"EN":"SW"}</Link>
  </header>
  <section className="z-hero">
   <img className="z-coast" src={coastArt} alt="" />
   <p className="z-tag">{t("MFANO UNAOFANYA KAZI","INTERACTIVE EXAMPLE")} <span><MapPin size={14} aria-hidden="true"/> Zanzibar</span></p>
   <h1>Zuri Stays<span>.</span></h1>
   <p>{t("Jaribu jinsi hoteli inavyopokea ombi la chumba: mgeni anaangalia tarehe na gharama, kisha mapokezi yanaidhinisha ombi.","See how a hotel handles a room request: guests check dates and prices, then reception approves the request.")}</p>
   <a className="z-btn" href="#z-book">{t("Jaribu booking","Try a booking")} <ArrowRight size={17} aria-hidden="true"/></a>
   <small>{t("Hakuna akaunti, taarifa binafsi au malipo. Huu ni mfano wa KIKOA, si hoteli halisi.","No account, personal details, or payment. This is a KIKOA example, not a real hotel.")}</small>
  </section>
  <div className="z-grid" id="z-book">
   <section className="z-panel" aria-labelledby="z-guest">
    <p className="z-step"><CalendarDays size={16} aria-hidden="true"/> 01 / {t("MGENI","GUEST")}</p>
    <h2 id="z-guest">{t("Tafuta chumba","Find a room")}</h2>
    <form onSubmit={check}>
     <label><span id="z-room-label">{t("Chumba","Room")}</span><select aria-labelledby="z-room-label" value={stay.room} disabled={!!request} onChange={e=>edit({room:e.target.value as Room})}>
      {Object.entries(rooms).map(([id,room])=><option key={id} value={id}>{room.name} · {money(room.rate)} / {t("usiku","night")}</option>)}
     </select></label>
     <div className="z-date"><label>{t("Kuingia","Check-in")}<input type="date" required min={dates.today} value={stay.arrival} disabled={!!request} onChange={e=>edit({arrival:e.target.value})}/></label>
     <label>{t("Kutoka","Check-out")}<input type="date" required min={stay.arrival||dates.today} value={stay.departure} disabled={!!request} onChange={e=>edit({departure:e.target.value})}/></label></div>
     <button type="submit" className="z-btn" disabled={!!request}>{t("Angalia upatikanaji","Check availability")}</button>
    </form>
    {issue&&<p className="z-alert" role="alert">{issue}</p>}
    {checked&&quote.ok&&!request&&<div className="z-result"><p role="status">{t("Chumba kinapatikana","Room available")} · {quote.nights} {t("usiku","night(s)")} <strong>{money(quote.total)}</strong></p><button type="button" className="z-btn" onClick={submit}>{t("Tuma ombi la majaribio","Send sample request")}</button></div>}
    {request&&<p className="z-result" role="status"><strong>{request.id}</strong> {request.status==="approved"?t("limeidhinishwa kwenye mfano.","approved in the example."):t("limesubiri uamuzi wa mapokezi.","is awaiting reception approval.")}</p>}
   </section>
   <section className="z-panel" aria-labelledby="z-staff">
    <p className="z-step"><Check size={16} aria-hidden="true"/> 02 / {t("MAPOKEZI","RECEPTION")}</p>
    <h2 id="z-staff">{t("Dhibiti maombi","Manage requests")}</h2>
    {request?<div className="z-result"><p><strong>{rooms[request.room].name}</strong><br/>{request.arrival} → {request.departure}<br/>{money(request.total)}</p>
    {request.status==="pending"?<button type="button" className="z-btn" onClick={()=>setRequest({...request,status:"approved"})}>{t("Idhinisha ombi","Approve request")}</button>:<p role="status">{t("Ombi limeidhinishwa. Tarehe zimezuiwa kwenye mfano huu.","Request approved. Dates are reserved in this example.")}</p>}</div>
    :<p>{t("Tuma ombi la majaribio upande wa mgeni. Litatokea hapa kwa uamuzi wa mapokezi.","Send a sample request as a guest. It will appear here for reception to review.")}</p>}
    <p className="z-note">{t("Katika tovuti iliyosanidiwa, hifadhidata huhifadhi maombi. Hapa majaribio yako hayahifadhiwi ukiondoka.","A configured site stores requests in its database. This example keeps your changes only while the page is open.")}</p>
    {request&&<button type="button" className="z-reset" onClick={()=>{setRequest(null);setChecked(false);setIssue("");setStay({room:"garden",arrival:dates.arrival,departure:dates.departure});}}>{t("Anza mfano upya","Reset example")}</button>}
   </section>
  </div>
  <section className="z-next">
   <div><h2>{t("Tumia muundo huu kwa biashara yako","Use this layout for your business")}</h2>
   <p>{t("Nakili template, kisha badilisha vyumba, bei na chapa yako. Akaunti inahitajika wakati wa kunakili.","Copy the template, then change the rooms, rates and branding. An account is required when you copy.")}</p></div>
   <Link className="z-btn" to="/build?template=zuri#templates">{t("Tumia Zuri Stays","Use Zuri Stays")} <ArrowRight size={17} aria-hidden="true"/></Link>
  </section>
 </main>;
}
