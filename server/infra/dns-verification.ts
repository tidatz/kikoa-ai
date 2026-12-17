import { isIP } from "node:net";
export type DNSLookup = (type:string, name:string) => Promise<{values:string[];available:boolean}>;
type Record = { type:string;name:string;value:string };
type Proof = { ok:boolean; seen:string[]; detail?:string; indeterminate?:true };
const canonicalHost = (s:string) => s.toLowerCase().replace(/\.$/,"");
function normalizeIP(value:string) {
  if(isIP(value)===6) return new URL(`https://[${value}]/`).hostname.toLowerCase().slice(1,-1);
  return value;
}
const result = (ok:boolean, seen:string[], detail?:string, uncertain=false):Proof => ({ok,seen:[...new Set(seen)],...(detail?{detail}:{}),...(uncertain?{indeterminate:true}:{})});

export async function verifyDomainRecord(record:Record, observe:DNSLookup):Promise<Proof> {
  const observed=await observe(record.type,record.name);
  if(!observed.available)return result(false,observed.values,"DNS lookup did not complete. Retry before connecting.",true);
  if(record.type==="TXT")return result(observed.values.includes(record.value),observed.values);

  if(record.type==="A") {
    const ipv6=await observe("AAAA",record.name);
    const seen=[...observed.values,...ipv6.values];
    if(!ipv6.available)return result(false,seen,"IPv6 lookup could not be confirmed. Retry before connecting.",true);
    if(ipv6.values.length)return result(false,seen,"An additional AAAA record routes IPv6 elsewhere. Keep only the verified routing records for this hostname.");
    if(!observed.values.length)return result(false,seen);
    if(observed.values.some(ip=>ip!==record.value))return result(false,seen,"Conflicting A records route some visitors away from KIKOA.");
    return result(true,seen);
  }

  if(record.type==="CNAME") {
    const expected=canonicalHost(record.value);
    if(observed.values.length) {
      const ok=observed.values.every(s=>canonicalHost(s)===expected);
      return result(ok,observed.values,ok?undefined:"The CNAME points to another host.");
    }
    // Flattened DNS must have a nonempty set of addresses, all belonging to the expected provider target.
    const [mine4,mine6,there4,there6]=await Promise.all([
      observe("A",record.name),observe("AAAA",record.name),observe("A",expected),observe("AAAA",expected),
    ]);
    const mine=[...mine4.values,...mine6.values];
    if(![mine4,mine6,there4,there6].every(r=>r.available))
      return result(false,mine,"The DNS provider or target did not answer all routing checks. Retry.",true);
    if(!mine.length)return result(false,mine);
    const match4=mine4.values.every(ip=>there4.values.includes(ip));
    const target6=new Set(there6.values.map(normalizeIP));
    const ok=match4 && mine6.values.every(ip=>target6.has(normalizeIP(ip)));
    return result(ok,mine,ok?undefined:"Not all flattened IPv4/IPv6 records point to the expected hosting target.");
  }
  return result(false,observed.values,"Unsupported routing record type.");
}

export function shouldAttachDomain(input:{ confirmed:boolean; matchedHostname:boolean; ownership:boolean; routing:boolean; alreadyAttached:boolean }) {
  return input.confirmed && input.matchedHostname && input.ownership && input.routing && !input.alreadyAttached;
}

export function domainHttpsReady<T extends {status:string;error?:string}>(probes:T[]) {
  if (!probes.length) return {status:"pending",error:"KIKOA’s public hosting address could not be verified."} as const;
  return probes.find(probe=>probe.status!=="active") ?? probes[0];
}
