// Only numeric flags cross the opaque preview boundary. Never relay source, URLs,
// field values or errors. These are advisory UI signals, not publish attestations.
export const previewObserver=`<script>(function(){
 if(parent===window)return;
 var faults=0,timer,previous=-1;
 function inspect(){
   var root=document.documentElement,body=document.body;
   if(!body||!root.clientWidth)return;
   var flags=faults;
   if(root.scrollWidth>root.clientWidth+1)flags|=2;
   if(!body.innerText.trim()&&!body.querySelector('img,svg,video,canvas,iframe,input'))flags|=4;
   var controls=body.querySelectorAll("button,a[href],input:not([type=hidden]),textarea,select");
   for(var i=0;i<Math.min(controls.length,300);i++){
     var c=controls[i];
     if(c.getClientRects().length&&!c.textContent.trim()&&!c.getAttribute("aria-label")&&!c.getAttribute("aria-labelledby")&&!c.title&&!(c.labels&&c.labels.length)&&!c.querySelector("img[alt]")&&!(c.tagName==="INPUT"&&/submit|reset|button/.test(c.type||""))){flags|=8;break}
   }
   if(flags!==previous){previous=flags;parent.postMessage({type:"kikoa.preview.v1",flags:flags},location.origin)}
 }
 function schedule(){clearTimeout(timer);timer=setTimeout(inspect,200)}
 addEventListener("error",function(e){if(e.target===window||/^(SCRIPT|LINK|IMG)$/.test(e.target.tagName)){faults|=1;schedule()}},true);
 addEventListener("unhandledrejection",function(){faults|=1;schedule()});
 addEventListener("resize",schedule);
 addEventListener("DOMContentLoaded",function(){schedule();new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["hidden","class","open"]})});
})();</script>`;
