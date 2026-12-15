// A URL alone must never create a project. Only resume a choice made in this browser.
const prefix="kikoa.copy.";
export function rememberCopy(template:string){
  const id=crypto.randomUUID();
  localStorage.setItem(prefix+id,JSON.stringify({template,expires:Date.now()+3600000}));
  return "/build?copy="+id;
}
export function pendingCopy(id:string|null,user?:string){
  if(!id||!/^[a-f0-9-]{36}$/i.test(id))return null;
  try{
    const item=JSON.parse(localStorage.getItem(prefix+id)??"null");
    if(!item||typeof item.template!=="string"||!/^[a-z-]+$/.test(item.template)||!(item.expires>Date.now())||(item.user&&item.user!==user))return null;
    if(user&&!item.user)localStorage.setItem(prefix+id,JSON.stringify({...item,user}));
    return {template:item.template as string,id};
  }catch{return null}
}
export function finishCopy(id:string){
  try{
    const key=prefix+id;
    const user=JSON.parse(localStorage.getItem(key)??"null")?.user;
    localStorage.removeItem(key);
    if(user&&localStorage.getItem(prefix+"confirmation."+user)===id)localStorage.removeItem(prefix+"confirmation."+user);
  }catch{}
}
export function confirmationCopy(user:string,next?:string){
  try{
    const key=prefix+"confirmation."+user;
    if(next){
      const id=new URL(next,location.origin).searchParams.get("copy");
      if(id&&pendingCopy(id,user))localStorage.setItem(key,id);
    }else{
      const id=localStorage.getItem(key);
      if(id&&pendingCopy(id,user))return "/build?copy="+id;
    }
  }catch{}
  return null;
}
