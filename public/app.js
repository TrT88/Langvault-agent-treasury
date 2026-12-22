const $=(id)=>document.getElementById(id);
function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=String(text);if(cls)n.className=cls;return n;}
async function loadState(){
  const s=await(await fetch("/api/state")).json();
  $("ownerChip").textContent=`Owner: ${s.owner.account} · ${s.owner.network} · live writes ${s.liveWritesEnabled?"ENABLED":"DISABLED"}`;
  const wrap=$("agents");wrap.replaceChildren();
  for(const a of s.agents){
    const card=el("article",null,"agent");const h=el("h3",a.name+" ");
    h.append(el("span","DEMO","badge demo"),document.createTextNode(" "),el("span",a.policy.frozen?"FROZEN (demo)":"ACTIVE (demo)",`badge ${a.policy.frozen?"frozen":"active"}`));
    card.append(h,el("p",a.role,"muted small"));
    const dl=el("dl");
    const rows=[["Demo balance",`$${a.balanceUsd.toFixed(2)}`],["Counted today (demo checks)",`$${a.spentTodayUsd.toFixed(2)}`],["Per-payment cap",`$${a.policy.perPaymentCapUsd}`],["Daily cap",`$${a.policy.dailyCapUsd}`],["Allowed recipients",a.policy.allowedRecipients.join(", ")],["Confidential (target policy)",a.policy.confidential?"Yes":"No"]];
    for(const[k,v]of rows)dl.append(el("dt",k),el("dd",v));
    const btn=el("button",a.policy.frozen?"Unfreeze (demo only)":"Freeze (demo only)","ghost");
    btn.addEventListener("click",async()=>{await fetch("/api/agents/freeze",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({agentId:a.id,frozen:!a.policy.frozen})});loadState();});
    card.append(dl,btn);wrap.append(card);
  }
  const sel=$("payAgent");sel.replaceChildren(...s.agents.map(a=>{const o=el("option",a.name);o.value=a.id;return o;}));
  const act=$("activity");act.replaceChildren(...s.activity.map(item=>{const li=el("li");li.append(el("time",new Date(item.at).toLocaleString()),document.createTextNode(item.summary));return li;}));
}
async function loadHealth(){
  const h=await(await fetch("/api/health")).json();const box=$("health");box.replaceChildren();
  box.append(el("strong","NEAR Intents Agent API: "),document.createTextNode(h.near.configured?h.near.detail:"not configured on this server — demo mode. Live writes are disabled."));
}
$("payForm").addEventListener("submit",async(e)=>{
  e.preventDefault();
  const res=await fetch("/api/payments/check",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({agentId:$("payAgent").value,recipient:$("payRecipient").value.trim(),amountUsd:Number($("payAmount").value),note:$("payNote").value.trim()})});
  const v=await res.json();const box=$("payResult");box.hidden=false;box.className=`result ${v.allowed?"ok":"bad"}`;box.replaceChildren();
  if(v.allowed)box.append(el("strong","Allowed by local demo policy check. "),document.createTextNode("Nothing was submitted or paid. A live payment would still need provider policy enforcement and an owner-approved grant flow."));
  else{box.append(el("strong","Blocked by local demo policy check."));const ul=el("ul");for(const r of v.reasons||[v.error||"Request rejected"])ul.append(el("li",r));box.append(ul);}
  loadState();
});
loadState();loadHealth();
